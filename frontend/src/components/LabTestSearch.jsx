// src/components/LabTestSearch.jsx
//
// Reusable lab test search box for every HMIS page that orders lab tests.
// Reads the shared LabTestCatalog via /lab-tests-catalog/autocomplete/.
// Same behaviour as MedicineSearch: debounced, ignores out-of-order responses,
// clears the selection if the user edits the text afterwards.
//
// BROWSE MODE
//   Click the box to see EVERY active test (scrollable); type to narrow by name
//   or code. Pages that pass their own `searchFn` keep the "type at least 2
//   characters" behaviour unless they also pass `minChars`.
//
// CLINICAL STAFF TOOLS (opt-out)
//   Doctors, nurses, lab technologists, Super Admin and Group Admin get:
//     * an "Edit" button on every row (name, price, visibility).
//     * "+ Add new test" when the test they need isn't found. It creates the
//       catalog entry and selects it so the order can continue.
//   Hidden (inactive) tests are removed from normal pickers; editors still see
//   them greyed out so they can make them visible again.
//   NOTE: the catalog is shared across all branches, so price edits apply everywhere.
//
// Props
//   onSelect(test)       called when the user picks a test            (required)
//   onClear()            called when the user edits text after a selection
//   label, required, error, placeholder, minChars, debounceMs, disabled, id
//   showPrice            show "KES <price>" in results                (default true)
//   showCode             show the test code under the name            (default true)
//   searchFn(query)      async fn returning an array of tests
//   renderOption(t)      optional custom row content
//   editable / allowCreate  set false to turn the feature off         (default true)
//   canEdit              optional override of the role check
//   onTestUpdated(t) / onTestCreated(t)
//
// To clear the box from the parent, change its `key`:
//   <LabTestSearch key={labKey} ... />   then   setLabKey(k => k + 1)
//
// Example
//   <LabTestSearch
//     required
//     onSelect={(t) => setForm((f) => ({ ...f, test: t.id }))}
//     onClear={() => setForm((f) => ({ ...f, test: "" }))}
//   />

import { useState, useEffect, useRef, useMemo } from "react";
import { searchLabTests, updateLabTest, quickAddLabTest, getMe } from "../services/api";
import Modal from "./Modal";

// Must match LAB_CATALOG_EDIT_ROLES on the backend.
const EDIT_ROLES = ["DOCTOR", "NURSE", "LAB_TECHNOLOGIST", "SUPER_ADMIN", "GROUP_ADMIN"];

let rolePromise = null;
const fetchRole = () => {
  if (!rolePromise) {
    rolePromise = getMe()
      .then((u) => u?.role || null)
      .catch(() => {
        rolePromise = null;
        return null;
      });
  }
  return rolePromise;
};

const defaultSearchFn = async (query, includeHidden) => {
  const data = await searchLabTests(query, { includeHidden });
  return Array.isArray(data) ? data : data?.results || [];
};

const isHidden = (t) => t?.is_active === false;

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
// Form helpers
// ---------------------------------------------------------------------------
const toForm = (t) => ({
  name: t.name ?? "",
  price: t.price ?? "",
  is_active: t.is_active !== false,
});

const buildPatch = (original, form) => {
  const o = toForm(original);
  const patch = {};
  if (form.name.trim() !== String(o.name).trim()) patch.name = form.name.trim();
  if (Number(form.price) !== Number(o.price)) patch.price = form.price;
  if (form.is_active !== o.is_active) patch.is_active = form.is_active;
  return patch;
};

const validatePrice = (price) =>
  price === "" || Number.isNaN(Number(price)) || Number(price) <= 0
    ? "Enter the price (more than 0)."
    : "";

const validateForm = (form) => {
  const errs = {};
  if (!form.name.trim()) errs.name = "Name is required.";
  const p = validatePrice(form.price);
  if (p) errs.price = p;
  return errs;
};

const emptyAddForm = (name = "") => ({ name, code: "", price: "" });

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
const editBtnStyle = {
  padding: "2px 8px",
  fontSize: "0.75rem",
  borderRadius: "var(--radius-md)",
  border: "1px solid var(--border-default)",
  background: "transparent",
  color: "inherit",
  cursor: "pointer",
};
const addBtnStyle = { ...editBtnStyle, padding: "3px 10px", fontWeight: 600, whiteSpace: "nowrap" };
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
const gridStyle = { display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-3)" };

