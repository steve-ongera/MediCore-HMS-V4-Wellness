// src/components/PatientSearch.jsx
//
// Reusable patient search box. Uses /patients/search/ (searchPatient), which is
// group-wide (NOT branch-scoped like getPatients), so a visit/admission/etc.
// can be created for a patient registered at any branch.
//
// BROWSE MODE
//   With the built-in search, click the box to see the patient list (A-Z,
//   scrollable, first 200) and type to narrow by name, phone, national ID or
//   hospital number. Pages that pass their own `searchFn` keep the old
//   "type at least 2 characters" behaviour unless they also pass `minChars`.
//
// ADD NEW PATIENT
//   When the patient isn't found (or isn't in the list), "+ Add" opens a pop-up
//   to register them. The patient is saved, then selected immediately so the
//   page can carry on. Before saving, the phone / national ID is checked
//   against existing patients so duplicates are caught. Turn the feature off
//   with allowCreate={false}.
//
//   AGE OR DATE OF BIRTH
//   Patients often know their age but not their exact birth date. The add form
//   has an "Age | DOB" toggle. If an age is typed, a random date of birth that
//   makes the patient exactly that age today is generated, so the payload still
//   carries a normal `dob` and the backend is unchanged.
//
// SAME NAME, DIFFERENT PEOPLE
//   Each result shows the patient's age next to the hospital number (also in
//   the duplicate warning), so two patients with the same name can be told apart.
//
// Props
//   onSelect(patient)  called when the user picks a patient           (required)
//   onClear()          called when the user edits the text after a selection
//   label              field label                         (default "Patient")
//   required           shows the red * on the label        (default false)
//   error              validation message shown under the input
//   placeholder        input placeholder
//   minChars           characters needed before searching. Default 0 (click to
//                      browse) with the built-in search; 2 with a custom searchFn.
//   debounceMs         wait after typing before calling API (default 300)
//   disabled           disable the input
//   showFollowUp       show free follow-up badge/text in results (default true)
//   showSelectedCard   show the green "selected patient" card   (default true)
//   id                 input id (use a unique one if several on one page)
//   searchFn(query)    async fn returning an array of patients. Defaults to the
//                      group-wide /patients/search/. Pass a custom one when a
//                      page needs different scoping, e.g. branch-only:
//                        searchFn={async (q) => {
//                          const d = await getPatients({ search: q });
//                          return d.results ?? d;
//                        }}
//   allowCreate        set false to turn "Add new patient" off      (default true)
//   canCreate          optional override for who may add patients (boolean)
//   onPatientCreated(p) called after a new patient is added (it is also passed
//                      to onSelect, so most pages need nothing extra)
//
// To clear the box from the parent after saving, change its `key`.
//
// Example
//   <PatientSearch
//     required
//     error={errors.patient}
//     onSelect={(p) => { setSelectedPatient(p); setForm(f => ({ ...f, patient: p.id })); }}
//     onClear={() => { setSelectedPatient(null); setForm(f => ({ ...f, patient: "" })); }}
//   />

import { useState, useEffect, useRef, useMemo } from "react";
import { searchPatient, createPatient } from "../services/api";
import { formatDate } from "../utils/formatters";
import Modal from "./Modal";

// Must match BROWSE_LIMIT on the backend search endpoint.
const BROWSE_LIMIT = 200;

// Group-wide search: returns patients from ANY branch, plus follow_ups.
// browse:true lets an empty query return the A-Z list.
const defaultSearchFn = async (query) => {
  const data = await searchPatient(query, { browse: true });
  return data?.patients || [];
};

// Turns the wrapped API error into one readable sentence.
const errorText = (err, fallback) => {
  const e = err?.errors;
  if (e && typeof e === "object") {
    const parts = Object.entries(e).map(([k, v]) => {
      const msg = Array.isArray(v) ? v.join(" ") : typeof v === "object" ? JSON.stringify(v) : String(v);
      return k === "detail" || k === "non_field_errors" ? msg : `${k.replace(/_/g, " ")}: ${msg}`;
    });
    if (parts.length) return parts.join(" ");
  }
  return err?.message || fallback;
};

const todayStr = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

