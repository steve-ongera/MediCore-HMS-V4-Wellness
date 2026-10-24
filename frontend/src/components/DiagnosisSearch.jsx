// src/components/DiagnosisSearch.jsx
//
// Reusable ICD-10 diagnosis search box. Mirrors MedicineSearch: debounced,
// ignores out-of-order responses, and clears the selection if the user edits
// the text afterwards so a stale code can't be submitted by mistake.
//
// BROWSE MODE
//   Click the box to see a scrollable list of ICD-10 codes without typing
//   anything; type to narrow by code or any words of the description.
//   (The backend caps the browse list, so the footer hints to type to narrow.)
//
// Results are shown in a table (Code | Description | Category). Search matches
// the code or any words of the description.
//
// ADD MISSING CODES
//   Doctors, nurses, Super Admin, Group Admin and records officers get an
//   "Add new ICD-10 code" option when the diagnosis they need isn't found.
//   It creates the code and selects it so the work can continue.
//   Everyone else sees the component without that option.
//
// Props
//   onSelect(diagnosis)   called when the user picks a diagnosis       (required)
//                         diagnosis = { code, description, category }
//   onClear()             called when the user edits the text after a selection
//   label                 field label                    (default "Diagnosis")
//   required              shows the red * on the label   (default false)
//   error                 validation message shown under the input
//   placeholder           input placeholder
//   minChars              characters needed before searching (default 0:
//                         click the box to browse the list). Pass 2 or more
//                         to require typing first.
//   browseLimit           number of results the backend returns in browse mode
//                         (default 50). Only used for the "type to narrow" hint.
//   debounceMs            wait after typing before calling the API (default 300)
//   disabled              disable the input
//   id                    input id (use a unique one if several on one page)
//   excludeCodes          array of codes already chosen; shown greyed out as
//                         "Added" and not selectable
//   searchFn(query)       optional async fn returning an array of diagnoses
//   renderOption(d)       optional. Content of each result row.
//   allowCreate           set false to turn "Add new ICD-10 code" off (default true)
//   canAdd                optional override. By default the component works out
//                         the user's role itself (one cached /auth/me/ call).
//   onDiagnosisCreated(d) called after a new code is added (it is also passed
//                         to onSelect, so most pages need nothing extra)
//
// To clear the box from the parent (e.g. after saving), change the `key`:
//   <DiagnosisSearch key={diagKey} ... />   then   setDiagKey(k => k + 1)
//
// Example
//   <DiagnosisSearch
//     required
//     excludeCodes={consultation.diagnoses.map((d) => d.code)}
//     onSelect={setSelectedDiagnosis}
//     onClear={() => setSelectedDiagnosis(null)}
//   />

import { useState, useEffect, useRef, useMemo } from "react";
import { autocompleteIcd10, quickAddIcd10, getMe } from "../services/api";
import Modal from "./Modal";

// Must match ICD10_ADD_ROLES on the backend.
const ADD_ROLES = [
  "DOCTOR",
  "NURSE",
  "SUPER_ADMIN",
  "GROUP_ADMIN",
  "HEALTH_RECORDS_OFFICER",
  "MEDICAL_RECORDS_OFFICER",
];

// One shared /auth/me/ lookup for every DiagnosisSearch on the page.
let rolePromise = null;
const fetchRole = () => {
  if (!rolePromise) {
    rolePromise = getMe()
      .then((u) => u?.role || null)
      .catch(() => {
        rolePromise = null; // allow a retry later
        return null;
      });
  }
  return rolePromise;
};

const defaultSearchFn = async (query) => {
  const data = await autocompleteIcd10(query);
  return Array.isArray(data) ? data : data?.results || [];
};

// A09, A09.0, S72.001A ...  (same rule as the backend)
const CODE_RE = /^[A-Z][0-9][0-9A-Z](\.[0-9A-Z]{1,4})?$/;
const looksLikeCode = (s) => /^[A-Za-z]\d[0-9A-Za-z]?(\.[0-9A-Za-z]*)?$/.test(s.trim());

