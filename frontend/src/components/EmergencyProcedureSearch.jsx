// src/components/EmergencyProcedureSearch.jsx
//
// Reusable procedure picker for Emergency Department pages. Click the box to
// see EVERY active ED procedure in the catalog (scrollable); type to narrow by
// name or code.
//
// Doctors, nurses, Super Admin and Group Admin can also ADD a procedure that
// isn't in the ED catalog yet (name + price, optional code). It is saved to the
// catalog and selected immediately, so the order can continue. Everyone else
// can search and select only.
//
// Props
//   onSelect(procedure)   called when the user picks one                (required)
//   onClear()             called when the user edits the text after a selection
//   label                 field label                     (default "Procedure")
//   required              shows the red * on the label    (default false)
//   error                 validation message under the input
//   placeholder           input placeholder
//   minChars              characters needed before searching (default 0 = browse all)
//   debounceMs            wait after typing before calling API (default 250)
//   disabled              disable the input
//   showPrice             show "KES <price>" in results       (default true)
//   id                    input id (make it unique if several on one page)
//   searchFn(query)       async fn returning an array of procedures. Defaults to
//                         /emergency-procedure-catalog/autocomplete/.
//   addFn(payload)        async fn that creates a procedure and returns it.
//                         Defaults to /emergency-procedure-catalog/quick-add/.
//   allowCreate           set false to turn "Add new procedure" off (default true)
//   canCreate             optional override; by default the user's role is looked up
//   onProcedureCreated(p) called after a new procedure is added (it is also
//                         passed to onSelect, so most pages need nothing extra)
//
// To clear the box from the parent after saving, change its `key`.
//
// Example
//   <EmergencyProcedureSearch
//     key={procKey}
//     required
//     onSelect={(p) => setSelectedProcedure(p.id)}
//     onClear={() => setSelectedProcedure("")}
//   />

import { useState, useEffect, useRef, useMemo } from "react";
import {
  searchEmergencyProcedures,
  quickAddEmergencyProcedure,
  getMe,
} from "../services/api";
import Modal from "./Modal";

// Must match EMERGENCY_PROCEDURE_ADD_ROLES on the backend.
const ADD_ROLES = ["DOCTOR", "NURSE", "SUPER_ADMIN", "GROUP_ADMIN"];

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

