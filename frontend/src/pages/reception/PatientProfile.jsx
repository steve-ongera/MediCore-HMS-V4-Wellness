import { useEffect, useState } from "react";
import { useParams, Link } from "react-router-dom";
import { toast } from "../../context/ToastContext";
import {
  getPatientSummary,
  getPatientConsultationHistory,
  getPatientBilling,
  createAllergy,
  deleteAllergy,
  createMedicalHistoryNote,
  deleteMedicalHistoryNote,
} from "../../services/api";
import DataTable from "../../components/DataTable";
import StatusBadge from "../../components/StatusBadge";
import ConfirmDialog from "../../components/ConfirmDialog";
import LoadingSpinner from "../../components/LoadingSpinner";
import { formatCurrency, formatDate, formatDateTime } from "../../utils/formatters";

const SEVERITY_VARIANT = { MILD: "neutral", MODERATE: "warning", SEVERE: "danger" };

const EMPTY_ALLERGY = { substance: "", reaction: "", severity: "MILD" };
const EMPTY_HISTORY = { condition: "", notes: "", diagnosed_date: "" };

// ---------------------------------------------------------------------------
// Consultation history styles
// ---------------------------------------------------------------------------
const HISTORY_CSS = `
.ch-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: var(--space-3, 12px); }
.ch-toggle { display: inline-flex; gap: 4px; }
.ch-account { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-3, 12px); margin-bottom: var(--space-4, 16px); }
.ch-account__item { border: 1px solid var(--border, #e5e7eb); border-radius: var(--radius-md, 8px); padding: 10px 14px; }
.ch-account__label { font-size: 0.75rem; color: var(--text-muted, #6b7280); }
.ch-account__value { font-size: 1.05rem; font-weight: 700; }

.ch-item { border: 1px solid var(--border, #e5e7eb); border-radius: var(--radius-md, 8px); margin-bottom: var(--space-3, 12px); overflow: hidden; }
.ch-item__head { display: flex; align-items: center; gap: 12px; width: 100%; padding: 12px 14px; background: none; border: none; text-align: left; cursor: pointer; color: inherit; }
.ch-item__head:hover { background: var(--surface-hover, rgba(0,0,0,0.03)); }
.ch-item__chev { flex-shrink: 0; transition: transform 0.15s ease; }
.ch-item.is-open .ch-item__chev { transform: rotate(90deg); }
.ch-item__main { flex: 1; min-width: 0; }
.ch-item__title { font-weight: 600; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.ch-item__sub { font-size: 0.78rem; color: var(--text-muted, #6b7280); margin-top: 2px; word-break: break-word; }
.ch-item__money { display: flex; gap: 14px; flex-shrink: 0; text-align: right; font-size: 0.78rem; }
.ch-item__money strong { display: block; font-size: 0.9rem; }
.ch-item__body { padding: 4px 16px 16px; border-top: 1px solid var(--border, #e5e7eb); }

.ch-section { margin-top: var(--space-4, 16px); }
.ch-section__title { font-size: 0.72rem; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; color: var(--text-muted, #6b7280); margin-bottom: 6px; }
.ch-note { margin-bottom: 8px; font-size: 0.875rem; white-space: pre-wrap; word-break: break-word; }
.ch-note__label { font-size: 0.75rem; color: var(--text-muted, #6b7280); display: block; }
.ch-vitals { display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 0.82rem; }
.ch-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.ch-table-wrap { overflow-x: auto; }
.ch-table-wrap .data-table { font-size: 0.8rem; }
.ch-num { text-align: right; white-space: nowrap; }
.ch-total td { font-weight: 700; border-top: 2px solid var(--border, #e5e7eb); }

@media (max-width: 720px) {
  .ch-account { grid-template-columns: 1fr; }
  .ch-item__money { display: none; }
}
`;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const humanize = (value) => (value ? String(value).replace(/_/g, " ") : "—");

// A prescription counts as "already billed" once pharmacy has dispensed it
// (or the API tells us it has an invoice).
const isRxBilled = (rx) => !!(rx.is_dispensed || rx.is_billed || rx.invoice);

// Same matching logic as the Consultation Detail page: a medicine is "pending"
// only if no invoice on that visit already covers it.
const MEDICINE_TYPE = /medic|pharm|prescri|drug/i;
const sameId = (a, b) => a != null && b != null && String(a) === String(b);

