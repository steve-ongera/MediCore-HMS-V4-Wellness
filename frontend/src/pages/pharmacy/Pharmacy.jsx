// src/pages/pharmacy/Pharmacy.jsx
import { useEffect, useState } from "react";
import {
  getPrescriptions, prepareDispense, getPendingCompletionDispenses,
  completeDispense, getDispenses,
} from "../../services/api";
import LoadingSpinner from "../../components/LoadingSpinner";
import Modal from "../../components/Modal";
import PatientConsultationHistory, { PatientHistoryButton } from "../../components/PatientConsultationHistory";
import { formatCurrency, formatDateTime } from "../../utils/formatters";

const TABS = [
  { key: "pending", label: "Pending Prescriptions", icon: "bi-capsule" },
  { key: "awaiting", label: "Awaiting Payment", icon: "bi-credit-card" },
  { key: "ready", label: "Ready to Complete", icon: "bi-check-circle" },
  { key: "history", label: "Dispense History", icon: "bi-clock-history" },
];

export default function Pharmacy() {
  const [activeTab, setActiveTab] = useState("pending");

  const [prescriptions, setPrescriptions] = useState([]);
  const [awaitingPayment, setAwaitingPayment] = useState([]);
  const [readyToComplete, setReadyToComplete] = useState([]);
  const [history, setHistory] = useState([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [prepareForm, setPrepareForm] = useState({});
  const [preparingId, setPreparingId] = useState(null);
  const [preparingPrescription, setPreparingPrescription] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [completingId, setCompletingId] = useState(null);
  const [showPatientHistory, setShowPatientHistory] = useState(false);

  useEffect(() => {
    loadAll();
  }, []);

  const loadAll = async () => {
    setLoading(true);
    setError("");
    try {
      const [presData, dispData, historyData] = await Promise.all([
        getPrescriptions({ is_dispensed: false, page_size: 100 }),
        getPendingCompletionDispenses(),
        getDispenses({ page_size: 100 }),
      ]);

      const allHistory = historyData.results ?? historyData;
      setHistory(allHistory);
      setReadyToComplete(dispData);
      setAwaitingPayment(allHistory.filter((d) => d.status === "PENDING_PAYMENT" && d.invoice_status !== "PAID"));

      const preparedPrescriptionIds = new Set(allHistory.map((d) => d.prescription));
      const allPrescriptions = presData.results ?? presData;
      setPrescriptions(allPrescriptions.filter((p) => !preparedPrescriptionIds.has(p.id)));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const openPrepareForm = (prescription) => {
    setPreparingId(prescription.id);
    setPreparingPrescription(prescription);
    setPrepareForm({ quantity_dispensed: 1, payment_method: "CASH" });
    setShowPatientHistory(false);
  };

  const closePrepareForm = () => {
    setPreparingId(null);
    setPreparingPrescription(null);
    setPrepareForm({});
    setShowPatientHistory(false);
  };

  const handlePrepareChange = (field) => (e) => {
    setPrepareForm((prev) => ({ ...prev, [field]: e.target.value }));
  };

  const submitPrepare = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      await prepareDispense({
        prescription: preparingId,
        quantity_dispensed: Number(prepareForm.quantity_dispensed),
        payment_method: prepareForm.payment_method,
      });
      closePrepareForm();
      loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleComplete = async (dispenseId) => {
    setCompletingId(dispenseId);
    setError("");
    try {
      await completeDispense(dispenseId);
      loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setCompletingId(null);
    }
  };

  const getStatusBadge = (status) => {
    const statusMap = {
      "PENDING": "badge-warning",
      "PENDING_PAYMENT": "badge-primary",
      "READY": "badge-info",
      "COMPLETED": "badge-success",
    };
    return statusMap[status] || "badge-neutral";
  };

  if (loading) return <LoadingSpinner />;

  const tabCounts = {
    pending: prescriptions.length,
    awaiting: awaitingPayment.length,
    ready: readyToComplete.length,
    history: 0,
  };

  return (
    <>
      <style>{`
        .ed-tabs {
          display: flex;
          gap: 2px;
          overflow-x: auto;
          border-bottom: 1px solid var(--border, #e5e7eb);
          padding: 0 var(--space-3, 0.75rem);
        }
        .ed-tab {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 12px 14px;
          background: none;
          border: none;
          border-bottom: 2px solid transparent;
          margin-bottom: -1px;
          color: var(--text-muted, #6b7280);
          font-size: 0.875rem;
          font-weight: 500;
          white-space: nowrap;
          cursor: pointer;
        }
        .ed-tab:hover { color: var(--text, #111827); }
        .ed-tab.is-active {
          color: var(--primary, #2563eb);
          border-bottom-color: var(--primary, #2563eb);
          font-weight: 600;
        }
        .ed-tab__count {
          min-width: 18px;
          padding: 0 6px;
          border-radius: 999px;
          background: var(--surface-muted, #f3f4f6);
          font-size: 0.7rem;
          line-height: 18px;
          text-align: center;
        }
        .ed-row {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: var(--space-3, 0.75rem);
          padding: 8px 0;
          border-bottom: 1px solid var(--border, #e5e7eb);
          font-size: 0.875rem;
        }
        .ed-row:last-child { border-bottom: none; }
        .ed-row__label { color: var(--text-muted, #6b7280); }
        .ed-row__value { font-weight: 600; text-align: right; }
        .ph-hint { margin-bottom: var(--space-3, 0.75rem); }
      `}</style>

      <div className="page-header">
        <div>
          <div className="page-eyebrow">Pharmacy</div>
          <h1 className="page-title">Pharmacy</h1>
          <p className="page-subtitle">Manage prescriptions and dispensations</p>
        </div>
        <div className="page-header__actions">
          <button className="btn btn-secondary" onClick={loadAll}>
            <i className="bi bi-arrow-clockwise me-1"></i> Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="card" style={{ marginBottom: "var(--space-4)", borderColor: "var(--danger)", background: "var(--danger-soft)" }}>
          <div className="card-body">
            <div className="text-danger">
              <i className="bi bi-exclamation-circle me-1"></i> {error}
            </div>
          </div>
        </div>
      )}

      <div className="card">
        <div className="ed-tabs" role="tablist">
          {TABS.map((tab) => {
            const count = tabCounts[tab.key];
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.key}
                className={`ed-tab ${activeTab === tab.key ? "is-active" : ""}`}
                onClick={() => setActiveTab(tab.key)}
              >
                <i className={`bi ${tab.icon}`}></i>
                {tab.label}
                {typeof count === "number" && count > 0 && (
                  <span className="ed-tab__count">{count}</span>
                )}
              </button>
            );
          })}
        </div>

        <div className="card-body">
          {/* Pending Prescriptions */}
          {activeTab === "pending" && (
            <>
              <div className="flex items-center justify-between" style={{ marginBottom: "var(--space-2)" }}>
                <h6 className="text-sm font-semibold" style={{ margin: 0 }}>
                  Pending Prescriptions ({prescriptions.length})
                </h6>
              </div>
              <div className="text-sm text-muted ph-hint">
                <i className="bi bi-info-circle me-1"></i>
                Select a payment method before preparing — the invoice raised will use the price matching
                that method (cash/M-Pesa/card vs insurance). Stock is <strong>not</strong> deducted at this step.
              </div>
              {prescriptions.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-state__icon">
                    <i className="bi bi-capsule" style={{ fontSize: "1.5rem" }}></i>
                  </div>
                  <h3 className="empty-state__title">No pending prescriptions</h3>
                  <p className="empty-state__desc">All prescriptions have been processed.</p>
                </div>
              ) : (
                <div className="table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Patient</th>
                        <th>Branch</th>
                        <th>Medicine</th>
                        <th>Dosage</th>
                        <th className="cell-numeric">Prescribed Qty</th>
                        <th className="cell-actions"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {prescriptions.map((p) => (
                        <tr key={p.id}>
                          <td className="cell-primary">{p.patient_name}</td>
                          <td>{p.branch_name || "—"}</td>
                          <td>{p.medicine_name}</td>
                          <td>{p.dosage}</td>
                          <td className="cell-numeric">{p.quantity}</td>
                          <td className="cell-actions">
                            <div className="flex gap-1 justify-end">
                              <PatientHistoryButton
                                patientId={p.patient}
                                patientName={p.patient_name}
                                label="History"
                              />
                              <button className="btn btn-primary btn-sm" onClick={() => openPrepareForm(p)}>
                                <i className="bi bi-plus-circle me-1"></i> Prepare
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}

          {/* Awaiting Payment */}
          {activeTab === "awaiting" && (
            <>
              <div className="flex items-center justify-between" style={{ marginBottom: "var(--space-2)" }}>
                <h6 className="text-sm font-semibold" style={{ margin: 0 }}>
                  Awaiting Payment ({awaitingPayment.length})
                </h6>
              </div>
              <div className="text-sm text-muted ph-hint">
                <i className="bi bi-info-circle me-1"></i>
                Prepared, invoiced, but not yet paid in full — direct the patient to Billing to settle before this can be completed.
              </div>
              {awaitingPayment.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-state__icon">
                    <i className="bi bi-credit-card" style={{ fontSize: "1.5rem" }}></i>
                  </div>
                  <h3 className="empty-state__title">Nothing awaiting payment</h3>
                  <p className="empty-state__desc">All prepared dispensations have been paid.</p>
                </div>
              ) : (
                <div className="table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Patient</th>
                        <th>Branch</th>
                        <th>Medicine</th>
                        <th className="cell-numeric">Qty</th>
                        <th>Method</th>
                        <th>Invoice Status</th>
                        <th className="cell-numeric">Balance</th>
                        <th className="cell-actions"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {awaitingPayment.map((d) => (
                        <tr key={d.id}>
                          <td className="cell-primary">{d.patient_name}</td>
                          <td>{d.branch_name || "—"}</td>
                          <td>{d.medicine_name}</td>
                          <td className="cell-numeric">{d.quantity_dispensed}</td>
                          <td>{d.payment_method}</td>
                          <td>
                            <span className={`badge ${d.invoice_status === "PAID" ? "badge-success" : "badge-warning"}`}>
                              <span className="badge-dot"></span>
                              {d.invoice_status}
                            </span>
                          </td>
                          <td className="cell-numeric">{formatCurrency(d.invoice_balance)}</td>
                          <td className="cell-actions">
                            <div className="flex gap-1 justify-end">
                              <PatientHistoryButton
                                patientId={d.patient}
                                patientName={d.patient_name}
                                label="History"
                              />
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}

          {/* Ready to Complete */}
          {activeTab === "ready" && (
            <>
              <div className="flex items-center justify-between" style={{ marginBottom: "var(--space-2)" }}>
                <h6 className="text-sm font-semibold" style={{ margin: 0 }}>
                  Ready to Complete ({readyToComplete.length})
                </h6>
              </div>
              <div className="text-sm text-muted ph-hint">
                <i className="bi bi-info-circle me-1"></i>
                Invoice confirmed paid — completing here deducts stock via FEFO batch selection.
              </div>
              {readyToComplete.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-state__icon">
                    <i className="bi bi-check-circle" style={{ fontSize: "1.5rem" }}></i>
                  </div>
                  <h3 className="empty-state__title">Nothing ready to complete</h3>
                  <p className="empty-state__desc">All paid dispensations have been completed.</p>
                </div>
              ) : (
                <div className="table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Patient</th>
                        <th>Branch</th>
                        <th>Medicine</th>
                        <th className="cell-numeric">Qty</th>
                        <th>Method</th>
                        <th className="cell-actions"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {readyToComplete.map((d) => (
                        <tr key={d.id}>
                          <td className="cell-primary">{d.patient_name}</td>
                          <td>{d.branch_name || "—"}</td>
                          <td>{d.medicine_name}</td>
                          <td className="cell-numeric">{d.quantity_dispensed}</td>
                          <td>{d.payment_method}</td>
                          <td className="cell-actions">
                            <div className="flex gap-1 justify-end">
                              <PatientHistoryButton
                                patientId={d.patient}
                                patientName={d.patient_name}
                                label="History"
                              />
                              <button
                                className="btn btn-success btn-sm"
                                onClick={() => handleComplete(d.id)}
                                disabled={completingId === d.id}
                              >
                                {completingId === d.id ? (
                                  <>
                                    <span className="spinner-border spinner-border-sm me-1" />
                                    Completing...
                                  </>
                                ) : (
                                  <>
                                    <i className="bi bi-check-circle me-1"></i> Complete
                                  </>
                                )}
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}

          {/* History */}
          {activeTab === "history" && (
            <>
              <div className="flex items-center justify-between" style={{ marginBottom: "var(--space-3)" }}>
                <h6 className="text-sm font-semibold" style={{ margin: 0 }}>Dispense History</h6>
              </div>
              {history.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-state__icon">
                    <i className="bi bi-clock-history" style={{ fontSize: "1.5rem" }}></i>
                  </div>
                  <h3 className="empty-state__title">No dispense history</h3>
                  <p className="empty-state__desc">No dispensations have been completed yet.</p>
                </div>
              ) : (
                <div className="table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Patient</th>
                        <th>Branch</th>
                        <th>Medicine</th>
                        <th className="cell-numeric">Qty</th>
                        <th>Method</th>
                        <th>Status</th>
                        <th>Dispensed</th>
                        <th>Completed</th>
                        <th className="cell-actions"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {history.map((d) => (
                        <tr key={d.id}>
                          <td className="cell-primary">{d.patient_name}</td>
                          <td>{d.branch_name || "—"}</td>
                          <td>{d.medicine_name}</td>
                          <td className="cell-numeric">{d.quantity_dispensed}</td>
                          <td>{d.payment_method}</td>
                          <td>
                            <span className={`badge ${getStatusBadge(d.status)}`}>
                              <span className="badge-dot"></span>
                              {d.status.replace("_", " ")}
                            </span>
                          </td>
                          <td>{d.dispensed_at ? formatDateTime(d.dispensed_at) : "—"}</td>
                          <td>{d.completed_at ? formatDateTime(d.completed_at) : "—"}</td>
                          <td className="cell-actions">
                            <div className="flex gap-1 justify-end">
                              <PatientHistoryButton
                                patientId={d.patient}
                                patientName={d.patient_name}
                                label="History"
                              />
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Prepare Dispense Modal */}
      <Modal
        show={preparingId !== null}
        onClose={() => {
          if (!submitting) closePrepareForm();
        }}
        title="Prepare Dispense"
        size="lg"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={closePrepareForm}
              disabled={submitting}
            >
              Cancel
            </button>
            <button type="submit" form="prepare-dispense-form" className="btn btn-primary" disabled={submitting}>
              {submitting ? (
                <>
                  <span className="spinner-border spinner-border-sm me-1" />
                  Preparing...
                </>
              ) : (
                <>
                  <i className="bi bi-check-circle me-1"></i> Confirm
                </>
              )}
            </button>
          </>
        }
      >
        {preparingPrescription && (
          <div style={{ marginBottom: "var(--space-4)" }}>
            <div className="ed-row">
              <span className="ed-row__label">Patient</span>
              <span className="ed-row__value">{preparingPrescription.patient_name}</span>
            </div>
            <div className="ed-row">
              <span className="ed-row__label">Branch</span>
              <span className="ed-row__value">{preparingPrescription.branch_name || "—"}</span>
            </div>
            <div className="ed-row">
              <span className="ed-row__label">Medicine</span>
              <span className="ed-row__value">{preparingPrescription.medicine_name}</span>
            </div>
            <div className="ed-row">
              <span className="ed-row__label">Dosage</span>
              <span className="ed-row__value">{preparingPrescription.dosage}</span>
            </div>
            <div className="ed-row">
              <span className="ed-row__label">Prescribed Qty</span>
              <span className="ed-row__value">{preparingPrescription.quantity}</span>
            </div>
          </div>
        )}

        <div className="text-sm text-muted ph-hint">
          <i className="bi bi-info-circle me-1"></i>
          Select a payment method before preparing — the invoice raised will use the price matching
          that method (cash/M-Pesa/card vs insurance). Stock is <strong>not</strong> deducted at this step.
        </div>

        <form id="prepare-dispense-form" onSubmit={submitPrepare}>
          <div className="grid-2">
            <div className="field">
              <label className="field-label" htmlFor="quantity_dispensed">
                Quantity Dispensed
              </label>
              <input
                id="quantity_dispensed"
                type="number"
                className="input"
                min="1"
                value={prepareForm.quantity_dispensed ?? ""}
                onChange={handlePrepareChange("quantity_dispensed")}
                required
                autoFocus
              />
            </div>

            <div className="field">
              <label className="field-label" htmlFor="payment_method">
                Payment Method
              </label>
              <select
                id="payment_method"
                className="select"
                value={prepareForm.payment_method ?? "CASH"}
                onChange={handlePrepareChange("payment_method")}
              >
                <option value="CASH">Cash</option>
                <option value="MPESA">M-Pesa</option>
                <option value="CARD">Card</option>
                <option value="INSURANCE">Insurance</option>
              </select>
            </div>
          </div>
        </form>

        {preparingPrescription?.patient && (
          <div style={{ marginTop: "var(--space-3)" }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setShowPatientHistory((v) => !v)}
            >
              <i className={`bi ${showPatientHistory ? "bi-chevron-up" : "bi-clock-history"} me-1`}></i>
              {showPatientHistory ? "Hide previous consultations" : "View previous consultations"}
            </button>

            {showPatientHistory && (
              <div style={{ marginTop: "var(--space-3)" }}>
                <PatientConsultationHistory
                  patientId={preparingPrescription.patient}
                  title="Previous Consultations"
                />
              </div>
            )}
          </div>
        )}
      </Modal>
    </>
  );
}