const defaultSearchFn = async (query) => {
  const data = await searchEmergencyProcedures(query);
  return Array.isArray(data) ? data : data?.results || [];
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

const validateAdd = (form) => {
  const errs = {};
  if (!form.name.trim()) errs.name = "Name is required.";
  if (form.price === "" || Number.isNaN(Number(form.price)) || Number(form.price) <= 0) {
    errs.price = "Enter the price (more than 0).";
  }
  if (form.code.trim().length > 20) errs.code = "20 characters at most.";
  return errs;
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

const messageStyle = {
  ...panelStyle,
  padding: "var(--space-2) var(--space-3)",
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "var(--space-2)",
};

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

// ---------------------------------------------------------------------------
// Add-procedure modal (nested so it stacks cleanly over any parent dialog)
// ---------------------------------------------------------------------------
function ProcedureAddModal({ initialName, addFn, onClose, onCreated }) {
  const initial = useMemo(() => ({ name: initialName || "", price: "", code: "" }), [initialName]);
  const [form, setForm] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [tried, setTried] = useState(false);

  const errors = validateAdd(form);
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);

  const set = (key) => (e) => {
    setSaveError("");
    setForm((f) => ({ ...f, [key]: e.target.value }));
  };

  const requestClose = () => {
    if (saving) return;
    if (dirty && !window.confirm("Discard this new procedure?")) return;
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
      const created = await addFn(payload);
      onCreated(created);
    } catch (err) {
      setSaveError(errorText(err, "Could not add the procedure."));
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
        {saving ? "Adding..." : "Add & select"}
      </button>
    </>
  );

  return (
    <Modal nested show onClose={requestClose} title="Add new emergency procedure" size="sm" footer={footer}>
      <div style={{ display: "grid", gap: "var(--space-3)" }}>
        <div className="text-xs text-muted">
          This saves the procedure to the emergency procedure catalog so it can be ordered now
          and found by everyone later.
        </div>

        <div className="field">
          <label className="field-label">
            Procedure name <span className="required">*</span>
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
          <div className="field">
            <label className="field-label">Code</label>
            <input
              className={`input ${tried && errors.code ? "has-error" : ""}`}
              value={form.code}
              onChange={set("code")}
              placeholder="Auto-generated"
              maxLength={20}
            />
            {fieldError("code")}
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
export default function EmergencyProcedureSearch({
  onSelect,
  onClear,
  label = "Procedure",
  required = false,
  error = "",
  placeholder = "Click to browse or type to search procedures...",
  minChars = 0,
  debounceMs = 250,
  disabled = false,
  showPrice = true,
  id = "emergency_procedure_search",
  searchFn,
  addFn,
  allowCreate = true,
  canCreate,
  onProcedureCreated,
}) {
  const [searchTerm, setSearchTerm] = useState("");
  const [results, setResults] = useState([]);
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState(null);
  const [adding, setAdding] = useState(null); // string (prefilled name) while the add modal is open
  const [role, setRole] = useState(null);

  const requestId = useRef(0);
  const timer = useRef(null);
  const blurTimer = useRef(null);

  useEffect(() => {
    if (!allowCreate || canCreate !== undefined) return;
    let alive = true;
    fetchRole().then((r) => alive && setRole(r));
    return () => {
      alive = false;
    };
  }, [allowCreate, canCreate]);

  const userCanCreate =
    allowCreate && (canCreate !== undefined ? !!canCreate : ADD_ROLES.includes(role));

  const searchRef = useRef();
  searchRef.current = searchFn || defaultSearchFn;
  const addRef = useRef();
  addRef.current = addFn || quickAddEmergencyProcedure;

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
        console.error("Emergency procedure search failed:", err);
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

  const handleSelect = (procedure) => {
    setSelected(procedure);
    setSearchTerm(procedure.name);
    setResults([]);
    setOpen(false);
    onSelect?.(procedure);
  };

  const openAdder = () => {
    clearTimeout(blurTimer.current);
    setOpen(false);
    setAdding(searchTerm.trim());
  };

  const handleCreated = (created) => {
    setAdding(null);
    handleSelect(created); // pick it straight away so the order can continue
    onProcedureCreated?.(created);
  };

  const canSearchNow = searchTerm.trim().length >= minChars;
  const hasPrice = (p) => p.price != null && p.price !== "";

  // preventDefault keeps focus in the input; stopPropagation stops row selection.
  const addButtonHandlers = {
    onMouseDown: (e) => {
      e.preventDefault();
      e.stopPropagation();
      openAdder();
    },
  };
  const addLabel = searchTerm.trim() ? `+ Add "${searchTerm.trim()}"` : "+ Add new procedure";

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
            if (selected || !canSearchNow) return;
            setOpen(true);
            // Browse mode: load the full list the first time the box is opened.
            if (results.length === 0) runSearch(searchTerm);
          }}
          // Delay so onMouseDown on a row fires before the list closes
          onBlur={() => {
            blurTimer.current = setTimeout(() => setOpen(false), 200);
          }}
        />

        {open && searching && results.length === 0 && (
          <div className="text-xs text-muted" style={messageStyle}>
            Loading procedures...
          </div>
        )}

        {open && !searching && results.length === 0 && canSearchNow && !selected && (
          <div className="text-xs text-muted" style={messageStyle}>
            <span>No procedures found</span>
            {userCanCreate && (
              <button type="button" style={addBtnStyle} title="Add this as a new procedure" {...addButtonHandlers}>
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
              maxHeight: 320,
              overflowY: "auto",
            }}
          >
            <table style={tableStyle}>
              <thead>
                <tr>
                  <th style={thStyle}>Procedure</th>
                  <th style={thStyle}>Code</th>
                  {showPrice && <th style={{ ...thStyle, textAlign: "right" }}>Price</th>}
                </tr>
              </thead>
              <tbody>
                {results.map((p, i) => (
                  <tr
                    key={p.id}
                    style={{
                      cursor: "pointer",
                      borderBottom:
                        i === results.length - 1 ? "none" : "1px solid var(--border-default)",
                      transition: "background var(--duration-fast) var(--ease-standard)",
                    }}
                    onMouseDown={() => handleSelect(p)}
                    onMouseEnter={(e) => (e.currentTarget.style.background = "var(--surface-hover)")}
                    onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                  >
                    <td style={{ ...tdStyle, fontWeight: 600 }}>{p.name}</td>
                    <td className="text-muted" style={{ ...tdStyle, whiteSpace: "nowrap" }}>
                      {p.code || "—"}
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
                        {hasPrice(p) ? `KES ${p.price}` : "—"}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>

            <div style={footerStyle}>
              <span className="text-xs text-muted">
                {results.length} procedure{results.length === 1 ? "" : "s"}
                {userCanCreate ? " · Can't find it?" : ""}
              </span>
              {userCanCreate && (
                <button type="button" style={addBtnStyle} title="Add this as a new procedure" {...addButtonHandlers}>
                  {addLabel}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {error && <div className="field-error">{error}</div>}

      {adding !== null && (
        <ProcedureAddModal
          initialName={adding}
          addFn={(payload) => addRef.current(payload)}
          onClose={() => setAdding(null)}
          onCreated={handleCreated}
        />
      )}
    </div>
  );
}