const getUnbilledRx = (prescriptions = [], invoices = [], visitId) => {
  const visitInvoices = invoices.filter((b) => String(b.visit) === String(visitId));
  const medInvoices = visitInvoices.filter((b) =>
    MEDICINE_TYPE.test(`${b.source_type || ""} ${b.source_type_display || ""}`)
  );
  const candidates = prescriptions.filter((rx) => !rx.is_unavailable);

  const referencedByInvoice = (rx) =>
    visitInvoices.some(
      (b) =>
        sameId(b.prescription, rx.id) ||
        sameId(b.prescription_id, rx.id) ||
        sameId(b.source_id, rx.id) ||
        sameId(b.source_object_id, rx.id) ||
        sameId(b.object_id, rx.id) ||
        (medInvoices.includes(b) &&
          b.description &&
          rx.medicine_name &&
          b.description.toLowerCase().includes(rx.medicine_name.toLowerCase()))
    );

  const billed = candidates.filter((rx) => isRxBilled(rx) || referencedByInvoice(rx));
  const rest = candidates.filter((rx) => !billed.includes(rx));

  let uncovered =
    medInvoices.reduce((s, b) => s + Number(b.amount || 0), 0) -
    billed.reduce((s, rx) => s + Number(rx.total_amount || 0), 0);

  return rest.filter((rx) => {
    const t = Number(rx.total_amount || 0);
    if (t > 0 && uncovered >= t - 0.01) {
      uncovered -= t;
      return false;
    }
    return true;
  });
};

// Billed / paid / outstanding for one consultation (its visit's invoices + pending medicines)
const consultationMoney = (consultation, invoices) => {
  const visitInvoices = invoices.filter((b) => String(b.visit) === String(consultation.visit));
  const pendingRx = getUnbilledRx(consultation.prescriptions || [], invoices, consultation.visit);
  const pendingTotal = pendingRx.reduce((s, rx) => s + Number(rx.total_amount || 0), 0);
  const billed = visitInvoices.reduce((s, b) => s + Number(b.amount || 0), 0) + pendingTotal;
  const paid = visitInvoices.reduce((s, b) => s + Number(b.amount_paid || 0), 0);
  return { visitInvoices, pendingRx, pendingTotal, billed, paid, outstanding: billed - paid };
};

const NOTE_FIELDS = [
  ["chief_complaint", "Chief complaint"],
  ["history_of_present_illness", "History of present illness"],
  ["physical_examination", "Physical examination"],
  ["treatment_plan", "Treatment plan"],
  ["clinical_notes", "Clinical notes"],
];

const VITAL_FIELDS = [
  ["weight_kg", "Weight", "kg"],
  ["height_cm", "Height", "cm"],
  ["bmi", "BMI", ""],
  ["temperature_c", "Temp", "°C"],
  ["pulse_bpm", "Pulse", "bpm"],
  ["respiratory_rate", "Resp. rate", "/min"],
  ["oxygen_saturation", "SpO₂", "%"],
];

const vitalsList = (v) => {
  if (!v) return [];
  const items = [];
  if (v.bp_systolic != null && v.bp_diastolic != null) {
    items.push(`BP ${v.bp_systolic}/${v.bp_diastolic} mmHg`);
  }
  VITAL_FIELDS.forEach(([key, label, unit]) => {
    if (v[key] !== null && v[key] !== undefined && v[key] !== "") {
      items.push(`${label} ${v[key]}${unit ? ` ${unit}` : ""}`);
    }
  });
  return items;
};

