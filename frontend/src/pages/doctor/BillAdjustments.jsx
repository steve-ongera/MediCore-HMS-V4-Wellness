// src/pages/doctor/BillAdjustments.jsx
// Doctors / Accountants / Admins: see a patient's total bill and approve a
// discount and/or waiver. The cashier's Bulk Payment page picks the approval
// up automatically.
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "../../context/ToastContext";
import {
  getPatients,
  getPatient,
  getBillAdjustmentPatientSummary,
  createBillAdjustment,
  cancelBillAdjustment,
} from "../../services/api";
import PatientSearch from "../../components/PatientSearch";
import { formatCurrency, formatDate, formatDateTime } from "../../utils/formatters";

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Branch-scoped, same as the Bulk Payment page: an adjustment can only ever
// apply to invoices raised at THIS branch.
const branchPatientSearch = async (query) => {
  const data = await getPatients({ search: query });
  return data.results ?? data;
};

export default function BillAdjustments() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [selectedPatient, setSelectedPatient] = useState(null);
  const [summary, setSummary] = useState(null);
  const [loadingSummary, setLoadingSummary] = useState(false);

  const [discount, setDiscount] = useState("");
  const [waiver, setWaiver] = useState("");
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [created, setCreated] = useState(null);

  const resetForm = () => {
    setDiscount("");
    setWaiver("");
    setReason("");
  };

  const loadSummary = async (patientId) => {
    setLoadingSummary(true);
    setError("");
    try {
      const data = await getBillAdjustmentPatientSummary(patientId);
      setSummary(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoadingSummary(false);
    }
  };

  const selectPatient = async (patient) => {
    setSelectedPatient(patient);
    setSummary(null);
    setCreated(null);
    resetForm();
    await loadSummary(patient.id);
  };

  // Deep link from the consultation screen: /bill-adjustments?patient=<id>
  useEffect(() => {
    const pid = searchParams.get("patient");
    if (!pid) return;
    (async () => {
      try {
        const patient = await getPatient(pid);
        await selectPatient(patient);
      } catch (err) {
        setError(err.message || "Could not load that patient.");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const totalOutstanding = round2(summary?.total_outstanding);
  const alreadyApproved = round2(summary?.already_approved);
  const available = round2(summary?.available_to_adjust);

  const discountNum = round2(parseFloat(discount));
  const waiverNum = round2(parseFloat(waiver));
  const adjustmentTotal = round2(discountNum + waiverNum);
  const patientWillPay = Math.max(round2(totalOutstanding - alreadyApproved - adjustmentTotal), 0);

  const waiveEverything = () => {
    setDiscount("");
    setWaiver(available > 0 ? String(available) : "");
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    if (discountNum < 0 || waiverNum < 0) {
      setError("Amounts cannot be negative.");
      return;
    }
    if (adjustmentTotal <= 0) {
      setError("Enter a discount amount, a waiver amount, or both.");
      return;
    }
    if (adjustmentTotal > available) {
      setError(
        `Discount + waiver (KES ${adjustmentTotal}) is more than the amount still open for adjustment (KES ${available}).`
      );
      return;
    }
    if (!reason.trim()) {
      setError("Please give a reason for the discount / waiver.");
      return;
    }
    setSubmitting(true);
    try {
      const approval = await createBillAdjustment({
        patient: selectedPatient.id,
        discount: discountNum,
        waiver: waiverNum,
        reason: reason.trim(),
      });
      setCreated(approval);
      toast.success("Approved. The cashier will see it automatically.");
      resetForm();
      await loadSummary(selectedPatient.id);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async (approval) => {
    if (!window.confirm(`Cancel approval ${approval.reference}? The cashier will no longer be able to apply it.`)) {
      return;
    }
    try {
      await cancelBillAdjustment(approval.id);
      toast.success("Approval cancelled");
      setCreated(null);
      await loadSummary(selectedPatient.id);
    } catch (err) {
      toast.error(err.message || "Failed to cancel approval");
    }
  };

  const changePatient = () => {
    setSelectedPatient(null);
    setSummary(null);
    setCreated(null);
    setError("");
    resetForm();
  };

  return (
    <>
      <div className="page-header">
        <div>
          <div className="page-eyebrow">Billing</div>
          <h1 className="page-title">Bill Adjustments</h1>
          <p className="page-subtitle">
            See a patient&apos;s bill and approve a discount or waiver. The cashier applies it automatically.
          </p>
        </div>
        <div className="page-header__actions">
          <button className="btn btn-secondary" onClick={() => navigate(-1)}>
            <i className="bi bi-arrow-left me-1"></i> Back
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

      {!selectedPatient && (
        <div className="card" style={{ marginBottom: "var(--space-6)" }}>
          <div className="card-header">
            <h5 className="card-title">
              <i className="bi bi-search me-1"></i> Step 1: Find Patient
            </h5>
          </div>
          <div className="card-body">
            <PatientSearch
              label="Search Patient"
              placeholder="Search by name / phone / hospital number"
              searchFn={branchPatientSearch}
              showFollowUp={false}
              showSelectedCard={false}
              onSelect={selectPatient}
            />
          </div>
        </div>
      )}

      {selectedPatient && (
        <>
          <div className="card" style={{ borderColor: "var(--success)", background: "var(--success-soft)", marginBottom: "var(--space-6)" }}>
            <div className="card-body">
              <div className="flex items-center gap-3">
                <div className="avatar avatar-sm">
                  <i className="bi bi-person-check fs-xl"></i>
                </div>
                <div>
                  <div className="text-sm text-success font-semibold">
                    <i className="bi bi-check-circle me-1"></i> Selected Patient
                  </div>
                  <div className="font-bold">{selectedPatient.full_name}</div>
                  <div className="text-sm text-muted">
                    {selectedPatient.hospital_number} • {selectedPatient.phone}
                  </div>
                </div>
                <button type="button" className="btn btn-ghost btn-sm ml-auto" onClick={changePatient}>
                  <i className="bi bi-x me-1"></i> Change Patient
                </button>
              </div>
            </div>
          </div>

          {/* The patient's whole bill: what the doctor tells them when they ask */}
          <div className="card" style={{ marginBottom: "var(--space-6)" }}>
            <div className="card-header">
              <div className="flex items-center gap-3 flex-wrap">
                <i className="bi bi-receipt me-1"></i>
                <h5 className="card-title" style={{ marginBottom: 0 }}>Step 2: Patient&apos;s Bill</h5>
              </div>
              {summary && (
                <span className="text-tertiary text-sm">
                  {summary.invoice_count} invoice{summary.invoice_count !== 1 ? "s" : ""} outstanding
                </span>
              )}
            </div>
            <div className="card-body">
              {loadingSummary || !summary ? (
                <div className="loading-screen" style={{ padding: "var(--space-4)" }}>
                  <div className="spinner"></div>
                  <span className="loading-screen__label">Loading bill...</span>
                </div>
              ) : summary.invoices.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-state__icon">
                    <i className="bi bi-receipt"></i>
                  </div>
                  <h3 className="empty-state__title">No outstanding bill</h3>
                  <p className="empty-state__desc">This patient has nothing outstanding at your branch.</p>
                </div>
              ) : (
                <>
                  <div className="stat-grid" style={{ marginBottom: "var(--space-4)" }}>
                    <div className="stat-card">
                      <div className="stat-card__top">
                        <span className="stat-card__label">Total Bill (Outstanding)</span>
                        <div className="stat-card__icon tone-warning">
                          <i className="bi bi-cash-stack"></i>
                        </div>
                      </div>
                      <div className="stat-card__value">{formatCurrency(totalOutstanding)}</div>
                    </div>
                    <div className="stat-card">
                      <div className="stat-card__top">
                        <span className="stat-card__label">Already Approved</span>
                        <div className="stat-card__icon tone-info">
                          <i className="bi bi-patch-check"></i>
                        </div>
                      </div>
                      <div className="stat-card__value">{formatCurrency(alreadyApproved)}</div>
                    </div>
                    <div className="stat-card">
                      <div className="stat-card__top">
                        <span className="stat-card__label">Open For Adjustment</span>
                        <div className="stat-card__icon tone-primary">
                          <i className="bi bi-percent"></i>
                        </div>
                      </div>
                      <div className="stat-card__value">{formatCurrency(available)}</div>
                    </div>
                  </div>

                  <div className="table-scroll">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Invoice #</th>
                          <th>Description</th>
                          <th>Type</th>
                          <th>Date</th>
                          <th className="cell-numeric">Amount</th>
                          <th className="cell-numeric">Balance</th>
                        </tr>
                      </thead>
                      <tbody>
                        {summary.invoices.map((inv) => (
                          <tr key={inv.id}>
                            <td className="cell-mono">{inv.invoice_number}</td>
                            <td>{inv.description}</td>
                            <td>
                              <span className="tag">{inv.source_type}</span>
                            </td>
                            <td>{formatDate(inv.created_at)}</td>
                            <td className="cell-numeric">{formatCurrency(inv.amount)}</td>
                            <td className="cell-numeric">{formatCurrency(inv.balance)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Approvals already waiting for the cashier */}
          {summary?.approvals?.length > 0 && (
            <div className="card" style={{ marginBottom: "var(--space-6)" }}>
              <div className="card-header">
                <h5 className="card-title">
                  <i className="bi bi-patch-check me-1"></i> Approved &amp; Waiting for the Cashier
                </h5>
              </div>
              <div className="card-body p-0">
                <div className="table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Reference</th>
                        <th className="cell-numeric">Discount left</th>
                        <th className="cell-numeric">Waiver left</th>
                        <th>Approved by</th>
                        <th>Reason</th>
                        <th>Expires</th>
                        <th className="cell-actions"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {summary.approvals.map((a) => (
                        <tr key={a.id}>
                          <td className="cell-mono">{a.reference}</td>
                          <td className="cell-numeric">{formatCurrency(a.discount_remaining)}</td>
                          <td className="cell-numeric">{formatCurrency(a.waiver_remaining)}</td>
                          <td>{a.approved_by_name || "—"}</td>
                          <td>{a.reason}</td>
                          <td>{formatDateTime(a.expires_at)}</td>
                          <td className="cell-actions">
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => handleCancel(a)}
                              title="Withdraw this approval"
                            >
                              <i className="bi bi-x-circle me-1"></i> Cancel
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {created && (
            <div className="card" style={{ borderColor: "var(--success)", background: "var(--success-soft)", marginBottom: "var(--space-6)" }}>
              <div className="card-body">
                <div className="font-semibold">
                  <i className="bi bi-check-circle me-1" style={{ color: "var(--success-strong)" }}></i>
                  Approval {created.reference} recorded
                </div>
                <div className="text-sm" style={{ marginTop: "var(--space-1)" }}>
                  Discount {formatCurrency(created.discount_amount)} · Waiver {formatCurrency(created.waiver_amount)}.
                  Send the patient back to the cashier: it will appear on the Bulk Payment page by itself.
                </div>
              </div>
            </div>
          )}

          {/* Approve a new discount / waiver */}
          {summary && summary.invoices.length > 0 && (
            <div className="card">
              <div className="card-header">
                <h5 className="card-title">
                  <i className="bi bi-percent me-1"></i> Step 3: Approve Discount / Waiver
                </h5>
              </div>
              <div className="card-body">
                {available <= 0 ? (
                  <div className="text-sm text-muted">
                    The whole outstanding bill is already covered by approvals waiting for the cashier. Cancel one
                    above if you want to change it.
                  </div>
                ) : (
                  <form onSubmit={handleSubmit}>
                    <div className="field-row">
                      <div className="field" style={{ marginBottom: 0, flex: 1 }}>
                        <label className="field-label">Discount (KES)</label>
                        <input
                          type="number"
                          className="input"
                          placeholder="Reduction agreed (optional)"
                          value={discount}
                          onChange={(e) => setDiscount(e.target.value)}
                          min="0"
                          step="0.01"
                        />
                      </div>
                      <div className="field" style={{ marginBottom: 0, flex: 1 }}>
                        <label className="field-label">Waiver (KES)</label>
                        <div className="flex gap-2">
                          <input
                            type="number"
                            className="input"
                            placeholder="Amount forgiven (optional)"
                            value={waiver}
                            onChange={(e) => setWaiver(e.target.value)}
                            min="0"
                            step="0.01"
                            style={{ flex: 1 }}
                          />
                          <button type="button" className="btn btn-secondary" onClick={waiveEverything}>
                            Waive All
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="field-row">
                      <div className="field" style={{ marginBottom: 0, flex: 1 }}>
                        <label className="field-label">
                          Reason <span className="required">*</span>
                        </label>
                        <input
                          type="text"
                          className="input"
                          placeholder="e.g. Patient cannot afford the full bill, discussed with the doctor"
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                          maxLength={255}
                        />
                      </div>
                    </div>

                    <div className="stat-grid" style={{ marginTop: "var(--space-4)" }}>
                      <div className="stat-card">
                        <div className="stat-card__top">
                          <span className="stat-card__label">Discount</span>
                        </div>
                        <div className="stat-card__value">{formatCurrency(discountNum)}</div>
                      </div>
                      <div className="stat-card">
                        <div className="stat-card__top">
                          <span className="stat-card__label">Waiver</span>
                        </div>
                        <div className="stat-card__value">{formatCurrency(waiverNum)}</div>
                      </div>
                      <div className="stat-card">
                        <div className="stat-card__top">
                          <span className="stat-card__label">Patient Will Pay</span>
                          <div className={`stat-card__icon ${patientWillPay > 0 ? "tone-warning" : "tone-success"}`}>
                            <i className={`bi ${patientWillPay > 0 ? "bi-hourglass-split" : "bi-check-circle"}`}></i>
                          </div>
                        </div>
                        <div className="stat-card__value">{formatCurrency(patientWillPay)}</div>
                      </div>
                    </div>

                    <div className="form-actions">
                      <button type="button" className="btn btn-secondary" onClick={changePatient}>
                        Cancel
                      </button>
                      <button type="submit" className="btn btn-primary" disabled={submitting || adjustmentTotal <= 0}>
                        {submitting ? (
                          <span className="spinner-border spinner-border-sm me-1" role="status" />
                        ) : (
                          <i className="bi bi-patch-check me-1"></i>
                        )}
                        Approve
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}