const toISO = (d) => {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

// Timezone-safe: parses "YYYY-MM-DD" by hand instead of new Date(string).
const ageFromDob = (dob) => {
  if (!dob) return null;
  const [y, m, d] = dob.split("-").map(Number);
  if (!y) return null;
  const t = new Date();
  let age = t.getFullYear() - y;
  const diff = t.getMonth() + 1 - m;
  if (diff < 0 || (diff === 0 && t.getDate() < d)) age -= 1;
  return age;
};

// Short age label for search results, so patients with the same name can be
// told apart. The backend already sends `age` (whole years) on every result.
const formatAge = (age) => {
  if (age === null || age === undefined || age === "") return "";
  const n = Number(age);
  if (Number.isNaN(n) || n < 0) return "";
  if (n < 1) return "<1 yr";
  return `${n} ${n === 1 ? "yr" : "yrs"}`;
};

// Random DOB that makes the person exactly `age` today.
// Range: (today - (age+1) years + 1 day) ... (today - age years)
const dobFromAge = (age) => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const latest = new Date(today);
  latest.setFullYear(today.getFullYear() - age);
  const earliest = new Date(today);
  earliest.setFullYear(today.getFullYear() - age - 1);
  earliest.setDate(earliest.getDate() + 1);
  const days = Math.max(0, Math.round((latest - earliest) / 86400000));
  for (let i = 0; i < 5; i++) {
    const d = new Date(earliest);
    d.setDate(d.getDate() + Math.floor(Math.random() * (days + 1)));
    const iso = toISO(d);
    if (ageFromDob(iso) === age) return iso; // guards Feb 29 edge cases
  }
  return toISO(latest);
};

// ---------------------------------------------------------------------------
// Add-patient form helpers
// ---------------------------------------------------------------------------
const emptyForm = (name = "") => ({
  full_name: name,
  gender: "",
  dob: "",
  phone: "",
  national_id: "",
  address: "",
  guardian_name: "",
  guardian_phone: "",
  guardian_relationship: "",
  next_of_kin_name: "",
  next_of_kin_phone: "",
  next_of_kin_relationship: "",
});

const validateAdd = (form) => {
  const errs = {};
  if (!form.full_name.trim()) errs.full_name = "Full name is required.";
  if (!form.gender) errs.gender = "Select a gender.";
  if (form.dob && form.dob > todayStr()) errs.dob = "Date of birth is in the future.";
  const age = ageFromDob(form.dob);
  if (age !== null && age < 18 && !form.guardian_name.trim()) {
    errs.guardian_name = "Guardian name is required for a minor.";
  }
  return errs;
};

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------
// Shared panel chrome so results / "Searching..." / "No patients found"
// all look like one component. Matches the MedicineSearch dropdown.
const panelStyle = {
  position: "absolute",
  top: "calc(100% + 4px)",
  left: 0,
  right: 0,
  width: "100%",
  background: "var(--surface)",
  border: "1px solid var(--border-default)",
  borderRadius: "var(--radius-md)",
  boxShadow: "var(--shadow-lg)",
  zIndex: 1000,
};

const messageStyle = {
  ...panelStyle,
  padding: "var(--space-2) var(--space-3)",
  color: "var(--text-muted, #6b7280)",
  fontSize: "0.8125rem",
  display: "flex",
  alignItems: "center",
  gap: "var(--space-2)",
};

const rowStyle = {
  display: "block",
  width: "100%",
  textAlign: "left",
  padding: "var(--space-2) var(--space-3)",
  border: "none",
  borderBottom: "1px solid var(--border-default)",
  background: "transparent",
  color: "inherit",
  cursor: "pointer",
  transition: "background var(--duration-fast) var(--ease-standard)",
};

const rowMetaStyle = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "var(--space-2)",
};

const nameRowStyle = {
  display: "flex",
  alignItems: "baseline",
  gap: "var(--space-2)",
  minWidth: 0,
};

const nameStyle = {
  fontWeight: 600,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  fontSize: "0.9375rem",
};

const idChipStyle = {
  fontSize: "0.7rem",
  color: "var(--text-muted, #6b7280)",
  background: "var(--surface-subtle, rgba(0,0,0,0.04))",
  padding: "1px 6px",
  borderRadius: 999,
  whiteSpace: "nowrap",
};

