import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "../../context/ToastContext";
import { formatCurrency } from "../../utils/formatters";
import {
  getEmergencyBayOverview,
  createEmergencyBay,
  updateEmergencyBay,
  deleteEmergencyBay,
  setEmergencyBayStatus,
} from "../../services/api";

const ZONES = [
  ["TRIAGE", "Triage"], ["RESUSCITATION", "Resuscitation"],
  ["GENERAL", "General ED"], ["OBSERVATION", "Observation"],
];
const zoneLabel = (v) => ZONES.find(([k]) => k === v)?.[1] || v;

const STATUS_META = {
  AVAILABLE: { label: "Available", badge: "badge-success" },
  OCCUPIED: { label: "Occupied", badge: "badge-danger" },
  CLEANING: { label: "Cleaning", badge: "badge-warning" },
};

const TRIAGE_META = {
  1: { label: "Resuscitation", badge: "badge-danger" },
  2: { label: "Emergent", badge: "badge-warning" },
  3: { label: "Urgent", badge: "badge-primary" },
  4: { label: "Less Urgent", badge: "badge-info" },
  5: { label: "Non-Urgent", badge: "badge-neutral" },
};

// ---------------------------------------------------------------------------
// Tiny JS modal. `active` = only the top-most modal reacts to Escape.
// ---------------------------------------------------------------------------
function Modal({ title, icon, onClose, children, footer, width = 560, zIndex = 1050, active = true }) {
  useEffect(() => {
    if (!active) return;
    const onKey = (e) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, active]);

  return (
    <div
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      style={{
        position: "fixed", inset: 0, zIndex, background: "rgba(0,0,0,.5)",
        display: "flex", alignItems: "center", justifyContent: "center", padding: 16,
      }}
    >
      <div
        className="card"
        role="dialog"
        aria-modal="true"
        style={{ width: "100%", maxWidth: width, maxHeight: "90vh", display: "flex", flexDirection: "column", margin: 0 }}
      >
        <div className="card-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h5 className="card-title" style={{ marginBottom: 0 }}>
            {icon && <i className={`bi ${icon} me-2`}></i>}{title}
          </h5>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Close">
            <i className="bi bi-x-lg"></i>
          </button>
        </div>
        <div className="card-body" style={{ overflowY: "auto" }}>{children}</div>
        {footer && (
          <div className="card-footer" style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

const Field = ({ label, required, hint, children }) => (
  <div className="field" style={{ marginBottom: "var(--space-3)" }}>
    <label className="field-label">{label} {required && <span className="required">*</span>}</label>
    {children}
    {hint && <div className="text-sm text-muted" style={{ marginTop: 4 }}>{hint}</div>}
  </div>
);

const Info = ({ label, value }) => (
  <div className="info-item">
    <div className="info-item__label">{label}</div>
    <div className="info-item__value">{value || "—"}</div>
  </div>
);

// ---------------------------------------------------------------------------
// Create / edit bay
// ---------------------------------------------------------------------------
function BayFormModal({ bay, onClose, onSaved }) {
  const editing = !!bay;
  const [form, setForm] = useState({
    bay_number: bay?.bay_number || "",
    zone: bay?.zone || "GENERAL",
    hourly_rate: bay?.hourly_rate ?? "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    setError("");
    if (!form.bay_number.trim()) return setError("Bay number is required.");
    if (form.hourly_rate === "" || Number(form.hourly_rate) < 0) return setError("Enter an hourly rate (0 or more).");
    setSaving(true);
    try {
      const payload = { ...form, bay_number: form.bay_number.trim(), hourly_rate: Number(form.hourly_rate) };
      if (editing) await updateEmergencyBay(bay.id, payload);
      else await createEmergencyBay(payload);
      toast.success(editing ? "Bay updated." : "Bay created.");
      onSaved();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={editing ? `Edit Bay ${bay.bay_number}` : "Add Emergency Bay"}
      icon="bi-plus-square"
      onClose={onClose}
      zIndex={1070}
      width={480}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" form="bay-form" className="btn btn-primary" disabled={saving}>
            {saving ? "Saving..." : editing ? "Save Changes" : "Create Bay"}
          </button>
        </>
      }
    >
      {error && (
        <div className="text-danger" style={{ marginBottom: "var(--space-3)" }}>
          <i className="bi bi-exclamation-circle me-1"></i>{error}
        </div>
      )}
      <form id="bay-form" onSubmit={submit}>
        <Field label="Bay Number" required>
          <input
            className="input" value={form.bay_number} onChange={set("bay_number")}
            placeholder="e.g. R1 or 12" maxLength={20} autoFocus
          />
        </Field>
        <Field label="Zone" required>
          <select className="select" value={form.zone} onChange={set("zone")}>
            {ZONES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Field>
        <Field
          label="Hourly Rate (KES)" required
          hint={
            editing && bay.status === "OCCUPIED"
              ? "A patient is in this bay now. The new rate may apply to their bill when they are discharged."
              : "Charged per hour of bay time when the patient leaves the ED."
          }
        >
          <input
            type="number" min="0" step="0.01" className="input"
            value={form.hourly_rate} onChange={set("hourly_rate")}
          />
        </Field>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Delete confirmation
// ---------------------------------------------------------------------------
function DeleteBayModal({ bay, onClose, onDeleted }) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  const blocked = bay.status === "OCCUPIED";

  const confirm = async () => {
    setError("");
    setDeleting(true);
    try {
      await deleteEmergencyBay(bay.id);
      toast.success(`Bay ${bay.bay_number} deleted.`);
      onDeleted();
    } catch (err) {
      setError(err.message);
      setDeleting(false);
    }
  };

  return (
    <Modal
      title="Delete Bay"
      icon="bi-trash"
      onClose={onClose}
      zIndex={1090}
      width={440}
      footer={
        <>
          <button className="btn btn-secondary" onClick={onClose} disabled={deleting}>Cancel</button>
          {!blocked && (
            <button className="btn btn-danger" onClick={confirm} disabled={deleting}>
              {deleting ? "Deleting..." : "Yes, Delete Bay"}
            </button>
          )}
        </>
      }
    >
      {error && (
        <div className="text-danger" style={{ marginBottom: "var(--space-3)" }}>
          <i className="bi bi-exclamation-circle me-1"></i>{error}
        </div>
      )}
      {blocked ? (
        <div className="text-danger">
          <i className="bi bi-exclamation-triangle me-1"></i>
          Bay <strong>{bay.bay_number}</strong> has a patient in it. Discharge or transfer the patient first.
        </div>
      ) : (
        <>
          <p>Delete <strong>Bay {bay.bay_number}</strong> ({zoneLabel(bay.zone)})?</p>
          <p className="text-sm text-muted">
            It will no longer appear on the board or when registering emergencies. Past ED visits keep their history.
          </p>
        </>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Bay detail + patient in it
// ---------------------------------------------------------------------------
function BayDetailModal({ bay, canManage, busy, active, onClose, onEdit, onDelete, onStatus, onOpenVisit }) {
  const p = bay.current_patient;
  const triage = p ? TRIAGE_META[p.triage_level] : null;
  const st = STATUS_META[bay.status] || { label: bay.status, badge: "badge-neutral" };

  return (
    <Modal
      title={`Bay ${bay.bay_number}`}
      icon="bi-heart-pulse"
      width={680}
      onClose={onClose}
      active={active}
      footer={
        <>
          {canManage && (
            <>
              <button className="btn btn-danger" onClick={onDelete} style={{ marginRight: "auto" }}>
                <i className="bi bi-trash me-1"></i> Delete
              </button>
              {bay.status === "CLEANING" && (
                <button className="btn btn-secondary" disabled={busy} onClick={() => onStatus("AVAILABLE")}>
                  <i className="bi bi-check-circle me-1"></i> Mark Available
                </button>
              )}
              {bay.status === "AVAILABLE" && (
                <button className="btn btn-secondary" disabled={busy} onClick={() => onStatus("CLEANING")}>
                  <i className="bi bi-droplet me-1"></i> Mark Cleaning
                </button>
              )}
              <button className="btn btn-secondary" onClick={onEdit}>
                <i className="bi bi-pencil me-1"></i> Edit
              </button>
            </>
          )}
          <button className="btn btn-secondary" onClick={onClose}>Close</button>
        </>
      }
    >
      <div className="flex gap-2 flex-wrap" style={{ marginBottom: "var(--space-4)" }}>
        <span className={`badge ${st.badge}`}><span className="badge-dot"></span>{st.label}</span>
        <span className="badge badge-neutral">{zoneLabel(bay.zone)}</span>
        <span className="badge badge-info">{formatCurrency(bay.hourly_rate)} / hour</span>
      </div>

      {p ? (
        <>
          <h6 style={{ marginBottom: "var(--space-2)" }}>Patient in this bay</h6>
          <div className="info-grid">
            <Info label="Patient" value={p.patient_name} />
            <Info label="Hospital No." value={p.hospital_number} />
            <Info label="Gender / Age" value={`${p.gender || "—"}${p.age != null ? ` · ${p.age} yrs` : ""}`} />
            <Info label="Phone" value={p.phone} />
            <Info label="ED Visit No." value={p.visit_number} />
            <Info
              label="Triage"
              value={triage ? <span className={`badge ${triage.badge}`}>{triage.label}</span> : null}
            />
            <Info label="Arrival Mode" value={p.arrival_mode} />
            <Info label="Arrived" value={p.arrived_at ? new Date(p.arrived_at).toLocaleString() : null} />
            <Info label="Time in Bay" value={`${Number(p.duration_hours).toFixed(1)} hrs`} />
            <Info label="Running Bay Charge" value={formatCurrency(Number(p.duration_hours) * Number(bay.hourly_rate))} />
            <Info label="Attending Doctor" value={p.attending_doctor} />
            <Info label="Chief Complaint" value={p.chief_complaint} />
          </div>
          <div style={{ marginTop: "var(--space-4)" }}>
            <button className="btn btn-primary" onClick={() => onOpenVisit(p.emergency_visit_id)}>
              <i className="bi bi-folder2-open me-1"></i> Open ED Visit
            </button>
          </div>
        </>
      ) : (
        <div className="text-muted">
          {bay.status === "AVAILABLE" && "This bay is free."}
          {bay.status === "CLEANING" && "This bay is being cleaned and is not available for registration yet."}
          {bay.status === "OCCUPIED" && "Marked occupied, but no active ED patient was found."}
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Tab content
// ---------------------------------------------------------------------------
export default function BayManagement({ canManage, refreshKey = 0 }) {
  const navigate = useNavigate();
  const [bays, setBays] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const [form, setForm] = useState(null);       // null | { bay: null | row }
  const [selectedId, setSelectedId] = useState(null);
  const [deleteOpen, setDeleteOpen] = useState(false);

  // silent=true refreshes in the background without unmounting open modals
  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError("");
    try {
      setBays(await getEmergencyBayOverview());
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load, refreshKey]);

  const selected = bays.find((b) => b.id === selectedId) || null;

  const counts = {
    total: bays.length,
    available: bays.filter((b) => b.status === "AVAILABLE").length,
    occupied: bays.filter((b) => b.status === "OCCUPIED").length,
    cleaning: bays.filter((b) => b.status === "CLEANING").length,
  };

  const changeStatus = async (status) => {
    if (!selected) return;
    setBusy(true);
    try {
      await setEmergencyBayStatus(selected.id, status);
      toast.success(`Bay ${selected.bay_number} marked ${status.toLowerCase()}.`);
      await load(true);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="loading-screen">
        <div className="spinner spinner-lg"></div>
        <span className="loading-screen__label">Loading bays...</span>
      </div>
    );
  }

  return (
    <>
      {error && (
        <div className="card" style={{ marginBottom: "var(--space-4)", borderColor: "var(--danger)", background: "var(--danger-soft)" }}>
          <div className="card-body">
            <div className="text-danger"><i className="bi bi-exclamation-circle me-1"></i> {error}</div>
          </div>
        </div>
      )}

      <div className="stat-grid" style={{ marginBottom: "var(--space-4)" }}>
        <div className="stat-card">
          <div className="stat-card__top">
            <span className="stat-card__label">Total Bays</span>
            <div className="stat-card__icon tone-info"><i className="bi bi-grid"></i></div>
          </div>
          <div className="stat-card__value">{counts.total}</div>
        </div>
        <div className="stat-card">
          <div className="stat-card__top">
            <span className="stat-card__label">Available</span>
            <div className="stat-card__icon tone-success"><i className="bi bi-check-circle"></i></div>
          </div>
          <div className="stat-card__value">{counts.available}</div>
        </div>
        <div className="stat-card">
          <div className="stat-card__top">
            <span className="stat-card__label">Occupied</span>
            <div className="stat-card__icon tone-warning"><i className="bi bi-person-fill"></i></div>
          </div>
          <div className="stat-card__value">{counts.occupied}</div>
        </div>
        <div className="stat-card">
          <div className="stat-card__top">
            <span className="stat-card__label">Cleaning</span>
            <div className="stat-card__icon tone-primary"><i className="bi bi-droplet"></i></div>
          </div>
          <div className="stat-card__value">{counts.cleaning}</div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <div className="flex items-center gap-3 flex-wrap">
            <i className="bi bi-heart-pulse me-1"></i>
            <h5 className="card-title" style={{ marginBottom: 0 }}>Emergency Bays</h5>
          </div>
          {canManage && (
            <button className="btn btn-primary btn-sm" onClick={() => setForm({ bay: null })}>
              <i className="bi bi-plus-circle me-1"></i> Add Bay
            </button>
          )}
        </div>

        <div className="card-body p-0">
          {bays.length === 0 ? (
            <div className="empty-state">
              <div className="empty-state__icon"><i className="bi bi-heart-pulse"></i></div>
              <h3 className="empty-state__title">No emergency bays configured</h3>
              <p className="empty-state__desc">Add bays so patients can be assigned to them on arrival.</p>
              {canManage && (
                <button className="btn btn-primary" onClick={() => setForm({ bay: null })}>
                  <i className="bi bi-plus-circle me-1"></i> Add Bay
                </button>
              )}
            </div>
          ) : (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Bay</th>
                    <th>Zone</th>
                    <th className="cell-numeric">Rate / Hour</th>
                    <th>Status</th>
                    <th>Patient</th>
                    <th className="cell-actions"></th>
                  </tr>
                </thead>
                <tbody>
                  {bays.map((b) => {
                    const st = STATUS_META[b.status] || { label: b.status, badge: "badge-neutral" };
                    return (
                      <tr key={b.id} style={{ cursor: "pointer" }} onClick={() => setSelectedId(b.id)}>
                        <td className="cell-primary">{b.bay_number}</td>
                        <td>{zoneLabel(b.zone)}</td>
                        <td className="cell-numeric">{formatCurrency(b.hourly_rate)}</td>
                        <td>
                          <span className={`badge ${st.badge}`}><span className="badge-dot"></span>{st.label}</span>
                        </td>
                        <td>{b.current_patient ? b.current_patient.patient_name : "—"}</td>
                        <td className="cell-actions">
                          <button
                            className="btn btn-secondary btn-sm"
                            onClick={(e) => { e.stopPropagation(); setSelectedId(b.id); }}
                          >
                            <i className="bi bi-eye me-1"></i> View
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* ---- Modals ---- */}
      {selected && (
        <BayDetailModal
          bay={selected}
          canManage={canManage}
          busy={busy}
          active={!form && !deleteOpen}
          onClose={() => setSelectedId(null)}
          onEdit={() => setForm({ bay: selected })}
          onDelete={() => setDeleteOpen(true)}
          onStatus={changeStatus}
          onOpenVisit={(id) => navigate(`/emergency/${id}`)}
        />
      )}

      {deleteOpen && selected && (
        <DeleteBayModal
          bay={selected}
          onClose={() => setDeleteOpen(false)}
          onDeleted={() => { setDeleteOpen(false); setSelectedId(null); load(true); }}
        />
      )}

      {form && (
        <BayFormModal
          bay={form.bay}
          onClose={() => setForm(null)}
          onSaved={() => { setForm(null); load(true); }}
        />
      )}
    </>
  );
}