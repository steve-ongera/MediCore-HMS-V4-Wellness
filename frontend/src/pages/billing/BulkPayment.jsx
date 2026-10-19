import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { getPatients, getOutstandingInvoicesForPatient, createBulkPayment } from "../../services/api";
import { formatCurrency, formatDate } from "../../utils/formatters";

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

export default function BulkPayment() {
  const navigate = useNavigate();

  const [patientQuery, setPatientQuery] = useState("");
  const [patientResults, setPatientResults] = useState([]);
  const [selectedPatient, setSelectedPatient] = useState(null);

  const [invoices, setInvoices] = useState([]);
  const [selectedInvoiceIds, setSelectedInvoiceIds] = useState([]);
  const [loadingInvoices, setLoadingInvoices] = useState(false);

  // Payment now (installment-friendly), plus optional discount / waiver
  const [amount, setAmount] = useState("");
  const [discount, setDiscount] = useState("");
  const [waiver, setWaiver] = useState("");
  const [adjustmentReason, setAdjustmentReason] = useState("");
  const [method, setMethod] = useState("CASH");
  const [referenceNumber, setReferenceNumber] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);

  const handlePatientSearch = async (e) => {
    e.preventDefault();
    if (!patientQuery.trim()) return;
    try {
      // Deliberately branch-scoped — getPatients() hits the branch-scoped
      // list action, and that's intentional here: a bulk payment can only
      // ever settle invoices already raised at THIS branch, so there's no
      // reason to search across branches the way patient registration or
      // visit/admission search does.
      const data = await getPatients({ search: patientQuery });
      setPatientResults(data.results ?? data);
    } catch (err) { setError(err.message); }
  };

  const resetPaymentFields = () => {
    setAmount("");
    setDiscount("");
    setWaiver("");
    setAdjustmentReason("");
    setReferenceNumber("");
  };

  const selectPatient = async (patient) => {
    setSelectedPatient(patient);
    setPatientResults([]);
    setSelectedInvoiceIds([]);
    resetPaymentFields();
    setResult(null);
    setLoadingInvoices(true);
    setError("");
    try {
      const data = await getOutstandingInvoicesForPatient(patient.id);
      setInvoices(data.invoices);
    } catch (err) { setError(err.message); } finally { setLoadingInvoices(false); }
  };

  const toggleInvoice = (id) => {
    setSelectedInvoiceIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const selectAll = () => setSelectedInvoiceIds(invoices.map((inv) => inv.id));
  const clearAll = () => setSelectedInvoiceIds([]);

  // ---- Running figures -----------------------------------------------------
  const selectedTotal = round2(
    invoices
      .filter((inv) => selectedInvoiceIds.includes(inv.id))
      .reduce((sum, inv) => sum + Number(inv.balance), 0)
  );
  const amountNum = round2(parseFloat(amount));
  const discountNum = round2(parseFloat(discount));
  const waiverNum = round2(parseFloat(waiver));
  const hasAdjustment = discountNum > 0 || waiverNum > 0;
  const remainingAfter = round2(selectedTotal - discountNum - amountNum - waiverNum);

  // "Pay Full" = whatever is left after the discount/waiver already entered.
  const payFullSelected = () => setAmount(Math.max(round2(selectedTotal - discountNum - waiverNum), 0).toString());
  // "Waive Remaining" = forgive whatever is still unpaid after discount + payment.
  const waiveRemaining = () => setWaiver(Math.max(round2(selectedTotal - discountNum - amountNum), 0).toString());

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    if (selectedInvoiceIds.length === 0) {
      setError("Select at least one invoice to pay against.");
      return;
    }
    if (amountNum < 0 || discountNum < 0 || waiverNum < 0) {
      setError("Amounts cannot be negative.");
      return;
    }
    if (amountNum + discountNum + waiverNum <= 0) {
      setError("Enter a payment amount, a discount, or a waiver.");
      return;
    }
    if (round2(amountNum + discountNum + waiverNum) > selectedTotal) {
      setError(
        `Payment + discount + waiver (KES ${round2(amountNum + discountNum + waiverNum)}) exceeds the total balance of the selected invoices (KES ${selectedTotal}).`
      );
      return;
    }
    if (hasAdjustment && !adjustmentReason.trim()) {
      setError("Please give a reason for the discount / waiver.");
      return;
    }
    setSubmitting(true);
    try {
      const payment = await createBulkPayment({
        patient: selectedPatient.id,
        invoice_ids: selectedInvoiceIds,
        amount: amountNum,
        discount: discountNum,
        waiver: waiverNum,
        adjustment_reason: adjustmentReason.trim(),
        method,
        reference_number: referenceNumber,
      });
      setResult(payment);
      const refreshed = await getOutstandingInvoicesForPatient(selectedPatient.id);
      setInvoices(refreshed.invoices);
      setSelectedInvoiceIds([]);
      resetPaymentFields();
    } catch (err) { setError(err.message); } finally { setSubmitting(false); }
  };

  return (
    <>
      <div className="page-header">
        <div>
          <div className="page-eyebrow">Billing</div>
          <h1 className="page-title">Bulk Payment</h1>
          <p className="page-subtitle">Pay in full or in installments, with discounts and waivers</p>
        </div>
        <div className="page-header__actions">
          <button className="btn btn-secondary" onClick={() => navigate("/billing/payments")}>
            <i className="bi bi-arrow-left  me-1"></i> Back to Payments
          </button>
        </div>
      </div>

      {error && (
        <div className="card" style={{ marginBottom: "var(--space-4)", borderColor: "var(--danger)", background: "var(--danger-soft)" }}>
          <div className="card-body">
            <div className="text-danger">
              <i className="bi bi-exclamation-circle  me-1"></i> {error}
            </div>
          </div>
        </div>
      )}

      {!selectedPatient && (
        <div className="card" style={{ marginBottom: "var(--space-6)" }}>
          <div className="card-header">
            <h5 className="card-title">
              <i className="bi bi-search  me-1"></i> Step 1: Find Patient
            </h5>
          </div>
          <div className="card-body">
            <form onSubmit={handlePatientSearch}>
              <div className="field-row">
                <div className="field" style={{ marginBottom: 0, flex: 1 }}>
                  <label className="field-label">Search Patient</label>
                  <input
                    type="text"
                    className="input"
                    placeholder="Search by name / phone / hospital number"
                    value={patientQuery}
                    onChange={(e) => setPatientQuery(e.target.value)}
                  />
                </div>
                <div className="field" style={{ marginBottom: 0, display: "flex", alignItems: "flex-end" }}>
                  <button type="submit" className="btn btn-primary" style={{ marginTop: "var(--space-3)" }}>
                    <i className="bi bi-search  me-1"></i> Search
                  </button>
                </div>
              </div>
            </form>

            {patientResults.length > 0 && (
              <div style={{ marginTop: "var(--space-4)" }}>
                <div className="text-sm font-semibold" style={{ marginBottom: "var(--space-2)" }}>
                  Search Results ({patientResults.length})
                </div>
                <div className="table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Hospital #</th>
                        <th>Phone</th>
                        <th className="cell-actions"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {patientResults.map((p) => (
                        <tr key={p.id}>
                          <td className="cell-primary">{p.full_name}</td>
                          <td className="cell-mono">{p.hospital_number}</td>
                          <td>{p.phone}</td>
                          <td className="cell-actions">
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => selectPatient(p)}
                            >
                              <i className="bi bi-check  me-1"></i> Select
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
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
                    <i className="bi bi-check-circle  me-1"></i> Selected Patient
                  </div>
                  <div className="font-bold">{selectedPatient.full_name}</div>
                  <div className="text-sm text-muted">
                    {selectedPatient.hospital_number} • {selectedPatient.phone}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm ml-auto"
                  onClick={() => {
                    setSelectedPatient(null);
                    setInvoices([]);
                    setSelectedInvoiceIds([]);
                    resetPaymentFields();
                  }}
                >
                  <i className="bi bi-x  me-1"></i> Change Patient
                </button>
              </div>
            </div>
          </div>

          <div className="card" style={{ marginBottom: "var(--space-6)" }}>
            <div className="card-header">
              <div className="flex items-center gap-3 flex-wrap">
                <i className="bi bi-receipt  me-1"></i>
                <h5 className="card-title" style={{ marginBottom: 0 }}>Step 2: Select Invoices to Pay</h5>
              </div>
              <div>
                <span className="text-tertiary text-sm">
                  {invoices.length} invoice{invoices.length !== 1 ? "s" : ""} outstanding
                </span>
              </div>
            </div>
            <div className="card-body">
              {loadingInvoices ? (
                <div className="loading-screen" style={{ padding: "var(--space-4)" }}>
                  <div className="spinner"></div>
                  <span className="loading-screen__label">Loading invoices...</span>
                </div>
              ) : invoices.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-state__icon">
                    <i className="bi bi-receipt"></i>
                  </div>
                  <h3 className="empty-state__title">No outstanding invoices</h3>
                  <p className="empty-state__desc">This patient has no outstanding balance at your branch.</p>
                </div>
              ) : (
                <>
                  <div className="flex gap-2" style={{ marginBottom: "var(--space-3)" }}>
                    <button className="btn btn-secondary btn-sm" onClick={selectAll}>
                      <i className="bi bi-check-all  me-1"></i> Select All
                    </button>
                    <button className="btn btn-secondary btn-sm" onClick={clearAll}>
                      <i className="bi bi-x-circle  me-1"></i> Clear Selection
                    </button>
                  </div>

                  <div className="table-scroll">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th style={{ width: "40px" }}></th>
                          <th>Invoice #</th>
                          <th>Description</th>
                          <th>Type</th>
                          <th>Date</th>
                          <th className="cell-numeric">Balance</th>
                        </tr>
                      </thead>
                      <tbody>
                        {invoices.map((inv) => (
                          <tr key={inv.id}>
                            <td>
                              <input
                                type="checkbox"
                                className="checkbox"
                                style={{ width: "auto", margin: 0 }}
                                checked={selectedInvoiceIds.includes(inv.id)}
                                onChange={() => toggleInvoice(inv.id)}
                              />
                            </td>
                            <td className="cell-mono">{inv.invoice_number}</td>
                            <td>{inv.description}</td>
                            <td>
                              <span className="tag">{inv.source_type}</span>
                            </td>
                            <td>{formatDate(inv.created_at)}</td>
                            <td className="cell-numeric">{formatCurrency(inv.balance)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="stat-grid" style={{ marginTop: "var(--space-4)" }}>
                    <div className="stat-card">
                      <div className="stat-card__top">
                        <span className="stat-card__label">Selected Invoices</span>
                        <div className="stat-card__icon tone-info">
                          <i className="bi bi-check-circle"></i>
                        </div>
                      </div>
                      <div className="stat-card__value">{selectedInvoiceIds.length}</div>
                    </div>
                    <div className="stat-card">
                      <div className="stat-card__top">
                        <span className="stat-card__label">Total Selected Balance</span>
                        <div className="stat-card__icon tone-primary">
                          <i className="bi bi-currency-dollar"></i>
                        </div>
                      </div>
                      <div className="stat-card__value">{formatCurrency(selectedTotal)}</div>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>

          {invoices.length > 0 && (
            <div className="card">
              <div className="card-header">
                <h5 className="card-title">
                  <i className="bi bi-cash-stack  me-1"></i> Step 3: Payment
                </h5>
              </div>
              <div className="card-body">
                <form onSubmit={handleSubmit}>
                  <div className="field-row">
                    <div className="field" style={{ marginBottom: 0, flex: 1 }}>
                      <label className="field-label">Amount Paying Now <span className="required">*</span></label>
                      <div className="flex gap-2">
                        <input
                          type="number"
                          className="input"
                          placeholder="Amount received (0 if fully waived)"
                          value={amount}
                          onChange={(e) => setAmount(e.target.value)}
                          min="0"
                          step="0.01"
                          style={{ flex: 1 }}
                        />
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={payFullSelected}
                          disabled={selectedInvoiceIds.length === 0}
                        >
                          Pay Full
                        </button>
                      </div>
                      <div className="text-sm text-muted" style={{ marginTop: "var(--space-1)" }}>
                        Paying less than the total is fine — the rest stays outstanding and can be paid in installments.
                      </div>
                    </div>
                  </div>

                  <div className="field-row">
                    <div className="field" style={{ marginBottom: 0, flex: 1 }}>
                      <label className="field-label">Discount</label>
                      <input
                        type="number"
                        className="input"
                        placeholder="Discount given (optional)"
                        value={discount}
                        onChange={(e) => setDiscount(e.target.value)}
                        min="0"
                        step="0.01"
                      />
                    </div>
                    <div className="field" style={{ marginBottom: 0, flex: 1 }}>
                      <label className="field-label">Waiver</label>
                      <div className="flex gap-2">
                        <input
                          type="number"
                          className="input"
                          placeholder="Amount waived (optional)"
                          value={waiver}
                          onChange={(e) => setWaiver(e.target.value)}
                          min="0"
                          step="0.01"
                          style={{ flex: 1 }}
                        />
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={waiveRemaining}
                          disabled={selectedInvoiceIds.length === 0}
                        >
                          Waive Remaining
                        </button>
                      </div>
                    </div>
                  </div>

                  {hasAdjustment && (
                    <div className="field-row">
                      <div className="field" style={{ marginBottom: 0, flex: 1 }}>
                        <label className="field-label">Reason for Discount / Waiver <span className="required">*</span></label>
                        <input
                          type="text"
                          className="input"
                          placeholder="e.g. Patient unable to afford full bill — approved by administration"
                          value={adjustmentReason}
                          onChange={(e) => setAdjustmentReason(e.target.value)}
                          maxLength={255}
                        />
                      </div>
                    </div>
                  )}

                  <div className="field-row">
                    <div className="field" style={{ marginBottom: 0, flex: 1 }}>
                      <label className="field-label">Payment Method <span className="required">*</span></label>
                      <select className="select" value={method} onChange={(e) => setMethod(e.target.value)}>
                        <option value="CASH">Cash</option>
                        <option value="MPESA">M-Pesa</option>
                        <option value="CARD">Card</option>
                        <option value="INSURANCE">Insurance</option>
                      </select>
                    </div>
                    <div className="field" style={{ marginBottom: 0, flex: 1 }}>
                      <label className="field-label">Reference Number</label>
                      <input
                        type="text"
                        className="input"
                        placeholder="Reference number (optional)"
                        value={referenceNumber}
                        onChange={(e) => setReferenceNumber(e.target.value)}
                      />
                    </div>
                  </div>

                  {/* Live summary of what this transaction will do */}
                  <div className="stat-grid" style={{ marginTop: "var(--space-4)" }}>
                    <div className="stat-card">
                      <div className="stat-card__top">
                        <span className="stat-card__label">Selected Balance</span>
                      </div>
                      <div className="stat-card__value">{formatCurrency(selectedTotal)}</div>
                    </div>
                    <div className="stat-card">
                      <div className="stat-card__top">
                        <span className="stat-card__label">Discount</span>
                      </div>
                      <div className="stat-card__value">{formatCurrency(discountNum)}</div>
                    </div>
                    <div className="stat-card">
                      <div className="stat-card__top">
                        <span className="stat-card__label">Paying Now</span>
                      </div>
                      <div className="stat-card__value">{formatCurrency(amountNum)}</div>
                    </div>
                    <div className="stat-card">
                      <div className="stat-card__top">
                        <span className="stat-card__label">Waived</span>
                      </div>
                      <div className="stat-card__value">{formatCurrency(waiverNum)}</div>
                    </div>
                    <div className="stat-card">
                      <div className="stat-card__top">
                        <span className="stat-card__label">
                          {remainingAfter > 0 ? "Balance Still Owed" : "Fully Settled"}
                        </span>
                        <div className={`stat-card__icon ${remainingAfter > 0 ? "tone-warning" : "tone-success"}`}>
                          <i className={`bi ${remainingAfter > 0 ? "bi-hourglass-split" : "bi-check-circle"}`}></i>
                        </div>
                      </div>
                      <div className="stat-card__value">{formatCurrency(Math.max(remainingAfter, 0))}</div>
                    </div>
                  </div>
                  {remainingAfter > 0 && selectedInvoiceIds.length > 0 && (
                    <div className="text-sm text-muted" style={{ marginTop: "var(--space-2)" }}>
                      <i className="bi bi-info-circle me-1"></i>
                      The remaining {formatCurrency(remainingAfter)} stays outstanding on these invoices and can be paid later.
                    </div>
                  )}

                  <div className="form-actions">
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => navigate("/billing/payments")}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="btn btn-primary"
                      disabled={submitting || selectedInvoiceIds.length === 0}
                    >
                      {submitting ? (
                        <>
                          <span className="spinner spinner-sm" style={{ display: "inline-block", width: "16px", height: "16px", marginRight: "var(--space-2)" }}></span>
                          Processing...
                        </>
                      ) : (
                        <>
                          <i className="bi bi-cash-stack  me-1"></i> Process Payment
                        </>
                      )}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}
        </>
      )}

      {result && (
        <div className="card" style={{ borderColor: "var(--success)", background: "var(--success-soft)", marginTop: "var(--space-6)" }}>
          <div className="card-header">
            <h5 className="card-title">
              <i className="bi bi-check-circle  me-1" style={{ color: "var(--success-strong)" }}></i>
              Payment Processed Successfully
            </h5>
          </div>
          <div className="card-body">
            <div className="info-grid">
              <div className="info-item">
                <div className="info-item__label">Receipt #</div>
                <div className="info-item__value cell-mono">{result.receipt_number}</div>
              </div>
              <div className="info-item">
                <div className="info-item__label">Total Paid</div>
                <div className="info-item__value font-bold">{formatCurrency(result.total_amount)}</div>
              </div>
              {Number(result.discount_amount) > 0 && (
                <div className="info-item">
                  <div className="info-item__label">Discount Given</div>
                  <div className="info-item__value">{formatCurrency(result.discount_amount)}</div>
                </div>
              )}
              {Number(result.waiver_amount) > 0 && (
                <div className="info-item">
                  <div className="info-item__label">Amount Waived</div>
                  <div className="info-item__value">{formatCurrency(result.waiver_amount)}</div>
                </div>
              )}
              <div className="info-item">
                <div className="info-item__label">Balance Still Owed</div>
                <div className="info-item__value font-bold">
                  {Number(result.balance_remaining) > 0 ? formatCurrency(result.balance_remaining) : "Fully settled"}
                </div>
              </div>
              {result.adjustment_reason && (
                <div className="info-item">
                  <div className="info-item__label">Reason</div>
                  <div className="info-item__value">{result.adjustment_reason}</div>
                </div>
              )}
            </div>

            <div className="table-scroll" style={{ marginTop: "var(--space-3)" }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Invoice #</th>
                    <th>Service</th>
                    <th className="cell-numeric">Paid</th>
                    <th className="cell-numeric">Discount</th>
                    <th className="cell-numeric">Waived</th>
                    <th>Individual Receipt #</th>
                  </tr>
                </thead>
                <tbody>
                  {result.lines.map((line) => (
                    <tr key={line.id}>
                      <td className="cell-mono">{line.invoice_number}</td>
                      <td>{line.invoice_description}</td>
                      <td className="cell-numeric">{formatCurrency(line.amount_applied)}</td>
                      <td className="cell-numeric">{formatCurrency(line.discount_applied || 0)}</td>
                      <td className="cell-numeric">{formatCurrency(line.waiver_applied || 0)}</td>
                      <td className="cell-mono">{line.receipt_number}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="form-actions" style={{ marginTop: "var(--space-3)" }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setResult(null)}
              >
                <i className="bi bi-arrow-left  me-1"></i> Back
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => navigate(`/billing/bulk-payment/${result.id}/receipt`)}
              >
                <i className="bi bi-receipt  me-1"></i> View Full Combined Receipt
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}