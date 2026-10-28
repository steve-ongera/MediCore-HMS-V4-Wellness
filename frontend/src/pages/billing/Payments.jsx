import { useEffect, useState } from "react";
import { useSearchParams, Link } from "react-router-dom";
import { toast } from "../../context/ToastContext";
import { getPayments, createPayment, getInvoices, getInvoice, getMyOpenShift } from "../../services/api";
import DataTable from "../../components/DataTable";
import SearchBar from "../../components/SearchBar";
import Pagination from "../../components/Pagination";
import Modal from "../../components/Modal";
import ReceiptModal from "../../components/ReceiptModal";
import LoadingSpinner from "../../components/LoadingSpinner";
import { formatCurrency, formatDateTime } from "../../utils/formatters";

// Styling for the "Till Not Open" gate screen (bank / wallet look).
const TILL_GATE_CSS = `
  .tg-wrap{min-height:60vh;display:flex;align-items:center;justify-content:center;padding:24px 0}
  .tg-panel{width:100%;max-width:460px;background:var(--surface,#fff);border:1px solid var(--border-subtle,#e5e8eb);border-radius:20px;padding:28px;box-shadow:0 12px 32px rgba(13,16,19,.08)}

  .tg-card{position:relative;overflow:hidden;border-radius:14px;padding:18px 20px;color:#fff;
    background:linear-gradient(120deg,var(--primary-900,#0a4640) 0%,var(--primary-700,#0c6f64) 60%,var(--primary-500,#149e8f) 100%);
    box-shadow:0 10px 22px -10px rgba(10,70,64,.55);display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:96px}
  .tg-card::before{content:"";position:absolute;width:180px;height:180px;right:-50px;top:-80px;border-radius:50%;background:rgba(255,255,255,.07);pointer-events:none}
  .tg-card__left,.tg-card__right{position:relative;z-index:1}
  .tg-card__right{display:flex;flex-direction:column;align-items:flex-end;gap:10px}
  .tg-card__brand{display:inline-flex;align-items:center;gap:8px;font-weight:600;font-size:.9rem;opacity:.95}
  .tg-card__label{font-size:.72rem;opacity:.7;margin-top:10px}
  .tg-card__value{font-size:1.05rem;font-weight:600;margin-top:1px}
  .tg-card__status{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;background:rgba(255,255,255,.16);font-size:.75rem;font-weight:600}
  .tg-card__dot{width:7px;height:7px;border-radius:50%;background:#fbbf24}
  .tg-card__lock{font-size:1.2rem;opacity:.85}

  .tg-title{margin:26px 0 6px;font-size:1.3rem;font-weight:700;letter-spacing:-.01em;color:var(--text-primary,#181c20);text-align:left}
  .tg-text{margin:0 0 20px;font-size:.9rem;line-height:1.55;color:var(--text-secondary,#57616c);text-align:left}

  .tg-steps{list-style:none;margin:0 0 20px;padding:0;border:1px solid var(--border-subtle,#e5e8eb);border-radius:14px;overflow:hidden}
  .tg-step{display:flex;align-items:center;gap:12px;padding:12px 14px;background:var(--surface,#fff);text-align:left}
  .tg-step + .tg-step{border-top:1px solid var(--border-subtle,#e5e8eb)}
  .tg-step__icon{width:34px;height:34px;border-radius:10px;display:grid;place-items:center;flex:none;background:var(--primary-50,#e7f7f5);color:var(--primary-700,#0c6f64);font-size:1rem}
  .tg-step__title{font-size:.88rem;font-weight:600;color:var(--text-primary,#181c20)}
  .tg-step__desc{font-size:.78rem;color:var(--text-tertiary,#737d89)}

  .tg-error{display:flex;align-items:flex-start;gap:8px;margin-bottom:16px;padding:10px 12px;border-radius:12px;background:var(--danger-soft,#fbeae9);color:var(--danger-strong,#8c1d16);font-size:.82rem;text-align:left}

  .tg-actions{display:flex;gap:10px}
  .tg-actions .btn{height:44px;flex:1;border-radius:12px;font-weight:600}
  .tg-actions .tg-primary{flex:1.6}
  @media (max-width:480px){.tg-panel{padding:20px}.tg-actions{flex-direction:column}}
`;