// ---------------------------------------------------------------------------
// One consultation in the history list
// ---------------------------------------------------------------------------
function ConsultationHistoryItem({ consultation: c, invoices, billingAvailable, open, onToggle }) {
  const money = consultationMoney(c, invoices);
  const primaryDx = c.diagnoses?.find((d) => d.is_primary) || c.diagnoses?.[0];
  const headline = primaryDx
    ? `${primaryDx.code} · ${primaryDx.description}`
    : c.chief_complaint || "No diagnosis recorded";
  const notes = NOTE_FIELDS.filter(([key]) => c[key] && String(c[key]).trim());
  const vitals = vitalsList(c.vitals);

  return (
    <div className={`ch-item${open ? " is-open" : ""}`}>
      <button type="button" className="ch-item__head" onClick={onToggle} aria-expanded={open}>
        <i className="bi bi-chevron-right ch-item__chev"></i>
        <div className="ch-item__main">
          <div className="ch-item__title">
            <span>{formatDate(c.visit_date || c.started_at)}</span>
            <span className="cell-mono">{c.visit_number}</span>
            <StatusBadge status={c.status} />
            {c.is_follow_up && <span className="badge badge-primary">Follow-up</span>}
          </div>
          <div className="ch-item__sub">
            {[c.department_name, c.doctor_name, c.branch_name].filter(Boolean).join(" · ") || "—"}
            {" — "}
            {headline}
          </div>
        </div>
        {billingAvailable && (
          <div className="ch-item__money">
            <div>
              <span className="text-muted">Billed</span>
              <strong>{formatCurrency(money.billed)}</strong>
            </div>
            <div>
              <span className="text-muted">Paid</span>
              <strong>{formatCurrency(money.paid)}</strong>
            </div>
            <div>
              <span className="text-muted">Balance</span>
              <strong className={money.outstanding > 0 ? "text-danger" : "text-success"}>
                {formatCurrency(money.outstanding)}
              </strong>
            </div>
          </div>
        )}
      </button>

      {open && (
        <div className="ch-item__body">
          {/* Clinical notes + vitals */}
          <div className="ch-section">
            <div className="ch-section__title">Clinical notes</div>
            {vitals.length > 0 && (
              <div className="ch-vitals" style={{ marginBottom: 8 }}>
                {vitals.map((v) => (
                  <span key={v}>{v}</span>
                ))}
              </div>
            )}
            {notes.length ? (
              notes.map(([key, label]) => (
                <div className="ch-note" key={key}>
                  <span className="ch-note__label">{label}</span>
                  {c[key]}
                </div>
              ))
            ) : (
              <div className="text-sm text-tertiary">No clinical notes recorded.</div>
            )}
            {c.follow_up_valid_until && (
              <div className="text-sm text-muted">
                Free follow-up valid until {formatDate(c.follow_up_valid_until)}
              </div>
            )}
          </div>

          {/* Diagnoses */}
          <div className="ch-section">
            <div className="ch-section__title">Diagnoses</div>
            {c.diagnoses?.length ? (
              <div className="ch-chips">
                {c.diagnoses.map((d) => (
                  <span key={d.id} className={`diagnosis-chip ${d.is_primary ? "is-primary" : ""}`}>
                    <span className="diagnosis-chip__code">{d.code}</span>
                    <span>{d.description}</span>
                    {d.is_primary && <span className="badge badge-primary">Primary</span>}
                  </span>
                ))}
              </div>
            ) : (
              <div className="text-sm text-tertiary">None recorded.</div>
            )}
          </div>

          {/* Prescriptions */}
          <div className="ch-section">
            <div className="ch-section__title">Prescriptions</div>
            {c.prescriptions?.length ? (
              <div className="ch-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Medicine</th>
                      <th>Dosage</th>
                      <th>Frequency</th>
                      <th>Duration</th>
                      <th className="ch-num">Qty</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.prescriptions.map((rx) => (
                      <tr key={rx.id}>
                        <td className="cell-primary">{rx.medicine_name}</td>
                        <td>{rx.dosage}</td>
                        <td>{rx.frequency || "—"}</td>
                        <td>{rx.duration || "—"}</td>
                        <td className="ch-num">{rx.quantity}</td>
                        <td>
                          {rx.is_unavailable ? (
                            <span className="badge badge-warning">Not in stock</span>
                          ) : (
                            <StatusBadge status={rx.is_dispensed ? "DISPENSED" : "PENDING"} />
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="text-sm text-tertiary">None prescribed.</div>
            )}
          </div>

          {/* Procedures */}
          <div className="ch-section">
            <div className="ch-section__title">Procedures performed</div>
            {c.procedures?.length ? (
              <div className="ch-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Description</th>
                      <th>Performed by</th>
                      <th>Time</th>
                      <th className="ch-num">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.procedures.map((p) => (
                      <tr key={p.id}>
                        <td className="cell-primary">{p.description}</td>
                        <td>{p.performed_by_name || "—"}</td>
                        <td>{p.performed_at ? formatDateTime(p.performed_at) : "—"}</td>
                        <td className="ch-num">{formatCurrency(p.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="text-sm text-tertiary">None recorded.</div>
            )}
          </div>

          {/* Lab orders */}
          <div className="ch-section">
            <div className="ch-section__title">Lab orders</div>
            {c.lab_orders?.length ? (
              <div className="ch-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Test</th>
                      <th>Status</th>
                      <th>Result</th>
                      <th className="ch-num">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.lab_orders.map((o) => (
                      <tr key={o.id}>
                        <td className="cell-primary">{o.test_name}</td>
                        <td>
                          <StatusBadge status={o.status} />
                        </td>
                        <td style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                          {o.result?.result_text || (o.result ? "Result attached" : "—")}
                          {o.result?.result_file && (
                            <>
                              {" "}
                              <a href={o.result.result_file} target="_blank" rel="noreferrer">
                                <i className="bi bi-paperclip"></i> File
                              </a>
                            </>
                          )}
                        </td>
                        <td className="ch-num">{formatCurrency(o.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="text-sm text-tertiary">None ordered.</div>
            )}
          </div>

          {/* Radiology orders */}
          <div className="ch-section">
            <div className="ch-section__title">Radiology orders</div>
            {c.radiology_orders?.length ? (
              <div className="ch-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Test</th>
                      <th>Status</th>
                      <th>Report</th>
                      <th className="ch-num">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.radiology_orders.map((o) => (
                      <tr key={o.id}>
                        <td className="cell-primary">{o.test_name}</td>
                        <td>
                          <StatusBadge status={o.status} />
                        </td>
                        <td style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                          {o.result?.radiologist_notes || (o.result ? "Report attached" : "—")}
                          {o.result?.report_file && (
                            <>
                              {" "}
                              <a href={o.result.report_file} target="_blank" rel="noreferrer">
                                <i className="bi bi-paperclip"></i> Report
                              </a>
                            </>
                          )}
                          {o.result?.image_file && (
                            <>
                              {" "}
                              <a href={o.result.image_file} target="_blank" rel="noreferrer">
                                <i className="bi bi-image"></i> Image
                              </a>
                            </>
                          )}
                        </td>
                        <td className="ch-num">{formatCurrency(o.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="text-sm text-tertiary">None ordered.</div>
            )}
          </div>

          {/* Billing for this visit */}
          <div className="ch-section">
            <div className="ch-section__title">Billing &amp; payments for this visit</div>
            {!billingAvailable ? (
              <div className="text-sm text-tertiary">Billing details are not available.</div>
            ) : money.visitInvoices.length === 0 && money.pendingRx.length === 0 ? (
              <div className="text-sm text-tertiary">No charges recorded for this visit.</div>
            ) : (
              <div className="ch-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Invoice</th>
                      <th>Type</th>
                      <th>Description</th>
                      <th className="ch-num">Amount</th>
                      <th className="ch-num">Paid</th>
                      <th className="ch-num">Balance</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {money.visitInvoices.map((b) => (
                      <tr key={b.id}>
                        <td className="cell-mono">{b.invoice_number}</td>
                        <td>{b.source_type_display || humanize(b.source_type)}</td>
                        <td>{b.description || "—"}</td>
                        <td className="ch-num">{formatCurrency(b.amount)}</td>
                        <td className="ch-num">{formatCurrency(b.amount_paid || 0)}</td>
                        <td className="ch-num">{formatCurrency(b.balance || 0)}</td>
                        <td>
                          <StatusBadge status={b.status} />
                        </td>
                      </tr>
                    ))}
                    {money.pendingRx.map((rx) => (
                      <tr key={`rx-${rx.id}`}>
                        <td>—</td>
                        <td>Medicine</td>
                        <td>
                          {rx.medicine_name} - {rx.dosage} (Qty {rx.quantity})
                        </td>
                        <td className="ch-num">{formatCurrency(rx.total_amount)}</td>
                        <td className="ch-num">{formatCurrency(0)}</td>
                        <td className="ch-num">{formatCurrency(rx.total_amount)}</td>
                        <td>
                          <span className="badge badge-warning">Not yet billed</span>
                        </td>
                      </tr>
                    ))}
                    <tr className="ch-total">
                      <td colSpan={3} className="ch-num">
                        Total
                      </td>
                      <td className="ch-num">{formatCurrency(money.billed)}</td>
                      <td className="ch-num">{formatCurrency(money.paid)}</td>
                      <td className="ch-num">{formatCurrency(money.outstanding)}</td>
                      <td></td>
                    </tr>
                  </tbody>
                </table>
                {money.pendingTotal > 0 && (
                  <div className="text-xs text-muted" style={{ marginTop: 4 }}>
                    Medicines marked "Not yet billed" are estimates (unit price × quantity); pharmacy bills them when
                    dispensed.
                  </div>
                )}
              </div>
            )}
          </div>

          <div style={{ marginTop: "var(--space-4, 16px)", textAlign: "right" }}>
            <Link to={`/doctor/consultations/${c.id}`} className="btn btn-secondary btn-sm">
              <i className="bi bi-box-arrow-up-right me-1"></i> Open consultation
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}

export default function PatientProfile() {
  const { id } = useParams();
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState("overview");

  const [showAllergyForm, setShowAllergyForm] = useState(false);
  const [allergyForm, setAllergyForm] = useState(EMPTY_ALLERGY);
  const [savingAllergy, setSavingAllergy] = useState(false);

  const [showHistoryForm, setShowHistoryForm] = useState(false);
  const [historyForm, setHistoryForm] = useState(EMPTY_HISTORY);
  const [savingHistory, setSavingHistory] = useState(false);

  const [pendingDelete, setPendingDelete] = useState(null);

  // Consultation history + billing (each loads on its own so one failing never blocks the other)
  const [consultations, setConsultations] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState("");
  const [invoices, setInvoices] = useState([]);
  const [billingAvailable, setBillingAvailable] = useState(false);
  const [historyView, setHistoryView] = useState("summary"); // "summary" | "full"
  const [openIds, setOpenIds] = useState([]); // consultations opened individually in summary view

  useEffect(() => {
    load();
    loadConsultationHistory();
    loadBilling();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const load = async () => {
    setLoading(true);
    try {
      const data = await getPatientSummary(id);
      setSummary(data);
    } catch (err) {
      toast.error(err.message || "Failed to load patient profile");
    } finally {
      setLoading(false);
    }
  };

  const loadConsultationHistory = async () => {
    setHistoryLoading(true);
    setHistoryError("");
    try {
      const data = await getPatientConsultationHistory(id);
      setConsultations(data.consultations || []);
    } catch (err) {
      setConsultations([]);
      setHistoryError(err.message || "Failed to load consultation history");
    } finally {
      setHistoryLoading(false);
    }
  };

  const loadBilling = async () => {
    try {
      const data = await getPatientBilling(id);
      setInvoices(data.invoices || []);
      setBillingAvailable(true);
    } catch (err) {
      // Billing is optional here: show consultations without money columns
      setInvoices([]);
      setBillingAvailable(false);
    }
  };

  const toggleOpen = (cid) =>
    setOpenIds((prev) => (prev.includes(cid) ? prev.filter((x) => x !== cid) : [...prev, cid]));

  const handleAddAllergy = async (e) => {
    e.preventDefault();
    setSavingAllergy(true);
    try {
      await createAllergy({ ...allergyForm, patient: id });
      toast.success("Allergy added");
      setShowAllergyForm(false);
      setAllergyForm(EMPTY_ALLERGY);
      load();
    } catch (err) {
      toast.error(err.message || "Failed to add allergy");
    } finally {
      setSavingAllergy(false);
    }
  };

  const handleAddHistory = async (e) => {
    e.preventDefault();
    setSavingHistory(true);
    try {
      await createMedicalHistoryNote({ ...historyForm, patient: id });
      toast.success("Medical history note added");
      setShowHistoryForm(false);
      setHistoryForm(EMPTY_HISTORY);
      load();
    } catch (err) {
      toast.error(err.message || "Failed to add note");
    } finally {
      setSavingHistory(false);
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    try {
      if (pendingDelete.type === "allergy") {
        await deleteAllergy(pendingDelete.id);
        toast.success("Allergy removed");
      } else {
        await deleteMedicalHistoryNote(pendingDelete.id);
        toast.success("Note removed");
      }
      load();
    } catch (err) {
      toast.error(err.message || "Failed to remove");
    } finally {
      setPendingDelete(null);
    }
  };

  if (loading) return <LoadingSpinner />;
  if (!summary) return null;

  const { patient, previous_visits, allergies, medical_history, current_medications } = summary;

  // Account-wide totals (every non-cancelled invoice for this patient at the user's branch)
  const accountBilled = invoices.reduce((s, b) => s + Number(b.amount || 0), 0);
  const accountPaid = invoices.reduce((s, b) => s + Number(b.amount_paid || 0), 0);
  const accountOutstanding = accountBilled - accountPaid;

  const visitColumns = [
    { key: "visit_number", label: "Visit #", render: (row) => <span className="cell-mono">{row.visit_number}</span> },
    { key: "department_name", label: "Department", render: (row) => row.department_name },
    { key: "doctor_name", label: "Doctor", render: (row) => row.doctor_name || "—" },
    { key: "status", label: "Status", render: (row) => <StatusBadge status={row.status} variant="neutral" /> },
    { key: "visit_date", label: "Date", render: (row) => formatDateTime(row.visit_date) },
  ];

  const medicationColumns = [
    { key: "medicine_name", label: "Medicine", render: (row) => row.medicine_name },
    { key: "dosage", label: "Dosage", render: (row) => row.dosage },
    { key: "frequency", label: "Frequency", render: (row) => row.frequency },
    { key: "duration", label: "Duration", render: (row) => row.duration },
    {
      key: "is_dispensed",
      label: "Status",
      render: (row) => (
        <StatusBadge status={row.is_dispensed ? "Dispensed" : "Pending"} variant={row.is_dispensed ? "success" : "warning"} />
      ),
    },
  ];

  const tabs = [
    { id: "overview", label: "Overview", icon: "bi-person" },
    { id: "allergies", label: "Allergies", icon: "bi-exclamation-triangle" },
    { id: "history", label: "Medical History", icon: "bi-file-text" },
    { id: "medications", label: "Medications", icon: "bi-capsule" },
    { id: "visits", label: "Visits", icon: "bi-clock-history" },
  ];

  return (
    <>
      <style>{HISTORY_CSS}</style>

      <div className="page-header">
        <div>
          <div className="page-eyebrow">Patient Profile</div>
          <h1 className="page-title">{patient.full_name}</h1>
          <p className="page-subtitle">
            {patient.hospital_number} &middot; {patient.gender || "—"} &middot; {patient.age ?? "—"} yrs
          </p>
        </div>
        <div className="page-header__actions">
          <Link to={`/patients/${id}/visits`} className="btn btn-outline">
            <i className="bi bi-clock-history  me-1"></i>
            Visit History
          </Link>
          <Link to={`/patients/${id}/edit`} className="btn btn-primary">
            <i className="bi bi-pencil  me-1"></i>
            Edit Patient
          </Link>
        </div>
      </div>

      <div className="card" style={{ marginBottom: "var(--space-6)" }}>
        <div className="card-body">
          <div className="patient-header">
            <div className="avatar avatar-lg">
              <i className="bi bi-person fs-2xl"></i>
            </div>
            <div className="patient-header__meta">
              <div className="patient-header__name">{patient.full_name}</div>
              <div className="patient-header__sub">
                <span className="patient-header__id">
                  <i className="bi bi-hash  me-1"></i> {patient.hospital_number}
                </span>
                <span>•</span>
                <span>{patient.gender || "—"}</span>
                <span>•</span>
                <span>{patient.age ?? "—"} yrs</span>
              </div>
            </div>
            <div className="patient-header__actions">
              <span className="text-sm text-muted">
                <i className="bi bi-calendar  me-1"></i> DOB: {patient.dob ? formatDate(patient.dob) : "—"}
              </span>
            </div>
          </div>

          <div className="info-grid">
            <div className="info-item">
              <div className="info-item__label">Phone</div>
              <div className="info-item__value">{patient.phone || "—"}</div>
            </div>
            <div className="info-item">
              <div className="info-item__label">National ID</div>
              <div className="info-item__value">{patient.national_id || "—"}</div>
            </div>
            <div className="info-item">
              <div className="info-item__label">Address</div>
              <div className="info-item__value">{patient.address || "—"}</div>
            </div>
            <div className="info-item">
              <div className="info-item__label">Next of Kin</div>
              <div className="info-item__value">
                {patient.next_of_kin_name || "—"} 
                {patient.next_of_kin_phone && <div className="text-2xs text-tertiary">{patient.next_of_kin_phone}</div>}
              </div>
            </div>
            <div className="info-item">
              <div className="info-item__label">Guardian</div>
              <div className="info-item__value">
                {patient.guardian_name || "—"} 
                {patient.guardian_phone && <div className="text-2xs text-tertiary">{patient.guardian_phone}</div>}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header" style={{ padding: 0 }}>
          <div className="tabs" style={{ padding: "0 var(--space-4)" }}>
            {tabs.map((tab) => (
              <button
                key={tab.id}
                className={`tabs__item ${activeTab === tab.id ? "is-active" : ""}`}
                onClick={() => setActiveTab(tab.id)}
              >
                <i className={`bi ${tab.icon}  me-1`}></i> {tab.label}
              </button>
            ))}
          </div>
        </div>
        <div className="card-body">
          {/* Overview Tab */}
          {activeTab === "overview" && (
            <div className="tab-content">
              <div className="info-grid" style={{ gridTemplateColumns: "repeat(4, 1fr)" }}>
                <div className="stat-card">
                  <div className="stat-card__top">
                    <span className="stat-card__label">Allergies</span>
                    <div className="stat-card__icon tone-warning">
                      <i className="bi bi-exclamation-triangle"></i>
                    </div>
                  </div>
                  <div className="stat-card__value">{allergies.length}</div>
                </div>
                <div className="stat-card">
                  <div className="stat-card__top">
                    <span className="stat-card__label">Medical History</span>
                    <div className="stat-card__icon tone-info">
                      <i className="bi bi-file-text"></i>
                    </div>
                  </div>
                  <div className="stat-card__value">{medical_history.length}</div>
                </div>
                <div className="stat-card">
                  <div className="stat-card__top">
                    <span className="stat-card__label">Active Medications</span>
                    <div className="stat-card__icon tone-success">
                      <i className="bi bi-capsule"></i>
                    </div>
                  </div>
                  <div className="stat-card__value">{current_medications.length}</div>
                </div>
                <div className="stat-card">
                  <div className="stat-card__top">
                    <span className="stat-card__label">Total Visits</span>
                    <div className="stat-card__icon tone-primary">
                      <i className="bi bi-clock-history"></i>
                    </div>
                  </div>
                  <div className="stat-card__value">{previous_visits.length}</div>
                </div>
              </div>

              {/* ---------------- Consultation history ---------------- */}
              <div style={{ marginTop: "var(--space-6, 24px)" }}>
                <div className="ch-toolbar">
                  <h5 className="card-title" style={{ marginBottom: 0 }}>
                    <i className="bi bi-journal-medical me-1"></i> Consultation History
                    {!historyLoading && !historyError && (
                      <span className="badge badge-primary" style={{ marginLeft: 8 }}>
                        {consultations.length}
                      </span>
                    )}
                  </h5>
                  {consultations.length > 0 && (
                    <div className="ch-toggle">
                      <button
                        type="button"
                        className={`btn btn-sm ${historyView === "summary" ? "btn-primary" : "btn-secondary"}`}
                        onClick={() => setHistoryView("summary")}
                      >
                        <i className="bi bi-list-ul me-1"></i> Summary
                      </button>
                      <button
                        type="button"
                        className={`btn btn-sm ${historyView === "full" ? "btn-primary" : "btn-secondary"}`}
                        onClick={() => setHistoryView("full")}
                      >
                        <i className="bi bi-journal-text me-1"></i> Full history
                      </button>
                    </div>
                  )}
                </div>

                {billingAvailable && (
                  <div className="ch-account">
                    <div className="ch-account__item">
                      <div className="ch-account__label">Total billed (all visits)</div>
                      <div className="ch-account__value">{formatCurrency(accountBilled)}</div>
                    </div>
                    <div className="ch-account__item">
                      <div className="ch-account__label">Total paid</div>
                      <div className="ch-account__value">{formatCurrency(accountPaid)}</div>
                    </div>
                    <div className="ch-account__item">
                      <div className="ch-account__label">Outstanding</div>
                      <div className={`ch-account__value ${accountOutstanding > 0 ? "text-danger" : "text-success"}`}>
                        {formatCurrency(accountOutstanding)}
                      </div>
                    </div>
                  </div>
                )}

                {historyLoading ? (
                  <div className="text-sm text-muted">Loading consultation history...</div>
                ) : historyError ? (
                  <div className="empty-state">
                    <div className="empty-state__icon">
                      <i className="bi bi-lock"></i>
                    </div>
                    <h3 className="empty-state__title">Consultation history unavailable</h3>
                    <p className="empty-state__desc">{historyError}</p>
                  </div>
                ) : consultations.length === 0 ? (
                  <div className="empty-state">
                    <div className="empty-state__icon">
                      <i className="bi bi-journal-medical"></i>
                    </div>
                    <h3 className="empty-state__title">No consultations yet</h3>
                    <p className="empty-state__desc">Consultations done for this patient will appear here.</p>
                  </div>
                ) : (
                  consultations.map((c) => (
                    <ConsultationHistoryItem
                      key={c.id}
                      consultation={c}
                      invoices={invoices}
                      billingAvailable={billingAvailable}
                      open={historyView === "full" || openIds.includes(c.id)}
                      onToggle={() => {
                        // Clicking a row while in "Full history" switches back to summary with only that row closed
                        if (historyView === "full") {
                          setHistoryView("summary");
                          setOpenIds(consultations.map((x) => x.id).filter((x) => x !== c.id));
                        } else {
                          toggleOpen(c.id);
                        }
                      }}
                    />
                  ))
                )}
              </div>
            </div>
          )}

          {/* Allergies Tab */}
          {activeTab === "allergies" && (
            <div className="tab-content">
              <div className="flex items-center gap-3 flex-wrap" style={{ marginBottom: "var(--space-3)" }}>
                <h5 className="card-title" style={{ marginBottom: 0 }}>Allergies</h5>
                <button className="btn btn-primary btn-sm" onClick={() => setShowAllergyForm((v) => !v)}>
                  <i className="bi bi-plus-lg  me-1"></i> Add Allergy
                </button>
              </div>

              {showAllergyForm && (
                <form onSubmit={handleAddAllergy} style={{ marginBottom: "var(--space-3)" }}>
                  <div className="field-row">
                    <div className="field" style={{ marginBottom: 0, flex: 1 }}>
                      <input
                        className="input"
                        placeholder="Substance"
                        value={allergyForm.substance}
                        onChange={(e) => setAllergyForm({ ...allergyForm, substance: e.target.value })}
                        required
                      />
                    </div>
                    <div className="field" style={{ marginBottom: 0, flex: 1 }}>
                      <input
                        className="input"
                        placeholder="Reaction"
                        value={allergyForm.reaction}
                        onChange={(e) => setAllergyForm({ ...allergyForm, reaction: e.target.value })}
                      />
                    </div>
                    <div className="field" style={{ marginBottom: 0, flex: 0.7 }}>
                      <select
                        className="select"
                        value={allergyForm.severity}
                        onChange={(e) => setAllergyForm({ ...allergyForm, severity: e.target.value })}
                      >
                        <option value="MILD">Mild</option>
                        <option value="MODERATE">Moderate</option>
                        <option value="SEVERE">Severe</option>
                      </select>
                    </div>
                    <div className="field" style={{ marginBottom: 0 }}>
                      <button className="btn btn-primary" type="submit" disabled={savingAllergy}>
                        {savingAllergy ? "Saving..." : "Save"}
                      </button>
                    </div>
                  </div>
                </form>
              )}

              {allergies.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-state__icon">
                    <i className="bi bi-exclamation-triangle"></i>
                  </div>
                  <h3 className="empty-state__title">No known allergies</h3>
                  <p className="empty-state__desc">This patient has no recorded allergies.</p>
                </div>
              ) : (
                <ul className="detail-list">
                  {allergies.map((a) => (
                    <li key={a.id}>
                      <div>
                        <span className="cell-primary">{a.substance}</span>{" "}
                        <StatusBadge status={a.severity} variant={SEVERITY_VARIANT[a.severity] || "neutral"} />
                        {a.reaction && <div className="text-2xs text-tertiary">{a.reaction}</div>}
                      </div>
                      <button
                        className="btn-icon-only"
                        style={{ color: "var(--danger-strong)" }}
                        onClick={() => setPendingDelete({ type: "allergy", id: a.id })}
                        title="Remove allergy"
                      >
                        <i className="bi bi-trash"></i>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Medical History Tab */}
          {activeTab === "history" && (
            <div className="tab-content">
              <div className="flex items-center gap-3 flex-wrap" style={{ marginBottom: "var(--space-3)" }}>
                <h5 className="card-title" style={{ marginBottom: 0 }}>Medical History</h5>
                <button className="btn btn-primary btn-sm" onClick={() => setShowHistoryForm((v) => !v)}>
                  <i className="bi bi-plus-lg  me-1"></i> Add Note
                </button>
              </div>

              {showHistoryForm && (
                <form onSubmit={handleAddHistory} style={{ marginBottom: "var(--space-3)" }}>
                  <div className="field-row">
                    <div className="field" style={{ marginBottom: 0, flex: 1 }}>
                      <input
                        className="input"
                        placeholder="Condition"
                        value={historyForm.condition}
                        onChange={(e) => setHistoryForm({ ...historyForm, condition: e.target.value })}
                        required
                      />
                    </div>
                    <div className="field" style={{ marginBottom: 0, flex: 0.7 }}>
                      <input
                        type="date"
                        className="input"
                        value={historyForm.diagnosed_date}
                        onChange={(e) => setHistoryForm({ ...historyForm, diagnosed_date: e.target.value })}
                      />
                    </div>
                    <div className="field" style={{ marginBottom: 0, flex: 1 }}>
                      <input
                        className="input"
                        placeholder="Notes"
                        value={historyForm.notes}
                        onChange={(e) => setHistoryForm({ ...historyForm, notes: e.target.value })}
                      />
                    </div>
                    <div className="field" style={{ marginBottom: 0 }}>
                      <button className="btn btn-primary" type="submit" disabled={savingHistory}>
                        {savingHistory ? "Saving..." : "Save"}
                      </button>
                    </div>
                  </div>
                </form>
              )}

              {medical_history.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-state__icon">
                    <i className="bi bi-file-text"></i>
                  </div>
                  <h3 className="empty-state__title">No medical history</h3>
                  <p className="empty-state__desc">No medical history notes have been recorded.</p>
                </div>
              ) : (
                <ul className="detail-list">
                  {medical_history.map((h) => (
                    <li key={h.id}>
                      <div>
                        <span className="cell-primary">{h.condition}</span>
                        {h.diagnosed_date && <span className="text-2xs text-tertiary"> &middot; diagnosed {formatDate(h.diagnosed_date)}</span>}
                        {h.notes && <div className="text-2xs text-tertiary">{h.notes}</div>}
                      </div>
                      <button
                        className="btn-icon-only"
                        style={{ color: "var(--danger-strong)" }}
                        onClick={() => setPendingDelete({ type: "history", id: h.id })}
                        title="Remove note"
                      >
                        <i className="bi bi-trash"></i>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Medications Tab */}
          {activeTab === "medications" && (
            <div className="tab-content">
              <h5 className="card-title" style={{ marginBottom: "var(--space-2)" }}>Current Medications</h5>
              <DataTable
                columns={medicationColumns}
                data={current_medications}
                loading={false}
                emptyMessage="No active prescriptions."
              />
            </div>
          )}

          {/* Visits Tab */}
          {activeTab === "visits" && (
            <div className="tab-content">
              <div className="flex items-center gap-3 flex-wrap" style={{ marginBottom: "var(--space-2)" }}>
                <h5 className="card-title" style={{ marginBottom: 0 }}>Recent Visits</h5>
                <Link to={`/patients/${id}/visits`} className="btn btn-secondary btn-sm">
                  <i className="bi bi-arrow-right  me-1"></i> View All
                </Link>
              </div>
              <DataTable
                columns={visitColumns}
                data={previous_visits}
                loading={false}
                emptyMessage="No previous visits."
              />
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        show={!!pendingDelete}
        onClose={() => setPendingDelete(null)}
        onConfirm={confirmDelete}
        title={pendingDelete?.type === "allergy" ? "Remove Allergy" : "Remove Medical History Note"}
        message="Are you sure you want to remove this record? This action cannot be undone."
        variant="danger"
      />
    </>
  );
}