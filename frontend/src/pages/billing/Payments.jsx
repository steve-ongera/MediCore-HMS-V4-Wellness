import { useEffect, useState } from "react";
import { useSearchParams, useNavigate, Link } from "react-router-dom";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { toast } from "../../context/ToastContext";
import { getPaymentsFeed, getOTCSale, getInvoice, getMyOpenShift } from "../../services/api";
import DataTable from "../../components/DataTable";
import SearchBar from "../../components/SearchBar";
import Pagination from "../../components/Pagination";
import ReceiptModal from "../../components/ReceiptModal";
import LoadingSpinner from "../../components/LoadingSpinner";
import { formatCurrency, formatDateTime } from "../../utils/formatters";
import { printReceiptPdf, downloadReceiptPdf } from "./WalkInSale";
import medicoreLogo from "../../assets/logo.png";

// Where "New Payment" goes: the patient-first bulk payment screen.
const BULK_PAYMENT_PATH = "/billing/bulk-payment";

const METHODS = [
  { value: "CASH", label: "Cash" },
  { value: "MPESA", label: "M-Pesa" },
  { value: "CARD", label: "Card" },
  { value: "INSURANCE", label: "Insurance" },
];
const METHOD_LABEL = Object.fromEntries(METHODS.map((m) => [m.value, m.label]));

const EMPTY_FILTERS = { source: "", method: "", dateFrom: "", dateTo: "" };

// yyyy-mm-dd in LOCAL time (toISOString would shift the day for users ahead of UTC).
const toISODate = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// Icon + colour per payment method for the summary cards (same look as the Dashboard cards)
const METHOD_CARD = {
  CASH: { icon: "bi-cash", variant: "success" },
  MPESA: { icon: "bi-phone", variant: "success" },
  CARD: { icon: "bi-credit-card", variant: "info" },
  INSURANCE: { icon: "bi-shield-check", variant: "primary" },
};