// ---------------------------------------------------------------------------
// Edit modal
// ---------------------------------------------------------------------------
function LabTestEditModal({ test, onClose, onSaved }) {
  const [form, setForm] = useState(() => toForm(test));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");

  const patch = useMemo(() => buildPatch(test, form), [test, form]);
  const dirty = Object.keys(patch).length > 0;
  const errors = validateForm(form);
  const valid = Object.keys(errors).length === 0;

  const set = (key) => (e) => {
    setSaveError("");
    setForm((f) => ({ ...f, [key]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  };

  const requestClose = () => {
    if (saving) return;
    if (dirty && !window.confirm("Discard unsaved changes?")) return;
    onClose();
  };

  const handleSave = async () => {
    if (!dirty || !valid || saving) return;
    setSaving(true);
    setSaveError("");
    try {
      const updated = await updateLabTest(test.id, patch);
      onSaved({ ...test, ...updated });
    } catch (err) {
      setSaveError(errorText(err, "Could not save changes."));
      setSaving(false);
    }
  };

  const fieldError = (k) => (dirty && errors[k] ? <div className="field-error">{errors[k]}</div> : null);

  const footer = (
    <>
      <span className="text-xs text-muted" style={{ marginRight: "auto" }}>
        {dirty ? "Unsaved changes" : "No changes yet"}
      </span>
      <button type="button" className="btn btn-secondary" onClick={requestClose} disabled={saving}>
        Cancel
      </button>
      <button type="button" className="btn btn-primary" onClick={handleSave} disabled={!dirty || !valid || saving}>
        {saving ? "Saving..." : "Save"}
      </button>
    </>
  );

  return (
    <Modal nested show onClose={requestClose} title="Edit lab test" size="sm" footer={footer}>
      <div style={{ display: "grid", gap: "var(--space-3)" }}>
        <div className="field">
          <label className="field-label">
            Name <span className="required">*</span>
          </label>
          <input
            className={`input ${errors.name && dirty ? "has-error" : ""}`}
            value={form.name}
            onChange={set("name")}
            autoFocus
          />
          {fieldError("name")}
        </div>

        <div style={gridStyle}>
          <div className="field">
            <label className="field-label">Code</label>
            <input className="input" value={test.code ?? ""} disabled />
          </div>
          <div className="field">
            <label className="field-label">
              Price (KES) <span className="required">*</span>
            </label>
            <input
              className="input"
              type="number"
              min="0"
              step="0.01"
              value={form.price}
              onChange={set("price")}
            />
            {fieldError("price")}
          </div>
        </div>
        <div className="text-xs text-muted" style={{ marginTop: "calc(var(--space-2) * -1)" }}>
          The lab catalog is shared by all branches, so a price change applies everywhere. Invoices already raised keep their old price.
        </div>

        <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
          <input type="checkbox" checked={form.is_active} onChange={set("is_active")} />
          <span>
            <strong>Visible in lab test search</strong>
            <span className="text-xs text-muted" style={{ display: "block" }}>
              Turn off to hide this test from pickers so it can't be ordered.
            </span>
          </span>
        </label>

        {saveError && <div className="field-error">{saveError}</div>}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Add modal
// ---------------------------------------------------------------------------
function LabTestAddModal({ initialName, onClose, onCreated }) {
  const initial = useMemo(() => emptyAddForm(initialName), [initialName]);
  const [form, setForm] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [tried, setTried] = useState(false);

  const errors = validateForm(form);
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);

  const set = (key) => (e) => {
    setSaveError("");
    setForm((f) => ({ ...f, [key]: e.target.value }));
  };

  const requestClose = () => {
    if (saving) return;
    if (dirty && !window.confirm("Discard this new lab test?")) return;
    onClose();
  };

  const handleSave = async () => {
    if (saving) return;
    setTried(true);
    if (Object.keys(errors).length > 0) return;
    setSaving(true);
    setSaveError("");
    try {
      const payload = { name: form.name.trim(), price: form.price };
      if (form.code.trim()) payload.code = form.code.trim();
      const created = await quickAddLabTest(payload);
      onCreated(created);
    } catch (err) {
      setSaveError(errorText(err, "Could not add the lab test."));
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
    <Modal nested show onClose={requestClose} title="Add new lab test" size="sm" footer={footer}>
      <div style={{ display: "grid", gap: "var(--space-3)" }}>
        <div className="text-xs text-muted">
          This adds the test to the shared lab catalog right away, so you can order it now. The lab can review the details later.
        </div>

        <div className="field">
          <label className="field-label">
            Name <span className="required">*</span>
          </label>
          <input
            className={`input ${tried && errors.name ? "has-error" : ""}`}
            value={form.name}
            onChange={set("name")}
            autoFocus
          />
          {fieldError("name")}
        </div>

        <div style={gridStyle}>
          <div className="field">
            <label className="field-label">Code</label>
            <input className="input" value={form.code} onChange={set("code")} placeholder="Auto-generated" />
          </div>
          <div className="field">
            <label className="field-label">
              Price (KES) <span className="required">*</span>
            </label>
            <input
              className={`input ${tried && errors.price ? "has-error" : ""}`}
              type="number"
              min="0"
              step="0.01"
              value={form.price}
              onChange={set("price")}
            />
            {fieldError("price")}
          </div>
        </div>

        {saveError && <div className="field-error">{saveError}</div>}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------
export default function LabTestSearch({
  onSelect,
  onClear,
  label = "Lab Test",
  required = false,
  error = "",
  placeholder = "Click to browse or type to search lab tests...",
  minChars: minCharsProp,
  debounceMs = 300,
  disabled = false,
  showPrice = true,
  showCode = true,
  id = "lab_test_search",
  searchFn,
  renderOption,
  editable = true,
  allowCreate = true,
  canEdit,
  onTestUpdated,
  onTestCreated,
}) {
  const [searchTerm, setSearchTerm] = useState("");
  const [results, setResults] = useState([]);
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState(null);
  const [editing, setEditing] = useState(null);
  const [adding, setAdding] = useState(null);
  const [role, setRole] = useState(null);

  const requestId = useRef(0);
  const timer = useRef(null);
  const blurTimer = useRef(null);

  const minChars = minCharsProp ?? (searchFn ? 2 : 0);

  useEffect(() => {
    if (!editable || canEdit !== undefined) return;
    let alive = true;
    fetchRole().then((r) => alive && setRole(r));
    return () => {
      alive = false;
    };
  }, [editable, canEdit]);

  const userCanEdit = editable && (canEdit !== undefined ? !!canEdit : EDIT_ROLES.includes(role));
  const userCanCreate = userCanEdit && allowCreate;

  const searchRef = useRef();
  searchRef.current = searchFn || ((q) => defaultSearchFn(q, userCanEdit));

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
      requestId.current += 1;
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
        console.error("Lab test search failed:", err);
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
    if (selected) {
      setSelected(null);
      onClear?.();
    }
  };

  const handleSelect = (test) => {
    if (isHidden(test)) return;
    setSelected(test);
    setSearchTerm(test.name);
    setResults([]);
    setOpen(false);
    onSelect?.(test);
  };

  const openEditor = (test) => {
    clearTimeout(blurTimer.current);
    setOpen(false);
    setEditing(test);
  };

  const openAdder = () => {
    clearTimeout(blurTimer.current);
    setOpen(false);
    setAdding(searchTerm.trim());
  };

  const handleSaved = (updated) => {
    setEditing(null);
    setResults((prev) => prev.map((t) => (t.id === updated.id ? { ...t, ...updated } : t)));
    if (selected?.id === updated.id) {
      if (isHidden(updated)) {
        setSelected(null);
        setSearchTerm("");
        onClear?.();
      } else {
        setSelected(updated);
        setSearchTerm(updated.name);
      }
    }
    onTestUpdated?.(updated);
  };

  const handleCreated = (created) => {
    setAdding(null);
    handleSelect(created);
    onTestCreated?.(created);
  };

  const longEnough = searchTerm.trim().length >= minChars;
  const hasPrice = (t) => t.price != null && t.price !== "";

  const addButtonHandlers = {
    onMouseDown: (e) => {
      e.preventDefault();
      e.stopPropagation();
      openAdder();
    },
  };

  const trimmedTerm = searchTerm.trim();
  const addLabel = trimmedTerm ? `+ Add "${trimmedTerm}"` : "+ Add new test";
  const addFooterLabel = trimmedTerm ? `+ Add "${trimmedTerm}" as new test` : "+ Add new test";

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
            if (results.length === 0) runSearch(searchTerm);
          }}
          onBlur={() => {
            blurTimer.current = setTimeout(() => setOpen(false), 200);
          }}
        />

        {open && searching && results.length === 0 && (
          <div className="text-xs text-muted" style={messageStyle}>
            {trimmedTerm ? "Searching..." : "Loading lab tests..."}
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
            <span>No lab tests found</span>
            {userCanCreate && (
              <button type="button" style={addBtnStyle} title="Add this as a new lab test" {...addButtonHandlers}>
                {addLabel}
              </button>
            )}
          </div>
        )}

        {open && results.length > 0 && (
          <div style={{ ...panelStyle, boxShadow: "var(--shadow-lg)", maxHeight: 300, overflowY: "auto" }}>
            <table style={tableStyle}>
              {!renderOption && (
                <thead>
                  <tr>
                    <th style={thStyle}>Lab Test</th>
                    {showPrice && <th style={{ ...thStyle, textAlign: "right" }}>Price</th>}
                    {userCanEdit && <th style={thStyle} aria-label="Actions" />}
                  </tr>
                </thead>
              )}
              <tbody>
                {results.map((t, i) => {
                  const hidden = isHidden(t);
                  return (
                    <tr
                      key={t.id}
                      style={{
                        cursor: hidden ? "not-allowed" : "pointer",
                        opacity: hidden ? 0.55 : 1,
                        borderBottom: i === results.length - 1 ? "none" : "1px solid var(--border-default)",
                        transition: "background var(--duration-fast) var(--ease-standard)",
                      }}
                      onMouseDown={() => handleSelect(t)}
                      onMouseEnter={(e) => (e.currentTarget.style.background = "var(--surface-hover)")}
                      onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                    >
                      {renderOption ? (
                        <td style={tdStyle}>
                          {hidden && <span style={{ ...badgeStyle, marginLeft: 0, marginRight: 8 }}>Hidden</span>}
                          {renderOption(t)}
                        </td>
                      ) : (
                        <>
                          <td style={{ ...tdStyle, fontWeight: 600 }}>
                            {t.name}
                            {hidden && <span style={badgeStyle}>Hidden</span>}
                            {showCode && t.code && (
                              <span className="text-xs text-muted" style={{ display: "block", fontWeight: 400 }}>
                                {t.code}
                              </span>
                            )}
                          </td>
                          {showPrice && (
                            <td
                              className="text-muted"
                              style={{
                                ...tdStyle,
                                textAlign: "right",
                                whiteSpace: "nowrap",
                                fontVariantNumeric: "tabular-nums",
                              }}
                            >
                              {hasPrice(t) ? `KES ${t.price}` : "—"}
                            </td>
                          )}
                        </>
                      )}
                      {userCanEdit && (
                        <td style={{ ...tdStyle, textAlign: "right", width: 1, whiteSpace: "nowrap" }}>
                          <button
                            type="button"
                            style={editBtnStyle}
                            title="Edit lab test"
                            onMouseDown={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              openEditor(t);
                            }}
                          >
                            Edit
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {userCanCreate && (
              <div style={addFooterStyle}>
                <span className="text-xs text-muted">
                  {results.length} test{results.length === 1 ? "" : "s"} · Can't find it?
                </span>
                <button type="button" style={addBtnStyle} title="Add this as a new lab test" {...addButtonHandlers}>
                  {addFooterLabel}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {error && <div className="field-error">{error}</div>}

      {editing && <LabTestEditModal test={editing} onClose={() => setEditing(null)} onSaved={handleSaved} />}
      {adding !== null && (
        <LabTestAddModal initialName={adding} onClose={() => setAdding(null)} onCreated={handleCreated} />
      )}
    </div>
  );
}