export default function Payments() {
  const [searchParams] = useSearchParams();
  const invoiceIdParam = searchParams.get("invoice");

  // Till gate — null = still checking, false = no open till, true = OK to proceed.
  const [tillOpen, setTillOpen] = useState(null);
  const [tillCheckError, setTillCheckError] = useState("");

  const [payments, setPayments] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState("");
  const [showModal, setShowModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Receipt modal state
  const [showReceiptModal, setShowReceiptModal] = useState(false);
  const [selectedReceiptId, setSelectedReceiptId] = useState(null);

  const [form, setForm] = useState({
    invoice: invoiceIdParam || "",
    amount: "",
    method: "CASH",
    reference_number: "",
  });

  const [errors, setErrors] = useState({});

  const pageSize = 20;

  useEffect(() => {
    checkTill();
  }, []);

  useEffect(() => {
    if (tillOpen) {
      loadPayments();
      loadInvoices();
      if (invoiceIdParam) setShowModal(true);
    }
  }, [tillOpen, page, search, invoiceIdParam]);

  const checkTill = async () => {
    setTillCheckError("");
    try {
      const shift = await getMyOpenShift();
      setTillOpen(!!shift);
    } catch (err) {
      // A failed check is treated as "no till open" — safer default than
      // silently letting billing proceed if the till-status call itself errors.
      setTillOpen(false);
      setTillCheckError(err.message || "Could not verify till status.");
    }
  };

  const loadPayments = async () => {
    setLoading(true);
    try {
      const params = { page, page_size: pageSize };
      if (search) params.search = search;
      const data = await getPayments(params);
      setPayments(data.results || []);
      setTotal(data.count || 0);
    } catch (err) {
      toast.error(err.message || "Failed to load payments");
    } finally {
      setLoading(false);
    }
  };

  const loadInvoices = async () => {
    try {
      // Don't filter by status here — an invoice can be UNPAID or PARTIAL
      // and still have an outstanding balance. Fetch a wide page and filter
      // client-side on balance > 0, same approach used elsewhere in this app.
      const data = await getInvoices({ page: 1, page_size: 200 });
      let results = data.results || [];
      const outstanding = results.filter((inv) => Number(inv.balance) > 0);

      if (invoiceIdParam && !outstanding.some((inv) => inv.id === invoiceIdParam)) {
        try {
          const specific = await getInvoice(invoiceIdParam);
          if (Number(specific.balance) > 0) {
            outstanding.unshift(specific);
          }
        } catch {
          // Invoice may not exist / already fully paid — safe to ignore.
        }
      }

      setInvoices(outstanding);
    } catch (err) {
      console.error("Failed to load invoices:", err);
    }
  };

  const handleChange = (e) => {
    const { name, value } = e.target;
    setForm((prev) => ({ ...prev, [name]: value }));
    if (errors[name]) setErrors((prev) => ({ ...prev, [name]: "" }));
  };

  const validate = () => {
    const newErrors = {};
    if (!form.invoice) newErrors.invoice = "Please select an invoice";
    if (!form.amount || parseFloat(form.amount) <= 0) {
      newErrors.amount = "Amount must be greater than 0";
    }
    if (!form.method) newErrors.method = "Payment method is required";
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!tillOpen) {
      toast.error("You must open your cash till before processing payments.");
      return;
    }
    if (!validate()) return;

    setSubmitting(true);
    try {
      const payment = await createPayment({
        invoice: form.invoice,
        amount: parseFloat(form.amount),
        method: form.method,
        reference_number: form.reference_number || "",
      });
      toast.success(`Payment of ${formatCurrency(form.amount)} processed successfully!`);
      setShowModal(false);
      setForm({ invoice: "", amount: "", method: "CASH", reference_number: "" });
      loadPayments();
      loadInvoices();

      setSelectedReceiptId(payment.id);
      setShowReceiptModal(true);
    } catch (err) {
      // Surfaces the backend's RequiresOpenTill 403 message cleanly if the
      // till was closed by someone else mid-session, or any other API error.
      toast.error(err.message || "Failed to process payment");
    } finally {
      setSubmitting(false);
    }
  };

  const columns = [
    {
      key: "receipt_number",
      label: "Receipt #",
      render: (row) => (
        <span className="cell-mono">{row.receipt_number}</span>
      ),
    },
    {
      key: "invoice_number",
      label: "Invoice #",
      render: (row) => row.invoice_number || "—",
    },
    {
      key: "patient_name",
      label: "Patient",
      render: (row) => row.patient_name || "—",
    },
    {
      key: "branch_name",
      label: "Hospital",
      render: (row) => row.branch_name || "—",
    },
    {
      key: "amount",
      label: "Amount",
      render: (row) => (
        <span className="fw-semibold">{formatCurrency(row.amount)}</span>
      ),
    },
    {
      key: "method",
      label: "Method",
      render: (row) => (
        <span className="tag">{row.method}</span>
      ),
    },
    {
      key: "reference_number",
      label: "Reference",
      render: (row) => row.reference_number || "—",
    },
    {
      key: "cashier_name",
      label: "Cashier",
      render: (row) => row.cashier_name || "—",
    },
    {
      key: "paid_at",
      label: "Paid At",
      render: (row) => formatDateTime(row.paid_at),
    },
    {
      key: "actions",
      label: "",
      render: (row) => (
        <div className="d-flex gap-1 justify-content-end">
          <button
            type="button"
            className="btn btn-sm btn-outline-primary"
            onClick={() => {
              setSelectedReceiptId(row.id);
              setShowReceiptModal(true);
            }}
          >
            <i className="bi bi-receipt  me-1"></i>
            Receipt
          </button>
        </div>
      ),
    },
  ];

  // ---------------------------------------------------------------------
  // Till gate screens — nothing below this point renders until a till is
  // confirmed open, matching the backend's RequiresOpenTill permission.
  // ---------------------------------------------------------------------
  if (tillOpen === null) {
    return (
      <div className="d-flex flex-column align-items-center justify-content-center" style={{ minHeight: "60vh" }}>
        <LoadingSpinner />
        <p className="text-muted mt-3">Checking till status...</p>
      </div>
    );
  }

  if (tillOpen === false) {
    return (
      <>
        <style>{TILL_GATE_CSS}</style>
        <div className="tg-wrap">
          <div className="tg-panel">
            {/* Wallet-style card showing the till is closed */}
            <div className="tg-card" aria-hidden="true">
              <div className="tg-card__left">
                <span className="tg-card__brand">
                  <i className="bi bi-safe2"></i> Cash Till
                </span>
                <div className="tg-card__label">Starting float</div>
                <div className="tg-card__value">Not set</div>
              </div>
              <div className="tg-card__right">
                <span className="tg-card__status">
                  <span className="tg-card__dot"></span> Closed
                </span>
                <i className="bi bi-lock-fill tg-card__lock"></i>
              </div>
            </div>

            <h2 className="tg-title">Open your till to take payments</h2>
            <p className="tg-text">
              You must open your cash till and record a starting float before you can process any payments today.
            </p>

            <ul className="tg-steps">
              <li className="tg-step">
                <span className="tg-step__icon"><i className="bi bi-unlock"></i></span>
                <div>
                  <div className="tg-step__title">Open your till</div>
                  <div className="tg-step__desc">Start a new cash session</div>
                </div>
              </li>
              <li className="tg-step">
                <span className="tg-step__icon"><i className="bi bi-wallet2"></i></span>
                <div>
                  <div className="tg-step__title">Record your starting float</div>
                  <div className="tg-step__desc">Enter the cash you begin with</div>
                </div>
              </li>
              <li className="tg-step">
                <span className="tg-step__icon"><i className="bi bi-check2-circle"></i></span>
                <div>
                  <div className="tg-step__title">Start accepting payments</div>
                  <div className="tg-step__desc">Come back here to process them</div>
                </div>
              </li>
            </ul>

            {tillCheckError && (
              <div className="tg-error">
                <i className="bi bi-exclamation-circle"></i>
                <span>Could not verify till status: {tillCheckError}</span>
              </div>
            )}

            <div className="tg-actions">
              <Link to="/billing/till" className="btn btn-primary tg-primary">
                <i className="bi bi-safe2  me-1"></i>
                Open Cash Till
              </Link>
              <button type="button" className="btn btn-secondary" onClick={checkTill}>
                <i className="bi bi-arrow-clockwise  me-1"></i>
                Re-check
              </button>
            </div>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="page-header">
        <div>
          <div className="page-eyebrow">Billing</div>
          <h1 className="page-title">Payments</h1>
          <p className="page-subtitle">Process and manage payments</p>
        </div>
        <div className="page-header__actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setShowModal(true)}
          >
            <i className="bi bi-cash-stack  me-1"></i>
            New Payment
          </button>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <SearchBar
            placeholder="Search receipts, invoices, or patients..."
            onSearch={(val) => {
              setSearch(val);
              setPage(1);
            }}
            delay={400}
          />
          <div>
            <span className="text-muted text-sm">
              {total} payment{total !== 1 ? "s" : ""}
            </span>
          </div>
        </div>

        <div className="card-body p-0">
          <DataTable
            columns={columns}
            data={payments}
            loading={loading}
            emptyMessage="No payments found."
          />

          <Pagination
            page={page}
            count={total}
            pageSize={pageSize}
            onPageChange={setPage}
          />
        </div>
      </div>

      {/* New Payment Modal */}
      <Modal
        show={showModal}
        onClose={() => {
          setShowModal(false);
          setForm({ invoice: "", amount: "", method: "CASH", reference_number: "" });
          setErrors({});
        }}
        title="Process Payment"
        size="modal-md"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowModal(false)}
              disabled={submitting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleSubmit}
              disabled={submitting}
            >
              {submitting ? (
                <>
                  <span className="spinner-border spinner-border-sm  me-1" role="status" />
                  Processing...
                </>
              ) : (
                <>
                  <i className="bi bi-check-lg  me-1"></i>
                  Process Payment
                </>
              )}
            </button>
          </>
        }
      >
        <form onSubmit={handleSubmit}>
          <div className="field">
            <label className="field-label" htmlFor="payment_invoice">
              Invoice <span className="required">*</span>
            </label>
            <select
              id="payment_invoice"
              name="invoice"
              className={`select ${errors.invoice ? "has-error" : ""}`}
              value={form.invoice}
              onChange={handleChange}
            >
              <option value="">Select an invoice</option>
              {invoices.map((inv) => (
                <option key={inv.id} value={inv.id}>
                  {inv.invoice_number} - {inv.patient_name}
                  {inv.branch_name ? ` - ${inv.branch_name}` : ""} ({inv.source_type}) - Balance: {formatCurrency(inv.balance)}
                </option>
              ))}
            </select>
            {errors.invoice && (
              <div className="field-error">{errors.invoice}</div>
            )}
          </div>

          <div className="field">
            <label className="field-label" htmlFor="payment_amount">
              Amount <span className="required">*</span>
            </label>
            <div className="input-group">
              <span className="input-addon">KES</span>
              <input
                id="payment_amount"
                name="amount"
                type="number"
                step="0.01"
                min="0.01"
                className={`input ${errors.amount ? "has-error" : ""}`}
                placeholder="0.00"
                value={form.amount}
                onChange={handleChange}
              />
            </div>
            {errors.amount && (
              <div className="field-error">{errors.amount}</div>
            )}
          </div>

          <div className="field">
            <label className="field-label" htmlFor="payment_method">
              Payment Method <span className="required">*</span>
            </label>
            <select
              id="payment_method"
              name="method"
              className={`select ${errors.method ? "has-error" : ""}`}
              value={form.method}
              onChange={handleChange}
            >
              <option value="CASH">Cash</option>
              <option value="MPESA">M-Pesa</option>
              <option value="CARD">Card</option>
              <option value="INSURANCE">Insurance</option>
            </select>
            {errors.method && (
              <div className="field-error">{errors.method}</div>
            )}
          </div>

          <div className="field">
            <label className="field-label" htmlFor="payment_reference">
              Reference Number
            </label>
            <input
              id="payment_reference"
              name="reference_number"
              type="text"
              className="input"
              placeholder="M-Pesa code, card auth, or claim number"
              value={form.reference_number}
              onChange={handleChange}
            />
            <div className="field-hint">Optional reference for tracking</div>
          </div>
        </form>
      </Modal>

      {/* Receipt Modal — print / download PDF with QR code */}
      <ReceiptModal
        paymentId={selectedReceiptId}
        show={showReceiptModal}
        onClose={() => {
          setShowReceiptModal(false);
          setSelectedReceiptId(null);
        }}
      />
    </>
  );
}