// Same card as the Dashboard's MetricCard
function PaymentCard({ icon, variant = "primary", label, value, sub }) {
  return (
    <div className={`dm-card dm-card--${variant}`}>
      <div className="dm-card__top">
        <span className="dm-card__label">{label}</span>
        <span className="dm-card__icon"><i className={`bi ${icon}`} /></span>
      </div>
      <div className="dm-card__num">{value}</div>
      {sub && <div className="dm-card__sub">{sub}</div>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// PAYMENTS LIST PDF — clinic details (same as the receipt PDF)
// ---------------------------------------------------------------------------
const CLINIC = {
  name: "WELLNESS MEDICAL CLINIC",
  subtitle: "(Kwa Dr. Gordon)",
  addressLine1: "P.O BOX 80700, MOMBASA",
  addressLine2: "Tel:+254 712 109 615  |  Email: gordon21owens@yahoo.com",
  footerName: "Wellness Medical Clinic",
  poweredBy: "Powered by Medicore (www.medicore.com)",
};

const PDF_NAVY = [31, 56, 100];
const PDF_GREY = [242, 242, 242];
const PDF_BLACK = [0, 0, 0];

// Loads an image URL as a base64 PNG data URL (null if it fails)
const getImageBase64 = (url) =>
  new Promise((resolve) => {
    if (!url) return resolve(null);
    const img = new Image();
    img.crossOrigin = "Anonymous";
    img.src = url;
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      canvas.getContext("2d").drawImage(img, 0, 0);
      try {
        resolve(canvas.toDataURL("image/png"));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
  });

/**
 * Builds the payments list PDF (A4 landscape) and downloads it.
 * rows: all payment rows | summary: feed summary | filters/search: active filters
 */
async function downloadPaymentsListPdf({ rows, summary, filters, search }) {
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  const pageWidth = doc.internal.pageSize.getWidth(); // 297
  const pageHeight = doc.internal.pageSize.getHeight(); // 210
  const marginX = 21; // generous side margin: printers clip the page edges, so keep everything well inside
  const year = new Date().getFullYear();
  const footerLineY = pageHeight - 12;

  const logo = await getImageBase64(medicoreLogo);

  // ---- Header: logo far left + far right, clinic details centred ----
  const LOGO_H = 15;
  const LOGO_MAX_W = 26;
  const drawLogo = (side) => {
    if (!logo) return;
    const p = doc.getImageProperties(logo);
    const ratio = p.width / p.height || 1;
    let w = LOGO_H * ratio;
    let h = LOGO_H;
    if (w > LOGO_MAX_W) {
      w = LOGO_MAX_W;
      h = w / ratio;
    }
    const x = side === "left" ? marginX : pageWidth - marginX - w;
    doc.addImage(logo, "PNG", x, 6 + (LOGO_H - h) / 2, w, h);
  };
  drawLogo("left");
  drawLogo("right");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.setTextColor(...PDF_NAVY);
  doc.text(CLINIC.name, pageWidth / 2, 12, { align: "center" });
  doc.setFontSize(8.5);
  doc.text(CLINIC.subtitle, pageWidth / 2, 17, { align: "center" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(...PDF_BLACK);
  doc.text(CLINIC.addressLine1, pageWidth / 2, 21, { align: "center" });
  doc.text(CLINIC.addressLine2, pageWidth / 2, 24.5, { align: "center" });

  doc.setDrawColor(...PDF_NAVY);
  doc.setLineWidth(0.6);
  doc.line(marginX, 27.5, pageWidth - marginX, 27.5);

  // ---- Title + generated date ----
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.setTextColor(...PDF_NAVY);
  doc.text("PAYMENTS REPORT", pageWidth / 2, 33.5, { align: "center" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7);
  doc.setTextColor(110, 110, 110);
  doc.text(`Generated ${new Date().toLocaleString("en-KE")}`, pageWidth - marginX, 33.5, { align: "right" });

  // ---- Applied filters line ----
  const parts = [];
  if (filters.source) parts.push(`Type: ${filters.source === "OTC" ? "OTC / Walk-in" : "Hospital"}`);
  if (filters.method) parts.push(`Method: ${METHOD_LABEL[filters.method] || filters.method}`);
  if (filters.dateFrom) parts.push(`From: ${filters.dateFrom}`);
  if (filters.dateTo) parts.push(`To: ${filters.dateTo}`);
  if (search) parts.push(`Search: "${search}"`);
  doc.setFontSize(7.5);
  doc.setTextColor(...PDF_BLACK);
  doc.text(`Filters: ${parts.length ? parts.join("  |  ") : "None (all payments)"}`, marginX, 33.5);

  // ---- Payments table ----
  const total = summary?.total_amount ?? rows.reduce((s, r) => s + Number(r.amount || 0), 0);
  autoTable(doc, {
    startY: 37,
    margin: { top: 14, left: marginX, right: marginX, bottom: 16 },
    head: [["#", "Receipt #", "Type", "Invoice #", "Patient / Customer", "Hospital", "Method", "Reference", "Cashier", "Paid At", "Amount"]],
    body: rows.map((r, i) => [
      i + 1,
      r.receipt_number || "-",
      r.source === "OTC" ? "OTC" : "Hospital",
      r.invoice_number || "-",
      r.party_name || "-",
      r.branch_name || "-",
      METHOD_LABEL[r.method] || r.method || "-",
      r.reference_number || "-",
      r.served_by || "-",
      r.occurred_at ? new Date(r.occurred_at).toLocaleString("en-KE") : "-",
      formatCurrency(r.amount),
    ]),
    foot: [[{ content: "TOTAL COLLECTED", colSpan: 10, styles: { halign: "right" } }, formatCurrency(total)]],
    showFoot: "lastPage",
    theme: "grid",
    tableWidth: pageWidth - marginX * 2, // exactly the printable width (255 mm)
    styles: {
      font: "helvetica",
      fontSize: 6,
      cellPadding: 1,
      overflow: "linebreak",
      textColor: PDF_BLACK,
      lineColor: [191, 191, 191],
      lineWidth: 0.2,
      valign: "middle",
    },
    headStyles: { fillColor: PDF_NAVY, textColor: [255, 255, 255], fontStyle: "bold", lineColor: PDF_NAVY, fontSize: 6 },
    footStyles: { fillColor: PDF_GREY, textColor: PDF_BLACK, fontStyle: "bold", fontSize: 6.5 },
    alternateRowStyles: { fillColor: PDF_GREY },
    // Widths add up to exactly 255 mm (297 - 2 x 21 margin) so nothing runs past the page edge
    columnStyles: {
      0: { cellWidth: 7 },
      1: { cellWidth: 28 },
      2: { cellWidth: 13 },
      3: { cellWidth: 26 },
      4: { cellWidth: 32 }, // Patient / Customer
      5: { cellWidth: 24 },
      6: { cellWidth: 15 },
      7: { cellWidth: 24 },
      8: { cellWidth: 26 },
      9: { cellWidth: 28 },
      10: { cellWidth: 32, halign: "right", fontStyle: "bold" }, // Amount
    },
  });

  // ---- Summary by source / method (after the table) ----
  if (summary) {
    const bySource = summary.by_source || {};
    const byMethod = summary.by_method || {};
    autoTable(doc, {
      startY: doc.lastAutoTable.finalY + 5,
      margin: { left: marginX, right: pageWidth - marginX - 90, bottom: 16 },
      head: [["Summary", "Count", "Amount"]],
      body: [
        ["Hospital", `${bySource.HOSPITAL?.count || 0}`, formatCurrency(bySource.HOSPITAL?.amount || 0)],
        ["OTC / Walk-in", `${bySource.OTC?.count || 0}`, formatCurrency(bySource.OTC?.amount || 0)],
        ...METHODS.map((m) => [m.label, "", formatCurrency(byMethod[m.value] || 0)]),
      ],
      theme: "grid",
      styles: { font: "helvetica", fontSize: 6.5, cellPadding: 1, lineColor: [191, 191, 191], lineWidth: 0.2, textColor: PDF_BLACK },
      headStyles: { fillColor: PDF_NAVY, textColor: [255, 255, 255], fontStyle: "bold" },
      columnStyles: { 1: { halign: "center" }, 2: { halign: "right", fontStyle: "bold" } },
    });
  }

  // ---- Footer on every page ----
  const totalPages = doc.internal.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(...PDF_BLACK);
    doc.setLineWidth(0.15);
    doc.line(marginX, footerLineY, pageWidth - marginX, footerLineY);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(6.5);
    doc.setTextColor(...PDF_BLACK);
    doc.text(`© ${year} ${CLINIC.footerName}. All rights reserved.`, marginX, footerLineY + 4);

    doc.setFont("helvetica", "italic");
    doc.setFontSize(6);
    doc.setTextColor(90, 90, 90);
    doc.text(CLINIC.poweredBy, pageWidth - marginX, footerLineY + 4, { align: "right" });

    doc.setFont("helvetica", "normal");
    doc.text("Confidential — for internal use only.", marginX, footerLineY + 7.5);
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, footerLineY + 7.5, { align: "right" });
  }

  doc.save(`Payments_${toISODate(new Date())}.pdf`);
}

// Styling for the "Till Not Open" gate screen + the filter / summary area.
const PAGE_CSS = `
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

  /* ---- Summary cards (compact version of the Dashboard KPI cards) ---- */
  .pf-summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:14px}
  .dm-card{background:var(--bg-card,#fff);border:1px solid #e6ebf1;border-radius:10px;padding:12px 14px;box-shadow:0 1px 2px rgba(15,23,42,.04);display:flex;flex-direction:column;gap:8px;transition:border-color .15s,box-shadow .15s}
  .dm-card:hover{border-color:#d3dbe5;box-shadow:0 4px 14px rgba(15,23,42,.06)}
  .dm-card__top{display:flex;align-items:center;justify-content:space-between;gap:8px}
  .dm-card__label{font-size:.75rem;font-weight:500;color:#64748b;line-height:1.3}
  .dm-card__icon{width:28px;height:28px;border-radius:8px;display:grid;place-items:center;font-size:.9rem;flex:none}
  .dm-card__num{font-size:1.15rem;font-weight:700;line-height:1;letter-spacing:-.02em;color:#0f172a;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
  .dm-card__sub{font-size:.7rem;color:#64748b;line-height:1.3;padding-top:8px;border-top:1px solid #eef2f6}
  .dm-card--primary .dm-card__icon{background:#eaf1ff;color:#2f5fd0}
  .dm-card--success .dm-card__icon{background:#e7f6ee;color:#157a4b}
  .dm-card--warning .dm-card__icon{background:#fdf1dd;color:#b26a00}
  .dm-card--danger .dm-card__icon{background:#fdecec;color:#b42318}
  .dm-card--info .dm-card__icon{background:#e6f5f8;color:#0e7490}
  .dm-card--secondary .dm-card__icon{background:#eef1f5;color:#52607a}

  /* ---- Filters ---- */
  .pf-filters{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;align-items:end;padding:14px 16px;border-bottom:1px solid var(--border-subtle,#e5e8eb)}
  .pf-filters .field{margin:0}
  .pf-presets{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:10px 16px 0}
  .pf-presets__label{font-size:.78rem;color:var(--text-secondary,#57616c)}
  .pf-range-error{padding:6px 16px 0;font-size:.8rem;color:var(--danger-strong,#8c1d16)}
  .pf-tag{display:inline-block;padding:2px 8px;border-radius:999px;font-size:.72rem;font-weight:600}
  .pf-tag--hospital{background:var(--primary-50,#e7f7f5);color:var(--primary-700,#0c6f64)}
  .pf-tag--otc{background:#fff4e5;color:#b45309}
`;

export default function Payments() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const invoiceIdParam = searchParams.get("invoice");

  // Till gate — null = still checking, false = no open till, true = OK to proceed.
  const [tillOpen, setTillOpen] = useState(null);
  const [tillCheckError, setTillCheckError] = useState("");

  const [rows, setRows] = useState([]);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState(EMPTY_FILTERS);

  // Receipt modal state (hospital payments)
  const [showReceiptModal, setShowReceiptModal] = useState(false);
  const [selectedReceiptId, setSelectedReceiptId] = useState(null);

  // OTC receipt reprint in progress (row id)
  const [otcBusy, setOtcBusy] = useState(null);

  // Payments list PDF download in progress
  const [pdfBusy, setPdfBusy] = useState(false);

  const pageSize = 20;

  const rangeInvalid = !!filters.dateFrom && !!filters.dateTo && filters.dateFrom > filters.dateTo;

  useEffect(() => {
    checkTill();
  }, []);

  useEffect(() => {
    if (tillOpen) loadPayments();
  }, [tillOpen, page, search, filters.source, filters.method, filters.dateFrom, filters.dateTo]);

  // Old links like /billing/payments?invoice=<id> used to open the single-invoice
  // form. Payments now go through Bulk Payment, so forward them there.
  useEffect(() => {
    if (!invoiceIdParam) return;
    let cancelled = false;
    (async () => {
      try {
        const inv = await getInvoice(invoiceIdParam);
        if (cancelled) return;
        navigate(`${BULK_PAYMENT_PATH}?patient=${inv.patient}&invoice=${invoiceIdParam}`, { replace: true });
      } catch {
        if (!cancelled) navigate(BULK_PAYMENT_PATH, { replace: true });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [invoiceIdParam, navigate]);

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
    if (rangeInvalid) return;
    setLoading(true);
    try {
      const data = await getPaymentsFeed({
        page,
        page_size: pageSize,
        search: search || undefined,
        source: filters.source || undefined,
        method: filters.method || undefined,
        date_from: filters.dateFrom || undefined,
        date_to: filters.dateTo || undefined,
      });
      setRows(data.results || []);
      setTotal(data.count || 0);
      setSummary(data.summary || null);
    } catch (err) {
      toast.error(err.message || "Failed to load payments");
    } finally {
      setLoading(false);
    }
  };

  const setFilter = (key, value) => {
    setFilters((f) => ({ ...f, [key]: value }));
    setPage(1);
  };

  const applyPreset = (preset) => {
    const now = new Date();
    let from = new Date(now);
    if (preset === "week") from.setDate(from.getDate() - 6);
    if (preset === "month") from = new Date(now.getFullYear(), now.getMonth(), 1);
    setFilters((f) => ({ ...f, dateFrom: toISODate(from), dateTo: toISODate(now) }));
    setPage(1);
  };

  const clearFilters = () => {
    setFilters(EMPTY_FILTERS);
    setPage(1);
  };

  const hasFilters = Object.values(filters).some(Boolean);

  const handleOtcReceipt = async (row, mode) => {
    if (otcBusy) return;
    setOtcBusy(row.id);
    try {
      const sale = await getOTCSale(row.id);
      if (mode === "print") await printReceiptPdf(sale);
      else await downloadReceiptPdf(sale);
    } catch (err) {
      toast.error(err.message || "Could not prepare the receipt");
    } finally {
      setOtcBusy(null);
    }
  };

  // Downloads a PDF of ALL payments matching the current filters/search
  // (not just the 20 visible on this page).
  const handleDownloadListPdf = async () => {
    if (pdfBusy || rangeInvalid) return;
    setPdfBusy(true);
    try {
      const baseParams = {
        search: search || undefined,
        source: filters.source || undefined,
        method: filters.method || undefined,
        date_from: filters.dateFrom || undefined,
        date_to: filters.dateTo || undefined,
      };
      let all = [];
      let sum = summary;
      let p = 1;
      let count = 0;
      do {
        const data = await getPaymentsFeed({ ...baseParams, page: p, page_size: 200 });
        const batch = data.results || [];
        if (batch.length === 0) break;
        all = all.concat(batch);
        count = data.count || 0;
        sum = data.summary || sum;
        p += 1;
      } while (all.length < count && p <= 100);

      if (all.length === 0) {
        toast.error("No payments to export for these filters.");
        return;
      }
      await downloadPaymentsListPdf({ rows: all, summary: sum, filters, search });
    } catch (err) {
      console.error("Payments PDF error:", err);
      toast.error(err.message || "Failed to generate PDF.");
    } finally {
      setPdfBusy(false);
    }
  };

  const columns = [
    {
      key: "receipt_number",
      label: "Receipt #",
      render: (row) => <span className="cell-mono">{row.receipt_number}</span>,
    },
    {
      key: "source",
      label: "Type",
      render: (row) =>
        row.source === "OTC" ? (
          <span className="pf-tag pf-tag--otc">OTC</span>
        ) : (
          <span className="pf-tag pf-tag--hospital">Hospital</span>
        ),
    },
    {
      key: "invoice_number",
      label: "Invoice #",
      render: (row) => row.invoice_number || "—",
    },
    {
      key: "party_name",
      label: "Patient / Customer",
      render: (row) => row.party_name || "—",
    },
    {
      key: "branch_name",
      label: "Hospital",
      render: (row) => row.branch_name || "—",
    },
    {
      key: "amount",
      label: "Amount",
      render: (row) => <span className="fw-semibold">{formatCurrency(row.amount)}</span>,
    },
    {
      key: "method",
      label: "Method",
      render: (row) => <span className="tag">{METHOD_LABEL[row.method] || row.method}</span>,
    },
    {
      key: "reference_number",
      label: "Reference",
      render: (row) => row.reference_number || "—",
    },
    {
      key: "served_by",
      label: "Cashier",
      render: (row) => row.served_by || "—",
    },
    {
      key: "occurred_at",
      label: "Paid At",
      render: (row) => formatDateTime(row.occurred_at),
    },
    {
      key: "actions",
      label: "",
      render: (row) =>
        row.source === "OTC" ? (
          <div className="d-flex gap-1 justify-content-end">
            <button
              type="button"
              className="btn btn-sm btn-outline-primary"
              disabled={otcBusy === row.id}
              onClick={() => handleOtcReceipt(row, "print")}
            >
              <i className="bi bi-printer  me-1"></i>
              {otcBusy === row.id ? "..." : "Print"}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-outline-primary"
              disabled={otcBusy === row.id}
              onClick={() => handleOtcReceipt(row, "pdf")}
            >
              <i className="bi bi-file-earmark-pdf  me-1"></i>
              PDF
            </button>
          </div>
        ) : (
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
        <style>{PAGE_CSS}</style>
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

  const byMethod = summary?.by_method || {};
  const bySource = summary?.by_source || {};

  return (
    <>
      <style>{PAGE_CSS}</style>

      <div className="page-header">
        <div>
          <div className="page-eyebrow">Billing</div>
          <h1 className="page-title">Payments</h1>
          <p className="page-subtitle">All hospital payments and walk-in (OTC) sales in one place</p>
        </div>
        <div className="page-header__actions">
          <button
            type="button"
            className="btn btn-outline-primary"
            onClick={handleDownloadListPdf}
            disabled={pdfBusy || rangeInvalid}
          >
            <i className="bi bi-file-earmark-pdf me-1"></i>
            {pdfBusy ? "Preparing..." : "Download PDF"}
          </button>
          {/* New payments are taken on the Bulk Payment screen. */}
          <Link to={BULK_PAYMENT_PATH} className="btn btn-primary">
            <i className="bi bi-cash-stack  me-1"></i>
            New Payment
          </Link>
        </div>
      </div>

      {/* Totals for whatever filters are active (all pages) */}
      {summary && (
        <div className="pf-summary">
          <PaymentCard
            icon="bi-cash-stack"
            variant="success"
            label="Total collected"
            value={formatCurrency(summary.total_amount)}
            sub={`${summary.total_count} payment${summary.total_count !== 1 ? "s" : ""}`}
          />
          <PaymentCard
            icon="bi-hospital"
            variant="primary"
            label="Hospital"
            value={formatCurrency(bySource.HOSPITAL?.amount || 0)}
            sub={`${bySource.HOSPITAL?.count || 0} payments`}
          />
          <PaymentCard
            icon="bi-bag-check"
            variant="warning"
            label="OTC / Walk-in"
            value={formatCurrency(bySource.OTC?.amount || 0)}
            sub={`${bySource.OTC?.count || 0} sales`}
          />
          {METHODS.filter((m) => m.value === "CASH" || m.value === "MPESA").map((m) => (
            <PaymentCard
              key={m.value}
              icon={METHOD_CARD[m.value]?.icon || "bi-credit-card"}
              variant={METHOD_CARD[m.value]?.variant || "secondary"}
              label={m.label}
              value={formatCurrency(byMethod[m.value] || 0)}
              sub="Collected via this method"
            />
          ))}
        </div>
      )}

      <div className="card">
        <div className="card-header">
          <SearchBar
            placeholder="Search receipt, invoice, patient / customer, reference..."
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

        {/* Filters: type, method, date range */}
        <div className="pf-filters">
          <div className="field">
            <label className="field-label" htmlFor="pf_source">Type</label>
            <select id="pf_source" className="select" value={filters.source} onChange={(e) => setFilter("source", e.target.value)}>
              <option value="">All (Hospital + OTC)</option>
              <option value="HOSPITAL">Hospital payments</option>
              <option value="OTC">OTC / Walk-in sales</option>
            </select>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="pf_method">Payment method</label>
            <select id="pf_method" className="select" value={filters.method} onChange={(e) => setFilter("method", e.target.value)}>
              <option value="">All methods</option>
              {METHODS.map((m) => (
                <option key={m.value} value={m.value}>{m.label}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="pf_from">From date</label>
            <input
              id="pf_from"
              type="date"
              className="input"
              value={filters.dateFrom}
              max={filters.dateTo || undefined}
              onChange={(e) => setFilter("dateFrom", e.target.value)}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="pf_to">To date</label>
            <input
              id="pf_to"
              type="date"
              className="input"
              value={filters.dateTo}
              min={filters.dateFrom || undefined}
              onChange={(e) => setFilter("dateTo", e.target.value)}
            />
          </div>
          <div className="field">
            <button type="button" className="btn btn-secondary" onClick={clearFilters} disabled={!hasFilters} style={{ width: "100%" }}>
              <i className="bi bi-x-circle  me-1"></i>
              Clear filters
            </button>
          </div>
        </div>

        <div className="pf-presets">
          <span className="pf-presets__label">Quick range:</span>
          <button type="button" className="btn btn-sm btn-outline-primary" onClick={() => applyPreset("today")}>Today</button>
          <button type="button" className="btn btn-sm btn-outline-primary" onClick={() => applyPreset("week")}>Last 7 days</button>
          <button type="button" className="btn btn-sm btn-outline-primary" onClick={() => applyPreset("month")}>This month</button>
        </div>
        {rangeInvalid && (
          <div className="pf-range-error">The "To" date cannot be before the "From" date.</div>
        )}

        <div className="card-body p-0" style={{ marginTop: 12 }}>
          <DataTable
            columns={columns}
            data={rows}
            loading={loading}
            emptyMessage="No payments found for these filters."
          />

          <Pagination
            page={page}
            count={total}
            pageSize={pageSize}
            onPageChange={setPage}
          />
        </div>
      </div>

      {/* Receipt Modal — print / download PDF with QR code (hospital payments) */}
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