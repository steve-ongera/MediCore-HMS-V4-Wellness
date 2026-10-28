import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth, ROLES } from "../../context/AuthContext";
import { toast } from "../../context/ToastContext";
import { formatCurrency, formatDate } from "../../utils/formatters";
import {
  getWardOccupancy,
  createWard,
  updateWard,
  deleteWard,
  getWardBeds,
  createBed,
  bulkCreateBeds,
} from "../../services/api";

const WARD_TYPES = [
  ["GENERAL", "General Ward"], ["MATERNITY", "Maternity"], ["PEDIATRIC", "Pediatric"],
  ["ICU", "ICU"], ["HDU", "High Dependency Unit"], ["SURGICAL", "Surgical"],
  ["ISOLATION", "Isolation"], ["PRIVATE", "Private Wing"],
];
const GENDERS = [["MIXED", "Mixed"], ["MALE", "Male Only"], ["FEMALE", "Female Only"]];
const typeLabel = (v) => WARD_TYPES.find(([k]) => k === v)?.[1] || v;
const genderLabel = (v) => GENDERS.find(([k]) => k === v)?.[1] || v;

const BED_BADGE = {
  AVAILABLE: "badge-success",
  OCCUPIED: "badge-danger",
  MAINTENANCE: "badge-warning",
  RESERVED: "badge-info",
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
// Create / edit ward
// ---------------------------------------------------------------------------
function WardFormModal({ ward, onClose, onSaved }) {
  const editing = !!ward;
  const [form, setForm] = useState({
    name: ward?.name || "",
    ward_type: ward?.ward_type || "GENERAL",
    floor: ward?.floor || "",
    gender_restriction: ward?.gender_restriction || "MIXED",
    default_daily_rate: ward?.default_daily_rate ?? "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    setError("");
    if (!form.name.trim()) return setError("Ward name is required.");
    if (form.default_daily_rate === "" || Number(form.default_daily_rate) < 0)
      return setError("Enter a daily bed rate (0 or more).");
    setSaving(true);
    try {
      const payload = { ...form, name: form.name.trim(), default_daily_rate: Number(form.default_daily_rate) };
      const saved = editing ? await updateWard(ward.id, payload) : await createWard(payload);
      toast.success(editing ? "Ward updated." : "Ward created.");
      onSaved(saved);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={editing ? `Edit ${ward.name}` : "Add Ward"}
      icon="bi-building-add"
      onClose={onClose}
      zIndex={1070}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" form="ward-form" className="btn btn-primary" disabled={saving}>
            {saving ? "Saving..." : editing ? "Save Changes" : "Create Ward"}
          </button>
        </>
      }
    >
      {error && (
        <div className="text-danger" style={{ marginBottom: "var(--space-3)" }}>
          <i className="bi bi-exclamation-circle me-1"></i>{error}
        </div>
      )}
      <form id="ward-form" onSubmit={submit}>
        <Field label="Ward Name" required>
          <input className="input" value={form.name} onChange={set("name")} placeholder="e.g. Male Medical Ward" autoFocus />
        </Field>
        <div className="field-row">
          <Field label="Ward Type" required>
            <select className="select" value={form.ward_type} onChange={set("ward_type")}>
              {WARD_TYPES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
          <Field label="Gender">
            <select className="select" value={form.gender_restriction} onChange={set("gender_restriction")}>
              {GENDERS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
        </div>
        <div className="field-row">
          <Field label="Floor">
            <input className="input" value={form.floor} onChange={set("floor")} placeholder="e.g. Ground, 1st" />
          </Field>
          <Field label="Daily Bed Rate (KES)" required hint="Default charge per bed per day. A bed can override it.">
            <input
              type="number" min="0" step="0.01" className="input"
              value={form.default_daily_rate} onChange={set("default_daily_rate")}
            />
          </Field>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Add one bed / many beds
// ---------------------------------------------------------------------------
function BedFormModal({ ward, onClose, onSaved }) {
  const [mode, setMode] = useState("single");
  const [bedNumber, setBedNumber] = useState("");
  const [prefix, setPrefix] = useState("");
  const [start, setStart] = useState(1);
  const [count, setCount] = useState(5);
  const [rate, setRate] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const previewNames =
    mode === "bulk" && count > 0
      ? Array.from({ length: Math.min(count, 100) }, (_, i) => `${prefix.trim()}${Number(start) + i}`)
      : [];

  const submit = async (e) => {
    e.preventDefault();
    setError("");
    const override = rate === "" ? null : Number(rate);
    if (override !== null && override < 0) return setError("Rate cannot be negative.");
    setSaving(true);
    try {
      if (mode === "single") {
        if (!bedNumber.trim()) { setSaving(false); return setError("Bed number is required."); }
        await createBed({ ward: ward.id, bed_number: bedNumber.trim(), daily_rate_override: override });
        toast.success(`Bed ${bedNumber.trim()} added.`);
      } else {
        if (!(count >= 1 && count <= 100)) { setSaving(false); return setError("Count must be between 1 and 100."); }
        const created = await bulkCreateBeds({
          ward: ward.id, prefix: prefix.trim(), start: Number(start), count: Number(count), daily_rate_override: override,
        });
        toast.success(`${created.length} beds added.`);
      }
      onSaved();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={`Add Beds to ${ward.name}`}
      icon="bi-plus-square"
      onClose={onClose}
      zIndex={1070}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" form="bed-form" className="btn btn-primary" disabled={saving}>
            {saving ? "Saving..." : mode === "single" ? "Add Bed" : `Add ${count || 0} Beds`}
          </button>
        </>
      }
    >
      <div className="flex gap-2" style={{ marginBottom: "var(--space-3)" }}>
        <button
          type="button" className={`btn btn-sm ${mode === "single" ? "btn-primary" : "btn-secondary"}`}
          onClick={() => setMode("single")}
        >
          Single bed
        </button>
        <button
          type="button" className={`btn btn-sm ${mode === "bulk" ? "btn-primary" : "btn-secondary"}`}
          onClick={() => setMode("bulk")}
        >
          Multiple beds
        </button>
      </div>

      {error && (
        <div className="text-danger" style={{ marginBottom: "var(--space-3)" }}>
          <i className="bi bi-exclamation-circle me-1"></i>{error}
        </div>
      )}

      <form id="bed-form" onSubmit={submit}>
        {mode === "single" ? (
          <Field label="Bed Number" required>
            <input
              className="input" value={bedNumber} onChange={(e) => setBedNumber(e.target.value)}
              placeholder="e.g. A1 or 12" maxLength={20} autoFocus
            />
          </Field>
        ) : (
          <>
            <div className="field-row">
              <Field label="Prefix" hint="Optional, e.g. A gives A1, A2...">
                <input className="input" value={prefix} onChange={(e) => setPrefix(e.target.value)} maxLength={10} />
              </Field>
              <Field label="Start at" required>
                <input type="number" min="0" className="input" value={start} onChange={(e) => setStart(e.target.value)} />
              </Field>
              <Field label="How many" required>
                <input type="number" min="1" max="100" className="input" value={count} onChange={(e) => setCount(e.target.value)} />
              </Field>
            </div>
            {previewNames.length > 0 && (
              <div className="text-sm text-muted" style={{ marginBottom: "var(--space-3)" }}>
                Will create: {previewNames.slice(0, 6).join(", ")}
                {previewNames.length > 6 ? ` ... ${previewNames[previewNames.length - 1]}` : ""}
              </div>
            )}
          </>
        )}
        <Field
          label="Daily Rate (KES)"
          hint={`Leave blank to use the ward rate (${formatCurrency(ward.default_daily_rate)}).`}
        >
          <input
            type="number" min="0" step="0.01" className="input"
            value={rate} onChange={(e) => setRate(e.target.value)} placeholder="Ward default"
          />
        </Field>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Patient in a bed
// ---------------------------------------------------------------------------
function PatientModal({ bed, wardName, onClose, onOpenRecord }) {
  const p = bed.patient;
  return (
    <Modal
      title={p.patient_name}
      icon="bi-person-lines-fill"
      onClose={onClose}
      zIndex={1080}
      footer={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Close</button>
          <button className="btn btn-primary" onClick={() => onOpenRecord(p.admission_id)}>
            <i className="bi bi-folder2-open me-1"></i> Open Admission Record
          </button>
        </>
      }
    >
      <div className="info-grid">
        <Info label="Ward" value={wardName} />
        <Info label="Bed Number" value={bed.bed_number} />
        <Info label="Bed Rate / Day" value={formatCurrency(bed.daily_rate)} />
        <Info label="Hospital No." value={p.hospital_number} />
        <Info label="Gender / Age" value={`${p.gender || "—"}${p.age != null ? ` · ${p.age} yrs` : ""}`} />
        <Info label="Phone" value={p.phone} />
        <Info label="Admission No." value={p.admission_number} />
        <Info label="Admission Type" value={p.admission_type} />
        <Info label="Admitted On" value={p.admission_date ? formatDate(p.admission_date) : null} />
        <Info label="Length of Stay" value={`${p.length_of_stay_days} day(s)`} />
        <Info label="Attending Doctor" value={p.attending_doctor} />
        <Info label="Diagnosis" value={p.diagnosis} />
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Delete ward confirmation
// ---------------------------------------------------------------------------
function DeleteWardModal({ ward, onClose, onDeleted }) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  const blocked = ward.occupied > 0;

  const confirm = async () => {
    setError("");
    setDeleting(true);
    try {
      await deleteWard(ward.id);
      toast.success(`${ward.name} deleted.`);
      onDeleted();
    } catch (err) {
      setError(err.message);
      setDeleting(false);
    }
  };

  return (
    <Modal
      title="Delete Ward"
      icon="bi-trash"
      onClose={onClose}
      zIndex={1090}
      width={460}
      footer={
        <>
          <button className="btn btn-secondary" onClick={onClose} disabled={deleting}>Cancel</button>
          {!blocked && (
            <button className="btn btn-danger" onClick={confirm} disabled={deleting}>
              {deleting ? "Deleting..." : "Yes, Delete Ward"}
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
          <strong>{ward.name}</strong> has {ward.occupied} occupied bed{ward.occupied !== 1 ? "s" : ""}.
          Discharge or transfer those patients before deleting the ward.
        </div>
      ) : (
        <>
          <p>
            Delete <strong>{ward.name}</strong>
            {ward.capacity > 0 && <> and its <strong>{ward.capacity}</strong> bed{ward.capacity !== 1 ? "s" : ""}</>}?
          </p>
          <p className="text-sm text-muted">
            The ward will no longer appear on the board or in the admit form. Past admission records are kept.
          </p>
        </>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Ward detail: all beds + who is in them
// ---------------------------------------------------------------------------
function WardDetailModal({
  data, loading, error, canManage, active,
  onClose, onAddBeds, onEditWard, onDeleteWard, onSelectBed,
}) {
  const w = data?.ward;
  return (
    <Modal
      title={w ? w.name : "Ward"}
      icon="bi-hospital"
      width={900}
      onClose={onClose}
      active={active}
      footer={
        <>
          {canManage && w && (
            <>
              <button className="btn btn-danger" onClick={onDeleteWard} style={{ marginRight: "auto" }}>
                <i className="bi bi-trash me-1"></i> Delete Ward
              </button>
              <button className="btn btn-secondary" onClick={onEditWard}>
                <i className="bi bi-pencil me-1"></i> Edit Ward
              </button>
              <button className="btn btn-primary" onClick={onAddBeds}>
                <i className="bi bi-plus-circle me-1"></i> Add Beds
              </button>
            </>
          )}
          <button className="btn btn-secondary" onClick={onClose}>Close</button>
        </>
      }
    >
      {loading && !data && (
        <div className="loading-screen" style={{ padding: "var(--space-4)" }}>
          <div className="spinner"></div>
          <span className="loading-screen__label">Loading beds...</span>
        </div>
      )}
      {error && <div className="text-danger">{error}</div>}

      {w && (
        <>
          <div className="flex gap-2 flex-wrap" style={{ marginBottom: "var(--space-4)" }}>
            <span className="badge badge-neutral">{typeLabel(w.ward_type)}</span>
            <span className="badge badge-neutral">{genderLabel(w.gender_restriction)}</span>
            {w.floor && <span className="badge badge-neutral">Floor: {w.floor}</span>}
            <span className="badge badge-info">Rate: {formatCurrency(w.default_daily_rate)} / day</span>
            <span className="badge badge-danger">{w.occupied} occupied</span>
            <span className="badge badge-success">{w.available} available</span>
            <span className="badge badge-neutral">{w.capacity} beds</span>
          </div>

          {data.beds.length === 0 ? (
            <div className="empty-state">
              <div className="empty-state__icon"><i className="bi bi-grid-3x3-gap"></i></div>
              <h3 className="empty-state__title">No beds in this ward yet</h3>
              {canManage && <p className="empty-state__desc">Use "Add Beds" to create them.</p>}
            </div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(190px, 1fr))", gap: 12 }}>
              {data.beds.map((b) => {
                const occupied = !!b.patient;
                return (
                  <button
                    key={b.id}
                    type="button"
                    className="card"
                    onClick={() => occupied && onSelectBed(b)}
                    style={{ textAlign: "left", padding: 12, margin: 0, cursor: occupied ? "pointer" : "default" }}
                  >
                    <div className="flex items-center" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                      <strong><i className="bi bi-hospital me-1"></i>{b.bed_number}</strong>
                      <span className={`badge ${BED_BADGE[b.status] || "badge-neutral"}`}>{b.status}</span>
                    </div>
                    <div className="text-sm text-muted">
                      {formatCurrency(b.daily_rate)} / day{b.daily_rate_override !== null && " (custom)"}
                    </div>
                    {occupied ? (
                      <div style={{ marginTop: 8 }}>
                        <div className="font-semibold">{b.patient.patient_name}</div>
                        <div className="text-sm text-muted">{b.patient.hospital_number}</div>
                        <div className="text-sm" style={{ marginTop: 4 }}>
                          View details <i className="bi bi-arrow-right"></i>
                        </div>
                      </div>
                    ) : (
                      <div className="text-sm text-muted" style={{ marginTop: 8 }}>
                        {b.status === "AVAILABLE" ? "Free" : b.status.toLowerCase()}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------
export default function WardBoard() {
  const navigate = useNavigate();
  const { hasRole } = useAuth();
  // Doctor, nurse, receptionist, admin, super admin (Super Admin always passes hasRole)
  const canManage = hasRole(ROLES.DOCTOR, ROLES.NURSE, ROLES.RECEPTIONIST, ROLES.SUPER_ADMIN, ROLES.GROUP_ADMIN);

  const [wards, setWards] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [lastUpdated, setLastUpdated] = useState(null);

  const [wardForm, setWardForm] = useState(null); // null | { ward: null | row }
  const [openWardId, setOpenWardId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [bedFormOpen, setBedFormOpen] = useState(false);
  const [selectedBed, setSelectedBed] = useState(null);
  const [deleteOpen, setDeleteOpen] = useState(false);

  // silent=true refreshes in the background without unmounting open modals
  const loadOccupancy = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError("");
    try {
      setWards(await getWardOccupancy());
      setLastUpdated(new Date());
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDetail = useCallback(async (id) => {
    setDetailLoading(true);
    setDetailError("");
    try {
      setDetail(await getWardBeds(id));
    } catch (err) {
      setDetailError(err.message);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => { loadOccupancy(); }, [loadOccupancy]);

  const openWard = (w) => {
    setOpenWardId(w.id);
    setDetail(null);
    loadDetail(w.id);
  };

  const closeWard = () => {
    setOpenWardId(null);
    setDetail(null);
    setSelectedBed(null);
    setBedFormOpen(false);
    setDeleteOpen(false);
  };

  const totalCapacity = wards.reduce((s, w) => s + w.capacity, 0);
  const totalOccupied = wards.reduce((s, w) => s + w.occupied, 0);
  const totalAvailable = totalCapacity - totalOccupied;
  const occupancyRate = totalCapacity > 0 ? Math.round((totalOccupied / totalCapacity) * 100) : 0;

  const wardRow = wards.find((w) => w.id === openWardId);
  const wardForModals = detail?.ward || wardRow;

  if (loading) {
    return (
      <div className="loading-screen">
        <div className="spinner spinner-lg"></div>
        <span className="loading-screen__label">Loading ward occupancy data...</span>
      </div>
    );
  }

  if (error && wards.length === 0) {
    return (
      <div className="card" style={{ padding: "var(--space-6)", textAlign: "center" }}>
        <div className="text-danger font-semibold">Error loading ward data</div>
        <p className="text-sm text-muted" style={{ marginTop: "var(--space-2)" }}>{error}</p>
        <button className="btn btn-primary mt-4" onClick={() => loadOccupancy()}>
          <i className="bi bi-arrow-clockwise me-1"></i> Retry
        </button>
      </div>
    );
  }

  return (
    <>
      <div className="page-header">
        <div>
          <div className="page-eyebrow">Facility Management</div>
          <h1 className="page-title">Ward Board</h1>
          <p className="page-subtitle">Wards, beds, rates and who is in which bed</p>
        </div>
        <div className="page-header__actions">
          <button className="btn btn-secondary" onClick={() => loadOccupancy()}>
            <i className="bi bi-arrow-clockwise me-1"></i> Refresh
          </button>
          {canManage && (
            <button className="btn btn-primary" onClick={() => setWardForm({ ward: null })}>
              <i className="bi bi-plus-circle me-1"></i> Add Ward
            </button>
          )}
        </div>
      </div>

      <div className="stat-grid">
        <div className="stat-card">
          <div className="stat-card__top">
            <span className="stat-card__label">Total Beds</span>
            <div className="stat-card__icon tone-info"><i className="bi bi-hospital"></i></div>
          </div>
          <div className="stat-card__value">{totalCapacity}</div>
        </div>
        <div className="stat-card">
          <div className="stat-card__top">
            <span className="stat-card__label">Occupied</span>
            <div className="stat-card__icon tone-success"><i className="bi bi-bed"></i></div>
          </div>
          <div className="stat-card__value">{totalOccupied}</div>
          <div className="stat-card__footnote">{occupancyRate}% occupancy</div>
        </div>
        <div className="stat-card">
          <div className="stat-card__top">
            <span className="stat-card__label">Available</span>
            <div className="stat-card__icon tone-warning"><i className="bi bi-check-circle"></i></div>
          </div>
          <div className="stat-card__value">{totalAvailable}</div>
          <div className="stat-card__footnote">{totalAvailable} beds free</div>
        </div>
        <div className="stat-card">
          <div className="stat-card__top">
            <span className="stat-card__label">Wards</span>
            <div className="stat-card__icon tone-primary"><i className="bi bi-grid"></i></div>
          </div>
          <div className="stat-card__value">{wards.length}</div>
          <div className="stat-card__footnote">Active wards</div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <span className="text-tertiary text-sm">
            {wards.length} ward{wards.length !== 1 ? "s" : ""} configured
          </span>
          {lastUpdated && (
            <span className="badge badge-neutral">
              <span className="badge-dot"></span>Last updated: {lastUpdated.toLocaleTimeString()}
            </span>
          )}
        </div>

        <div className="card-body p-0">
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Ward</th>
                  <th>Type</th>
                  <th>Floor</th>
                  <th className="cell-numeric">Rate / Day</th>
                  <th className="cell-numeric">Capacity</th>
                  <th className="cell-numeric">Occupied</th>
                  <th className="cell-numeric">Available</th>
                  <th>Status</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {wards.map((w) => {
                  const pct = w.capacity > 0 ? Math.round((w.occupied / w.capacity) * 100) : 0;
                  let badge = "badge-success", label = "Available";
                  if (pct >= 90) { badge = "badge-danger"; label = "Critical"; }
                  else if (pct >= 70) { badge = "badge-warning"; label = "High"; }
                  else if (pct >= 30) { badge = "badge-info"; label = "Moderate"; }
                  return (
                    <tr key={w.id} style={{ cursor: "pointer" }} onClick={() => openWard(w)}>
                      <td className="cell-primary">{w.name}</td>
                      <td>{typeLabel(w.ward_type)}</td>
                      <td>{w.floor || "—"}</td>
                      <td className="cell-numeric">{formatCurrency(w.default_daily_rate)}</td>
                      <td className="cell-numeric">{w.capacity}</td>
                      <td className="cell-numeric">{w.occupied}</td>
                      <td className="cell-numeric">{w.available}</td>
                      <td>
                        <span className={`badge ${badge}`}>
                          <span className="badge-dot"></span>{label} ({pct}%)
                        </span>
                      </td>
                      <td>
                        <button
                          className="btn btn-secondary btn-sm"
                          onClick={(e) => { e.stopPropagation(); openWard(w); }}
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

          {wards.length === 0 && (
            <div className="empty-state">
              <div className="empty-state__icon"><i className="bi bi-building"></i></div>
              <h3 className="empty-state__title">No wards configured</h3>
              <p className="empty-state__desc">Start by adding wards to track bed occupancy across your facility.</p>
              {canManage && (
                <button className="btn btn-primary" onClick={() => setWardForm({ ward: null })}>
                  <i className="bi bi-plus-circle me-1"></i> Add Ward
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ---- Modals ---- */}
      {openWardId && (
        <WardDetailModal
          data={detail}
          loading={detailLoading}
          error={detailError}
          canManage={canManage}
          active={!selectedBed && !bedFormOpen && !wardForm && !deleteOpen}
          onClose={closeWard}
          onAddBeds={() => setBedFormOpen(true)}
          onEditWard={() => setWardForm({ ward: wardRow })}
          onDeleteWard={() => setDeleteOpen(true)}
          onSelectBed={setSelectedBed}
        />
      )}

      {selectedBed && (
        <PatientModal
          bed={selectedBed}
          wardName={detail?.ward?.name}
          onClose={() => setSelectedBed(null)}
          onOpenRecord={(admissionId) => navigate(`/inpatient/admissions/${admissionId}`)}
        />
      )}

      {bedFormOpen && wardForModals && (
        <BedFormModal
          ward={wardForModals}
          onClose={() => setBedFormOpen(false)}
          onSaved={() => { setBedFormOpen(false); loadDetail(openWardId); loadOccupancy(true); }}
        />
      )}

      {deleteOpen && wardForModals && (
        <DeleteWardModal
          ward={wardForModals}
          onClose={() => setDeleteOpen(false)}
          onDeleted={() => { closeWard(); loadOccupancy(true); }}
        />
      )}

      {wardForm && (
        <WardFormModal
          ward={wardForm.ward}
          onClose={() => setWardForm(null)}
          onSaved={(saved) => {
            const wasEdit = !!wardForm.ward;
            setWardForm(null);
            loadOccupancy(true);
            if (wasEdit && openWardId) loadDetail(openWardId);
            else if (!wasEdit && saved?.id) { setOpenWardId(saved.id); setDetail(null); loadDetail(saved.id); }
          }}
        />
      )}
    </>
  );
}