const labelFor = (d) => `${d.code} — ${d.description}`;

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

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------
const panelStyle = {
  position: "absolute",
  width: "100%",
  marginTop: "var(--space-1)",
  background: "var(--surface)",
  border: "1px solid var(--border-default)",
  borderRadius: "var(--radius-md)",
  zIndex: 1000,
};

const messageStyle = { ...panelStyle, padding: "var(--space-2) var(--space-3)" };

const tableStyle = { width: "100%", borderCollapse: "collapse", fontSize: "0.875rem" };

const thStyle = {
  position: "sticky",
  top: 0,
  zIndex: 1,
  padding: "var(--space-2) var(--space-3)",
  background: "var(--surface)",
  borderBottom: "1px solid var(--border-default)",
  color: "var(--text-muted, #6b7280)",
  fontSize: "0.75rem",
  fontWeight: 600,
  textAlign: "left",
  whiteSpace: "nowrap",
};

const tdStyle = { padding: "var(--space-2) var(--space-3)", verticalAlign: "middle" };

const badgeStyle = {
  display: "inline-block",
  marginLeft: 8,
  padding: "1px 6px",
  borderRadius: 999,
  border: "1px solid var(--border-default)",
  fontSize: "0.65rem",
  fontWeight: 600,
  color: "var(--text-muted, #6b7280)",
  verticalAlign: "middle",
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

const addFooterStyle = {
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

// ---------------------------------------------------------------------------
// Add-code modal (nested, so it stacks on top of the parent dialog)
// ---------------------------------------------------------------------------
const validateAdd = (form) => {
  const errs = {};
  const code = form.code.trim().toUpperCase();
  if (!code) errs.code = "Code is required.";
  else if (!CODE_RE.test(code)) errs.code = "Use the ICD-10 format, e.g. A09 or A09.0.";
  if (!form.description.trim()) errs.description = "Description is required.";
  return errs;
};

function DiagnosisAddModal({ initialTerm, onClose, onCreated }) {
  const initial = useMemo(() => {
    const t = (initialTerm || "").trim();
    return looksLikeCode(t)
      ? { code: t.toUpperCase(), description: "", category: "" }
      : { code: "", description: t, category: "" };
  }, [initialTerm]);

  const [form, setForm] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [tried, setTried] = useState(false);

  const errors = validateAdd(form);
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);

  const set = (key) => (e) => {
    setSaveError("");
    const value = key === "code" ? e.target.value.toUpperCase() : e.target.value;
    setForm((f) => ({ ...f, [key]: value }));
  };

  const requestClose = () => {
    if (saving) return;
    if (dirty && !window.confirm("Discard this new ICD-10 code?")) return;
    onClose();
  };

  const handleSave = async () => {
    if (saving) return;
    setTried(true);
    if (Object.keys(errors).length > 0) return;
    setSaving(true);
    setSaveError("");
    try {
      const created = await quickAddIcd10({
        code: form.code.trim().toUpperCase(),
        description: form.description.trim(),
        category: form.category.trim(),
      });
      onCreated(created);
    } catch (err) {
      setSaveError(errorText(err, "Could not add the ICD-10 code."));
      setSaving(false);
    }
  };

  const fieldError = (k) => (tried && errors[k] ? <div className="field-error">{errors[k]}</div> : null);

  const footer = (
    <>
      <button type="button" className="btn btn-secondary" onClick={requestClose} disabled={saving}>
        Cancel
      </button>
      <button type="button" className="btn btn-primary" onClick={handleSave} disabled={saving}>
        {saving ? "Adding..." : "Add & select"}
      </button>
    </>
  );

  return (
    <Modal nested show onClose={requestClose} title="Add new ICD-10 code" size="sm" footer={footer}>
      <div style={{ display: "grid", gap: "var(--space-3)" }}>
        <div className="text-xs text-muted">
          Use this only when the diagnosis isn't in the list. The code is available to everyone
          straight away and can be reviewed later by health records.
        </div>

        <div className="field">
          <label className="field-label">
            ICD-10 code <span className="required">*</span>
          </label>
          <input
            className={`input ${tried && errors.code ? "has-error" : ""}`}
            value={form.code}
            onChange={set("code")}
            placeholder="e.g. A09 or J18.9"
            maxLength={10}
            autoFocus
          />
          {fieldError("code")}
        </div>

        <div className="field">
          <label className="field-label">
            Description <span className="required">*</span>
          </label>
          <input
            className={`input ${tried && errors.description ? "has-error" : ""}`}
            value={form.description}
            onChange={set("description")}
            maxLength={500}
          />
          {fieldError("description")}
        </div>

        <div className="field">
          <label className="field-label">Category</label>
          <input
            className="input"
            value={form.category}
            onChange={set("category")}
            placeholder="e.g. Infectious diseases (optional)"
            maxLength={255}
          />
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
export default function DiagnosisSearch({
  onSelect,
  onClear,
  label = "Diagnosis",
  required = false,
  error = "",
  placeholder = "Click to browse or type to search ICD-10 code or description...",
  minChars = 0, // 0 = click the box to browse the list; type to narrow
  browseLimit = 50, // must match the backend cap in browse mode (hint only)
  debounceMs = 300,
  disabled = false,
  id = "diagnosis_search",
  excludeCodes,
  searchFn,
  renderOption,
  allowCreate = true,
  canAdd,
  onDiagnosisCreated,
}) {
  const [searchTerm, setSearchTerm] = useState("");
  const [results, setResults] = useState([]);
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState(null);
  const [adding, setAdding] = useState(null); // string (prefill) while the add modal is open
  const [role, setRole] = useState(null);

  const requestId = useRef(0); // ignore out-of-order responses
  const timer = useRef(null);
  const blurTimer = useRef(null);

  // Work out whether this user may add codes (skipped when the page passes canAdd).
  useEffect(() => {
    if (!allowCreate || canAdd !== undefined) return;
    let alive = true;
    fetchRole().then((r) => alive && setRole(r));
    return () => {
      alive = false;
    };
  }, [allowCreate, canAdd]);

  const userCanCreate = allowCreate && (canAdd !== undefined ? !!canAdd : ADD_ROLES.includes(role));

  const searchRef = useRef();
  searchRef.current = searchFn || defaultSearchFn;

  const excluded = useMemo(
    () => new Set((excludeCodes || []).map((c) => String(c).toUpperCase())),
    [excludeCodes]
  );
  const isExcluded = (d) => excluded.has(String(d.code).toUpperCase());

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
        if (myId !== requestId.current) return;
        setResults(Array.isArray(list) ? list : []);
      } catch (err) {
        if (myId === requestId.current) setResults([]);
        console.error("Diagnosis search failed:", err);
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

    // Typing again invalidates the previous selection
    if (selected) {
      setSelected(null);
      onClear?.();
    }
  };

  const handleSelect = (diagnosis) => {
    if (isExcluded(diagnosis)) return; // already on the consultation
    setSelected(diagnosis);
    setSearchTerm(labelFor(diagnosis));
    setResults([]);
    setOpen(false);
    onSelect?.(diagnosis);
  };

  const openAdder = () => {
    clearTimeout(blurTimer.current);
    setOpen(false);
    setAdding(searchTerm.trim());
  };

  const handleCreated = (created) => {
    setAdding(null);
    handleSelect(created); // pick it straight away so the work can continue
    onDiagnosisCreated?.(created);
  };

  const trimmedTerm = searchTerm.trim();
  const longEnough = trimmedTerm.length >= minChars;
  const hasCategory = results.some((d) => d.category);
  const addLabel = trimmedTerm ? `+ Add "${trimmedTerm}"` : "+ Add new ICD-10 code";
  const addFooterLabel = trimmedTerm ? `+ Add "${trimmedTerm}" as new code` : "+ Add new ICD-10 code";

  // In browse mode the backend caps the list, so tell the user to type to narrow it.
  const showNarrowHint = !trimmedTerm && results.length >= browseLimit;

  // Keeps focus in the input and stops the click from reaching a result row.
  const addButtonHandlers = {
    onMouseDown: (e) => {
      e.preventDefault();
      e.stopPropagation();
      openAdder();
    },
  };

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
            // Browse mode (minChars = 0): load the list the first time the box opens.
            if (results.length === 0) runSearch(searchTerm);
          }}
          // Delay so onMouseDown on a result fires before the list closes
          onBlur={() => {
            blurTimer.current = setTimeout(() => setOpen(false), 200);
          }}
        />

        {open && searching && results.length === 0 && (
          <div className="text-xs text-muted" style={messageStyle}>
            {trimmedTerm ? "Searching..." : "Loading diagnoses..."}
          </div>
        )}

        {open && !searching && results.length === 0 && longEnough && !selected && (
          <div
            className="text-xs text-muted"
            style={{
              ...messageStyle,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "var(--space-2)",
            }}
          >
            <span>No ICD-10 codes found</span>
            {userCanCreate && (
              <button
                type="button"
                style={addBtnStyle}
                title="Add this as a new ICD-10 code"
                {...addButtonHandlers}
              >
                {addLabel}
              </button>
            )}
          </div>
        )}

        {open && results.length > 0 && (
          <div
            style={{
              ...panelStyle,
              boxShadow: "var(--shadow-lg)",
              maxHeight: 300,
              overflowY: "auto",
            }}
          >
            <table style={tableStyle}>
              {!renderOption && (
                <thead>
                  <tr>
                    <th style={{ ...thStyle, width: 110 }}>Code</th>
                    <th style={thStyle}>Description</th>
                    {hasCategory && <th style={thStyle}>Category</th>}
                  </tr>
                </thead>
              )}
              <tbody>
                {results.map((d, i) => {
                  const taken = isExcluded(d);
                  return (
                    <tr
                      key={d.code}
                      style={{
                        cursor: taken ? "not-allowed" : "pointer",
                        opacity: taken ? 0.55 : 1,
                        borderBottom:
                          i === results.length - 1 ? "none" : "1px solid var(--border-default)",
                        transition: "background var(--duration-fast) var(--ease-standard)",
                      }}
                      onMouseDown={() => handleSelect(d)}
                      onMouseEnter={(e) => (e.currentTarget.style.background = "var(--surface-hover)")}
                      onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                    >
                      {renderOption ? (
                        <td style={tdStyle}>
                          {taken && (
                            <span style={{ ...badgeStyle, marginLeft: 0, marginRight: 8 }}>Added</span>
                          )}
                          {renderOption(d)}
                        </td>
                      ) : (
                        <>
                          <td style={{ ...tdStyle, fontWeight: 600, whiteSpace: "nowrap" }}>{d.code}</td>
                          <td style={tdStyle}>
                            {d.description}
                            {taken && <span style={badgeStyle}>Added</span>}
                          </td>
                          {hasCategory && (
                            <td className="text-muted" style={tdStyle}>
                              {d.category || "—"}
                            </td>
                          )}
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {(userCanCreate || showNarrowHint) && (
              <div style={addFooterStyle}>
                <span className="text-xs text-muted">
                  {results.length} result{results.length === 1 ? "" : "s"}
                  {showNarrowHint ? " · type to narrow" : ""}
                  {userCanCreate ? " · Can't find it?" : ""}
                </span>
                {userCanCreate && (
                  <button
                    type="button"
                    style={addBtnStyle}
                    title="Add this as a new ICD-10 code"
                    {...addButtonHandlers}
                  >
                    {addFooterLabel}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {error && <div className="field-error">{error}</div>}

      {adding !== null && (
        <DiagnosisAddModal
          initialTerm={adding}
          onClose={() => setAdding(null)}
          onCreated={handleCreated}
        />
      )}
    </div>
  );
}