const contactLineStyle = {
  fontSize: "0.75rem",
  color: "var(--text-tertiary, #94a3b8)",
  marginTop: 2,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const followUpLineStyle = {
  fontSize: "0.75rem",
  color: "var(--success-strong, #15803d)",
  marginTop: 4,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const selectedCardStyle = {
  marginTop: "var(--space-2)",
  padding: "var(--space-2) var(--space-3)",
  background: "var(--primary-soft, rgba(37,99,235,0.06))",
  border: "1px solid var(--border-default)",
  borderRadius: "var(--radius-md)",
  display: "flex",
  alignItems: "center",
  gap: "var(--space-2)",
};

const selectedIconStyle = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  width: 22,
  height: 22,
  borderRadius: "50%",
  background: "var(--success-soft, rgba(22,163,74,0.12))",
  color: "var(--success-strong, #15803d)",
  flexShrink: 0,
};

const addBtnStyle = {
  padding: "3px 10px",
  fontSize: "0.75rem",
  fontWeight: 600,
  whiteSpace: "nowrap",
  borderRadius: "var(--radius-md)",
  border: "1px solid var(--border-default)",
  background: "transparent",
  color: "inherit",
  cursor: "pointer",
};

const footerStyle = {
  position: "sticky",
  bottom: 0,
  zIndex: 1,
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "var(--space-2)",
  padding: "var(--space-2) var(--space-3)",
  background: "var(--surface)",
  borderTop: "1px solid var(--border-default)",
};

const gridStyle = { display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-3)" };

const sectionTitleStyle = {
  fontSize: "0.75rem",
  fontWeight: 600,
  textTransform: "uppercase",
  letterSpacing: "0.04em",
  color: "var(--text-muted, #6b7280)",
};

const dupBoxStyle = {
  padding: "var(--space-2) var(--space-3)",
  border: "1px solid var(--warning-strong, #d97706)",
  borderRadius: "var(--radius-md)",
  background: "var(--warning-soft, rgba(217,119,6,0.08))",
  display: "grid",
  gap: "var(--space-2)",
};

const dobToggleStyle = (active) => ({
  padding: "2px 8px",
  fontSize: "0.7rem",
  fontWeight: 600,
  border: "1px solid var(--border-default)",
  borderRadius: "var(--radius-md)",
  background: active ? "var(--primary-soft, rgba(37,99,235,0.1))" : "transparent",
  color: "inherit",
  cursor: "pointer",
});

// ---------------------------------------------------------------------------
// Add-patient modal (nested so it stacks cleanly over any parent dialog)
// ---------------------------------------------------------------------------
function PatientAddModal({ initialName, onClose, onCreated, onUseExisting }) {
  const initial = useMemo(() => emptyForm(initialName), [initialName]);
  const [form, setForm] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [tried, setTried] = useState(false);
  const [duplicates, setDuplicates] = useState([]);
  const [dupAcknowledged, setDupAcknowledged] = useState(false);

  // Age / DOB field state
  const [dobMode, setDobMode] = useState("age"); // "age" | "dob"
  const [ageText, setAgeText] = useState("");
  const [dobEstimated, setDobEstimated] = useState(false);

  const errors = validateAdd(form);
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const age = ageFromDob(form.dob);
  const isMinor = age !== null && age < 18;

  const set = (key) => (e) => {
    setSaveError("");
    setDuplicates([]);
    setDupAcknowledged(false);
    setForm((f) => ({ ...f, [key]: e.target.value }));
  };

  const switchDobMode = (next) => {
    if (next === dobMode) return;
    if (next === "age") {
      const a = ageFromDob(form.dob);
      setAgeText(a !== null && a >= 0 ? String(a) : "");
    }
    setDobMode(next);
  };

  const handleAgeChange = (e) => {
    const raw = e.target.value.replace(/\D/g, "").slice(0, 3);
    setAgeText(raw);
    if (raw === "" || Number(raw) > 120) {
      setDobEstimated(false);
      set("dob")({ target: { value: "" } });
      return;
    }
    // Keep the current DOB if it already matches the typed age
    if (form.dob && ageFromDob(form.dob) === Number(raw)) return;
    setDobEstimated(true);
    set("dob")({ target: { value: dobFromAge(Number(raw)) } });
  };

  const handleDobChange = (e) => {
    setDobEstimated(false);
    set("dob")(e);
  };

  const requestClose = () => {
    if (saving) return;
    if (dirty && !window.confirm("Discard this new patient?")) return;
    onClose();
  };

  // Look for existing patients with the same national ID or phone.
  const findDuplicates = async () => {
    const queries = [form.national_id.trim(), form.phone.trim()].filter(Boolean);
    if (queries.length === 0) return [];
    const found = new Map();
    for (const q of queries) {
      try {
        const data = await searchPatient(q);
        (data?.patients || []).forEach((p) => found.set(p.id, p));
      } catch {
        // A failed duplicate check must never block registration.
      }
    }
    return [...found.values()];
  };

  const handleSave = async () => {
    if (saving) return;
    setTried(true);
    if (Object.keys(errors).length > 0) return;
    setSaving(true);
    setSaveError("");

    try {
      if (!dupAcknowledged) {
        const dups = await findDuplicates();
        if (dups.length > 0) {
          setDuplicates(dups);
          setSaving(false);
          return;
        }
      }

      const payload = { full_name: form.full_name.trim(), gender: form.gender };
      [
        "dob", "phone", "national_id", "address",
        "guardian_name", "guardian_phone", "guardian_relationship",
        "next_of_kin_name", "next_of_kin_phone", "next_of_kin_relationship",
      ].forEach((k) => {
        const v = typeof form[k] === "string" ? form[k].trim() : form[k];
        if (v) payload[k] = v;
      });

      const created = await createPatient(payload);
      onCreated(created);
    } catch (err) {
      setSaveError(errorText(err, "Could not add the patient."));
      setSaving(false);
    }
  };

  const fieldError = (k) =>
    tried && errors[k] ? <div className="field-error">{errors[k]}</div> : null;

  const footer = (
    <>
      <button type="button" className="btn btn-secondary" onClick={requestClose} disabled={saving}>
        Cancel
      </button>
      <button type="button" className="btn btn-primary" onClick={handleSave} disabled={saving}>
        {saving ? "Adding..." : duplicates.length > 0 ? "Create anyway" : "Add & select"}
      </button>
    </>
  );

  return (
    <Modal nested show onClose={requestClose} title="Add new patient" size="sm" footer={footer}>
      <div style={{ display: "grid", gap: "var(--space-3)" }}>
        <div className="text-xs text-muted">
          This registers the patient at your branch and selects them right away so you can
          continue.
        </div>

        {duplicates.length > 0 && (
          <div style={dupBoxStyle} role="alert">
            <strong style={{ fontSize: "0.8125rem" }}>
              A patient with this phone or ID already exists. Is it the same person?
            </strong>
            {duplicates.map((p) => (
              <div
                key={p.id}
                style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space-2)" }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={nameStyle}>{p.full_name}</div>
                  <div style={contactLineStyle}>
                    {p.hospital_number}
                    {formatAge(p.age) ? ` · ${formatAge(p.age)}` : ""}
                    {p.phone ? ` · ${p.phone}` : ""}
                    {p.home_branch_name ? ` · ${p.home_branch_name}` : ""}
                  </div>
                </div>
                <button type="button" style={addBtnStyle} onClick={() => onUseExisting(p)}>
                  Use this patient
                </button>
              </div>
            ))}
            <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: "0.8125rem" }}>
              <input
                type="checkbox"
                checked={dupAcknowledged}
                onChange={(e) => setDupAcknowledged(e.target.checked)}
              />
              <span>This is a different person. Create a new record.</span>
            </label>
          </div>
        )}

        <div className="field">
          <label className="field-label">
            Full name <span className="required">*</span>
          </label>
          <input
            className={`input ${tried && errors.full_name ? "has-error" : ""}`}
            value={form.full_name}
            onChange={set("full_name")}
            autoFocus
          />
          {fieldError("full_name")}
        </div>

        <div style={gridStyle}>
          <div className="field">
            <label className="field-label">
              Gender <span className="required">*</span>
            </label>
            <select
              className={`input ${tried && errors.gender ? "has-error" : ""}`}
              value={form.gender}
              onChange={set("gender")}
            >
              <option value="">Select...</option>
              <option value="MALE">Male</option>
              <option value="FEMALE">Female</option>
              <option value="OTHER">Other</option>
            </select>
            {fieldError("gender")}
          </div>

          {/* Age / Date of birth (one field, two ways to fill it) */}
          <div className="field">
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <label className="field-label">Age / DOB</label>
              <div style={{ display: "flex", gap: 4 }}>
                <button
                  type="button"
                  style={dobToggleStyle(dobMode === "age")}
                  onClick={() => switchDobMode("age")}
                >
                  Age
                </button>
                <button
                  type="button"
                  style={dobToggleStyle(dobMode === "dob")}
                  onClick={() => switchDobMode("dob")}
                >
                  DOB
                </button>
              </div>
            </div>

            {dobMode === "age" ? (
              <input
                className={`input ${tried && errors.dob ? "has-error" : ""}`}
                type="text"
                inputMode="numeric"
                placeholder="Age in years"
                value={ageText}
                onChange={handleAgeChange}
              />
            ) : (
              <input
                className={`input ${tried && errors.dob ? "has-error" : ""}`}
                type="date"
                max={todayStr()}
                value={form.dob}
                onChange={handleDobChange}
              />
            )}

            {dobMode === "age" && dobEstimated && form.dob && (
              <div className="text-xs text-muted" style={{ marginTop: 4 }}>
                Estimated DOB: {form.dob}
              </div>
            )}
            {fieldError("dob")}
          </div>
        </div>

        <div style={gridStyle}>
          <div className="field">
            <label className="field-label">Phone</label>
            <input className="input" value={form.phone} onChange={set("phone")} />
          </div>
          <div className="field">
            <label className="field-label">National ID</label>
            <input className="input" value={form.national_id} onChange={set("national_id")} />
          </div>
        </div>

        <div className="field">
          <label className="field-label">Address</label>
          <input className="input" value={form.address} onChange={set("address")} />
        </div>

        {isMinor && (
          <>
            <div style={sectionTitleStyle}>Guardian (patient is under 18)</div>
            <div className="field">
              <label className="field-label">
                Guardian name <span className="required">*</span>
              </label>
              <input
                className={`input ${tried && errors.guardian_name ? "has-error" : ""}`}
                value={form.guardian_name}
                onChange={set("guardian_name")}
              />
              {fieldError("guardian_name")}
            </div>
            <div style={gridStyle}>
              <div className="field">
                <label className="field-label">Guardian phone</label>
                <input className="input" value={form.guardian_phone} onChange={set("guardian_phone")} />
              </div>
              <div className="field">
                <label className="field-label">Relationship</label>
                <input
                  className="input"
                  value={form.guardian_relationship}
                  onChange={set("guardian_relationship")}
                  placeholder="Mother, father..."
                />
              </div>
            </div>
          </>
        )}

        <div style={sectionTitleStyle}>Next of kin (optional)</div>
        <div className="field">
          <label className="field-label">Name</label>
          <input className="input" value={form.next_of_kin_name} onChange={set("next_of_kin_name")} />
        </div>
        <div style={gridStyle}>
          <div className="field">
            <label className="field-label">Phone</label>
            <input className="input" value={form.next_of_kin_phone} onChange={set("next_of_kin_phone")} />
          </div>
          <div className="field">
            <label className="field-label">Relationship</label>
            <input
              className="input"
              value={form.next_of_kin_relationship}
              onChange={set("next_of_kin_relationship")}
            />
          </div>
        </div>

        {saveError && (
          <div className="field-error" style={{ marginTop: "var(--space-1)" }}>
            {saveError}
          </div>
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------
export default function PatientSearch({
  onSelect,
  onClear,
  label = "Patient",
  required = false,
  error = "",
  placeholder = "Click to browse or search by name, phone, or hospital #...",
  minChars: minCharsProp,
  debounceMs = 300,
  disabled = false,
  showFollowUp = true,
  showSelectedCard = true,
  id = "patient_search",
  searchFn,
  allowCreate = true,
  canCreate,
  onPatientCreated,
}) {
  const [searchTerm, setSearchTerm] = useState("");
  const [results, setResults] = useState([]);
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState(null);
  const [adding, setAdding] = useState(null); // string (prefilled name) while the add modal is open

  const requestId = useRef(0); // ignore out-of-order responses
  const timer = useRef(null);
  const blurTimer = useRef(null);

  // Browse-all mode only for the built-in search. Pages that pass their own
  // searchFn keep the old "type 2+ characters" behaviour unless they say otherwise.
  const minChars = minCharsProp ?? (searchFn ? 2 : 0);

  const userCanCreate = allowCreate && (canCreate === undefined ? true : !!canCreate);

  const searchRef = useRef();
  searchRef.current = searchFn || defaultSearchFn;

  // Clean up pending timers on unmount
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      clearTimeout(blurTimer.current);
    },
    []
  );

  const runSearch = (query) => {
    clearTimeout(timer.current);
    const q = (query || "").trim();

    if (q.length < minChars) {
      requestId.current += 1; // invalidate in-flight requests
      setResults([]);
      setSearching(false);
      return;
    }

    setSearching(true);
    timer.current = setTimeout(async () => {
      const myId = ++requestId.current;
      try {
        const list = await searchRef.current(q);
        if (myId !== requestId.current) return; // a newer search started
        setResults(Array.isArray(list) ? list : []);
      } catch (err) {
        if (myId === requestId.current) setResults([]);
        console.error("Patient search failed:", err);
      } finally {
        if (myId === requestId.current) setSearching(false);
      }
    }, debounceMs);
  };

  const handleInputChange = (e) => {
    const value = e.target.value;
    setSearchTerm(value);
    setOpen(true);
    runSearch(value);

    // Typing again invalidates the previous selection so a stale patient
    // can't be submitted by mistake.
    if (selected) {
      setSelected(null);
      onClear?.();
    }
  };

  const handleSelect = (patient) => {
    setSelected(patient);
    setSearchTerm(patient.full_name);
    setResults([]);
    setOpen(false);
    onSelect?.(patient);
  };

  const openAdder = () => {
    clearTimeout(blurTimer.current);
    setOpen(false);
    setAdding(searchTerm.trim());
  };

  const handleCreated = (created) => {
    setAdding(null);
    handleSelect(created); // pick it straight away so the page can continue
    onPatientCreated?.(created);
  };

  const handleUseExisting = (patient) => {
    setAdding(null);
    handleSelect(patient);
  };

  const trimmedTerm = searchTerm.trim();
  const longEnough = trimmedTerm.length >= minChars;
  const addLabel = trimmedTerm ? `+ Add "${trimmedTerm}"` : "+ Add new patient";

  // preventDefault keeps focus in the input; stopPropagation stops row selection.
  const addButtonHandlers = {
    onMouseDown: (e) => {
      e.preventDefault();
      e.stopPropagation();
      openAdder();
    },
  };

  const showEmptyState =
    open && !searching && results.length === 0 && longEnough && !selected;

  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label} {required && <span className="required">*</span>}
      </label>

      <div style={{ position: "relative" }}>
        <input
          id={id}
          type="text"
          autoComplete="off"
          className={`input ${error ? "has-error" : ""}`}
          placeholder={placeholder}
          value={searchTerm}
          disabled={disabled}
          onChange={handleInputChange}
          onFocus={() => {
            clearTimeout(blurTimer.current);
            if (selected || !longEnough) return;
            setOpen(true);
            // Browse mode: load the list the first time the box is opened.
            if (results.length === 0) runSearch(searchTerm);
          }}
          // Delay so onMouseDown on a result fires before the list closes
          onBlur={() => {
            blurTimer.current = setTimeout(() => setOpen(false), 200);
          }}
        />

        {/* Loading hint */}
        {open && searching && results.length === 0 && (
          <div style={messageStyle} role="status" aria-live="polite">
            <i className="bi bi-arrow-repeat" aria-hidden="true" />
            <span>{trimmedTerm ? "Searching…" : "Loading patients…"}</span>
          </div>
        )}

        {/* Empty state */}
        {showEmptyState && (
          <div
            style={{ ...messageStyle, justifyContent: "space-between" }}
            role="status"
            aria-live="polite"
          >
            <span style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
              <i className="bi bi-search" aria-hidden="true" />
              <span>No patients found</span>
            </span>
            {userCanCreate && (
              <button
                type="button"
                style={addBtnStyle}
                title="Register this patient"
                {...addButtonHandlers}
              >
                {addLabel}
              </button>
            )}
          </div>
        )}

        {/* Results */}
        {open && results.length > 0 && (
          <div
            style={{
              ...panelStyle,
              maxHeight: 320,
              overflowY: "auto",
            }}
            role="listbox"
            aria-label="Patient results"
          >
            {results.map((p, i) => {
              const hasFollowUp = showFollowUp && p.follow_ups?.length > 0;
              return (
                <button
                  key={p.id}
                  type="button"
                  role="option"
                  aria-selected="false"
                  style={{
                    ...rowStyle,
                    borderBottom:
                      i === results.length - 1 && !userCanCreate
                        ? "none"
                        : "1px solid var(--border-default)",
                  }}
                  onMouseDown={() => handleSelect(p)}
                  onMouseEnter={(e) =>
                    (e.currentTarget.style.background = "var(--surface-hover)")
                  }
                  onMouseLeave={(e) =>
                    (e.currentTarget.style.background = "transparent")
                  }
                  onFocus={(e) =>
                    (e.currentTarget.style.background = "var(--surface-hover)")
                  }
                  onBlur={(e) =>
                    (e.currentTarget.style.background = "transparent")
                  }
                >
                  <div style={rowMetaStyle}>
                    <div style={nameRowStyle}>
                      <span style={nameStyle} title={p.full_name}>
                        {p.full_name}
                      </span>
                      <span style={idChipStyle}>{p.hospital_number}</span>
                      {formatAge(p.age) && (
                        <span style={idChipStyle} title="Age">
                          {formatAge(p.age)}
                        </span>
                      )}
                    </div>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "var(--space-1)",
                        flexShrink: 0,
                      }}
                    >
                      {hasFollowUp && (
                        <span
                          className="badge badge-success"
                          title="This patient has a free follow-up consultation available"
                        >
                          <i className="bi bi-arrow-repeat me-1" />
                          Follow-up
                        </span>
                      )}
                      {p.home_branch_name && (
                        <span className="tag tag-sm" title="Registered branch">
                          {p.home_branch_name}
                        </span>
                      )}
                    </div>
                  </div>

                  <div style={contactLineStyle}>
                    {p.phone}
                    {p.national_id ? ` · ${p.national_id}` : ""}
                  </div>

                  {hasFollowUp && (
                    <div style={followUpLineStyle}>
                      Free follow-up:{" "}
                      {p.follow_ups
                        .map(
                          (f) =>
                            `${f.department_name} until ${formatDate(f.valid_until)}`
                        )
                        .join(" · ")}
                    </div>
                  )}
                </button>
              );
            })}

            {(userCanCreate || (!trimmedTerm && results.length >= BROWSE_LIMIT)) && (
              <div style={footerStyle}>
                <span className="text-xs text-muted">
                  {!trimmedTerm && results.length >= BROWSE_LIMIT
                    ? `Showing first ${BROWSE_LIMIT} · type to narrow`
                    : `${results.length} patient${results.length === 1 ? "" : "s"}${
                        userCanCreate ? " · Can't find them?" : ""
                      }`}
                </span>
                {userCanCreate && (
                  <button
                    type="button"
                    style={addBtnStyle}
                    title="Register this patient"
                    {...addButtonHandlers}
                  >
                    {addLabel}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {error && <div className="field-error">{error}</div>}

      {showSelectedCard && selected && (
        <div style={selectedCardStyle}>
          <span style={selectedIconStyle} aria-hidden="true">
            <i className="bi bi-check-lg" />
          </span>
          <div style={{ minWidth: 0 }}>
            <div style={nameStyle} title={selected.full_name}>
              {selected.full_name}
            </div>
            <div style={contactLineStyle}>
              {selected.hospital_number}
              {" · "}
              {selected.age || "N/A"} years
              {selected.home_branch_name
                ? ` · Registered at ${selected.home_branch_name}`
                : ""}
            </div>
          </div>
        </div>
      )}

      {adding !== null && (
        <PatientAddModal
          initialName={adding}
          onClose={() => setAdding(null)}
          onCreated={handleCreated}
          onUseExisting={handleUseExisting}
        />
      )}
    </div>
  );
}