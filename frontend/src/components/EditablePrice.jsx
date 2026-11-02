// src/components/EditablePrice.jsx
//
// Universal click-to-edit money value with AUTO-SAVE.
//
// Three ways to use it (pick one):
//   <EditablePrice invoiceId={inv.id} value={inv.amount} min={Number(inv.amount_paid)} allowZero onSaved={reload} />
//   <EditablePrice catalog={{ kind: "lab_test", id: test.id }} value={test.price} onSaved={...} />
//   <EditablePrice onSave={async (n) => myApiCall(n)} value={x} />
//
// Behaviour:
//   * Shows the formatted amount; click to edit.
//   * Saves automatically ~0.9s after you stop typing, and instantly on
//     blur / Enter. Esc cancels. No "Save" button anywhere.
//   * Shows a spinner while saving, a tick when saved, and reverts to the
//     last saved amount (with the server's message) if the save fails.
//   * Only roles in `allowedRoles` see the edit affordance; everyone else
//     just sees the number. The backend enforces the same roles.

import { useEffect, useRef, useState } from "react";
import { useAuth, ROLES } from "../context/AuthContext";
import { updateInvoiceAmount, updateCatalogPrice } from "../services/api";
import { formatCurrency } from "../utils/formatters";
import { toast } from "../context/ToastContext";

// Keep in sync with PRICE_EDIT_ROLES in api/views.py
const DEFAULT_ROLES = [
  ROLES.DOCTOR,
  ROLES.NURSE,
  ROLES.CASHIER,
  ROLES.PHARMACIST,
  ROLES.ACCOUNTANT,
  ROLES.LAB_TECHNOLOGIST,
  ROLES.RADIOLOGIST,
  ROLES.SUPER_ADMIN,
  ROLES.GROUP_ADMIN,
];

export default function EditablePrice({
  value,
  invoiceId,
  catalog,
  onSave,
  onSaved,
  min = 0,
  allowZero,
  allowedRoles = DEFAULT_ROLES,
  disabled = false,
  debounceMs = 900,
  inputWidth = 110,
  className = "",
  title = "Click to edit — saves automatically",
}) {
  const { hasRole } = useAuth();
  const canEdit = !disabled && hasRole(...allowedRoles);
  const zeroOk = allowZero ?? Boolean(invoiceId);

  const [saved, setSaved] = useState(Number(value) || 0);
  const [draft, setDraft] = useState(String(value ?? ""));
  const [editing, setEditing] = useState(false);
  const [status, setStatus] = useState("idle"); // idle | saving | saved | error
  const [errorMsg, setErrorMsg] = useState("");

  const savedRef = useRef(saved);
  savedRef.current = saved;
  const timer = useRef(null);
  const seq = useRef(0);
  const cancelled = useRef(false);

  // Follow the parent's value whenever we're not mid-edit.
  useEffect(() => {
    if (!editing && status !== "saving") {
      setSaved(Number(value) || 0);
      setDraft(String(value ?? ""));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  useEffect(() => () => clearTimeout(timer.current), []);

  const validate = (raw) => {
    if (raw === "" || raw === null) return "Enter an amount.";
    const n = Number(raw);
    if (!Number.isFinite(n)) return "Enter a valid number.";
    if (n < 0) return "Amount cannot be negative.";
    if (n === 0 && !zeroOk) return "Amount must be greater than 0.";
    if (n < min) return `Cannot be lower than ${formatCurrency(min)} (already paid).`;
    return null;
  };

  const persist = async (raw) => {
    const problem = validate(raw);
    if (problem) {
      setStatus("error");
      setErrorMsg(problem);
      setDraft(String(savedRef.current));
      toast.error(problem);
      return;
    }
    const next = Number(raw);
    if (next === savedRef.current) {
      setStatus("idle");
      return;
    }

    const mySeq = ++seq.current;
    setStatus("saving");
    setErrorMsg("");
    try {
      let res;
      if (onSave) res = await onSave(next);
      else if (invoiceId) res = await updateInvoiceAmount(invoiceId, next);
      else if (catalog) res = await updateCatalogPrice(catalog.kind, catalog.id, next);
      else throw new Error("EditablePrice needs invoiceId, catalog or onSave.");

      if (mySeq !== seq.current) return; // a newer edit superseded this one
      setSaved(next);
      setStatus("saved");
      onSaved?.(next, res);
      setTimeout(() => {
        if (mySeq === seq.current) setStatus("idle");
      }, 1500);
    } catch (err) {
      if (mySeq !== seq.current) return;
      setStatus("error");
      setErrorMsg(err.message || "Could not save");
      setDraft(String(savedRef.current));
      toast.error(err.message || "Could not save the amount");
    }
  };

  const handleChange = (e) => {
    const v = e.target.value;
    setDraft(v);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => persist(v), debounceMs);
  };

  const handleBlur = () => {
    clearTimeout(timer.current);
    setEditing(false);
    if (cancelled.current) {
      cancelled.current = false;
      setDraft(String(savedRef.current));
      return;
    }
    persist(draft);
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter") e.currentTarget.blur();
    if (e.key === "Escape") {
      cancelled.current = true;
      e.currentTarget.blur();
    }
  };

  const shown = status === "saving" ? Number(draft) || 0 : saved;

  const indicator =
    status === "saving" ? (
      <span className="spinner-border spinner-border-sm ms-1" aria-label="Saving" />
    ) : status === "saved" ? (
      <i className="bi bi-check2 text-success ms-1" aria-label="Saved" />
    ) : status === "error" ? (
      <i className="bi bi-exclamation-circle text-danger ms-1" title={errorMsg} aria-label={errorMsg} />
    ) : null;

  if (!canEdit) {
    return <span className={className}>{formatCurrency(shown)}</span>;
  }

  if (editing) {
    return (
      <span className={className} style={{ display: "inline-flex", alignItems: "center" }}>
        <input
          type="number"
          inputMode="decimal"
          step="0.01"
          min={min}
          className="input"
          style={{ width: inputWidth, padding: "2px 6px", height: 28 }}
          value={draft}
          autoFocus
          onFocus={(e) => e.target.select()}
          onChange={handleChange}
          onBlur={handleBlur}
          onKeyDown={handleKeyDown}
        />
        {indicator}
      </span>
    );
  }

  return (
    <button
      type="button"
      className={className}
      title={status === "error" ? errorMsg : title}
      onClick={(e) => {
        e.stopPropagation();
        setEditing(true);
      }}
      style={{
        background: "none",
        border: "none",
        padding: 0,
        font: "inherit",
        fontWeight: "inherit",
        color: "inherit",
        cursor: "text",
        borderBottom: "1px dashed var(--text-muted, #9ca3af)",
      }}
    >
      {formatCurrency(shown)}
      {indicator}
    </button>
  );
}
