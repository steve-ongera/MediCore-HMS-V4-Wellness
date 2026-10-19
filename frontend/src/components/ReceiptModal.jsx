import { useEffect, useState } from "react";
import { toast } from "../context/ToastContext";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { getReceipt } from "../services/api";
import Modal from "./Modal";
import LoadingSpinner from "./LoadingSpinner";
import { formatCurrency, formatDateTime } from "../utils/formatters";
import medicoreLogo from "../assets/logo.png";

// ---------------------------------------------------------------------------
// RECEIPT PDF — EDIT THESE: clinic details shown on the PDF header/footer
// ---------------------------------------------------------------------------
const CLINIC = {
  name: "WELLNESS MEDICAL CLINIC",
  addressLine1: "P.O BOX 00000-80100, MOMBASA", // <-- your P.O. Box + address
  addressLine2: "Tel: +254 700 000 000  |  Email: info@wellnessmedical.co.ke", // <-- phone + email
  motto: "YOUR HEALTH, OUR PRIORITY", // <-- motto ("" to hide)
  footerName: "Wellness Medical Clinic",
  poweredBy: "Powered by Medicore (www.medicore.com)", // ("" to hide)
};

const RC_NAVY = [31, 56, 100];
const RC_GREY = [242, 242, 242];
const RC_BORDER = [166, 166, 166];
const RC_BLACK = [0, 0, 0];

const METHOD_LABEL = { CASH: "Cash", MPESA: "M-Pesa", CARD: "Card", INSURANCE: "Insurance" };

const money = (v) =>
  Number(v || 0).toLocaleString("en-KE", { minimumFractionDigits: 0, maximumFractionDigits: 2 });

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

// Builds the A5 receipt. ALWAYS exactly one page (no addPage anywhere).
// `r` is the payload from GET /payments/{id}/receipt/.
async function buildReceiptPdf(r) {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a5" });
  const pageWidth = doc.internal.pageSize.getWidth(); // 148
  const pageHeight = doc.internal.pageSize.getHeight(); // 210
  const marginX = 10;
  const year = new Date().getFullYear();

  const [base64Logo, base64Qr] = await Promise.all([getImageBase64(medicoreLogo), getImageBase64(r.qr_code_url)]);

  // --- Header: logo left, clinic details centred ---
  if (base64Logo) {
    const props = doc.getImageProperties(base64Logo);
    const ratio = props.width / props.height || 1;
    const maxH = 13;
    const maxW = 28;
    let drawW = maxH * ratio;
    let drawH = maxH;
    if (drawW > maxW) {
      drawW = maxW;
      drawH = drawW / ratio;
    }
    doc.addImage(base64Logo, "PNG", marginX, 6 + (maxH - drawH) / 2, drawW, drawH);
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(14);
  doc.setTextColor(...RC_NAVY);
  doc.text(CLINIC.name, pageWidth / 2, 12, { align: "center" });

  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.5);
  doc.setTextColor(...RC_BLACK);
  doc.text(CLINIC.addressLine1, pageWidth / 2, 16.5, { align: "center" });
  doc.text(CLINIC.addressLine2, pageWidth / 2, 19.5, { align: "center" });

  if (CLINIC.motto) {
    doc.setFont("helvetica", "italic");
    doc.setFontSize(6.5);
    doc.setTextColor(110, 110, 110);
    doc.text(CLINIC.motto, pageWidth / 2, 22.8, { align: "center" });
  }

  doc.setFont("helvetica", "normal");
  doc.setFontSize(5.5);
  doc.setTextColor(110, 110, 110);
  doc.text(
    `Generated ${new Date().toLocaleDateString("en-KE", { year: "numeric", month: "long", day: "numeric" })}`,
    pageWidth - marginX,
    8.5,
    { align: "right" }
  );

  doc.setDrawColor(...RC_NAVY);
  doc.setLineWidth(0.6);
  doc.line(marginX, 25.5, pageWidth - marginX, 25.5);

  // --- Title ---
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9.5);
  doc.setTextColor(...RC_NAVY);
  doc.text("OFFICIAL PAYMENT RECEIPT", pageWidth / 2, 31, { align: "center" });

  // --- Receipt no + date ---
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(...RC_BLACK);
  doc.text(`Receipt No: ${r.receipt_number}`, marginX, 36.5);
  doc.text(`Date: ${new Date(r.paid_at).toLocaleString("en-KE")}`, pageWidth - marginX, 36.5, {
    align: "right",
  });

  // --- Info table (optional rows appear only when the data exists) ---
  const balance = Number(r.invoice_balance || 0);
  const rows = [["Patient", r.patient_name || "-"]];
  if (r.visit_number) rows.push(["Visit No", r.visit_number]);
  if (r.invoice_number) rows.push(["Invoice No", r.invoice_number]);
  if (r.hospital_name) rows.push(["Branch", r.hospital_name]);
  rows.push(["Amount Paid", `KES ${money(r.amount_paid)}`]);
  const balanceRowIndex = rows.length;
  rows.push([
    balance > 0 ? "Balance Remaining" : "Balance",
    balance > 0 ? `KES ${money(balance)}` : "KES 0 (Fully paid)",
  ]);
  rows.push(["Payment Method", METHOD_LABEL[r.payment_method] || r.payment_method || "-"]);
  if (r.reference_number) rows.push(["Reference", r.reference_number]);
  rows.push(["Received By", r.cashier || "-"]);

  autoTable(doc, {
    startY: 39.5,
    margin: { left: marginX, right: marginX },
    pageBreak: "avoid",
    body: rows,
    theme: "grid",
    styles: {
      font: "helvetica",
      fontSize: 7.5,
      cellPadding: 1.3,
      lineColor: RC_BORDER,
      lineWidth: 0.2,
      textColor: RC_BLACK,
      overflow: "ellipsize",
    },
    columnStyles: {
      0: { fontStyle: "bold", cellWidth: 30, fillColor: RC_GREY },
      1: { cellWidth: "auto" },
    },
    didParseCell: (data) => {
      if (data.section === "body" && data.row.index === balanceRowIndex) {
        data.cell.styles.fontStyle = "bold";
        if (data.column.index === 1 && balance > 0) data.cell.styles.textColor = [185, 28, 28];
      }
    },
  });

  // ================================================================
  // BOTTOM BLOCK pinned from page bottom: QR + stamp -> signatures -> footer
  // ================================================================
  const footerLineY = pageHeight - 15;
  const sigY = footerLineY - 12;
  const qrSize = 28;
  const qrX = marginX;
  const qrY = sigY - qrSize - 10;

  if (base64Qr) {
    doc.addImage(base64Qr, "PNG", qrX, qrY, qrSize, qrSize);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6);
    doc.setTextColor(110, 110, 110);
    doc.text("Scan to verify this receipt", qrX + qrSize / 2, qrY + qrSize + 3, { align: "center" });
  } else {
    doc.setDrawColor(...RC_BORDER);
    doc.setLineWidth(0.2);
    doc.rect(qrX, qrY, qrSize, qrSize);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6);
    doc.setTextColor(110, 110, 110);
    doc.text("Verification QR", qrX + qrSize / 2, qrY + qrSize / 2 - 1, { align: "center" });
    doc.text("unavailable", qrX + qrSize / 2, qrY + qrSize / 2 + 3, { align: "center" });
  }

  // Official stamp box
  const stampX = qrX + qrSize + 5;
  const stampWidth = pageWidth - stampX - marginX;
  doc.setDrawColor(...RC_BLACK);
  doc.setLineWidth(0.25);
  doc.rect(stampX, qrY, stampWidth, qrSize);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7);
  doc.setTextColor(...RC_BLACK);
  doc.text("Official Clinic Stamp", stampX + stampWidth / 2, qrY + 5, { align: "center" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6);
  doc.setTextColor(120, 120, 120);
  doc.text("(Stamp here)", stampX + stampWidth / 2, qrY + qrSize / 2 + 2, { align: "center" });

  // Signature lines
  doc.setDrawColor(...RC_BLACK);
  doc.setLineWidth(0.25);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7);
  doc.setTextColor(...RC_BLACK);
  doc.text("Cashier's Signature:", marginX, sigY);
  doc.line(marginX, sigY + 6, pageWidth / 2 - 3, sigY + 6);
  doc.text("Patient's Signature:", pageWidth / 2 + 3, sigY);
  doc.line(pageWidth / 2 + 3, sigY + 6, pageWidth - marginX, sigY + 6);

  // Footer
  doc.setDrawColor(...RC_BLACK);
  doc.setLineWidth(0.15);
  doc.line(marginX, footerLineY, pageWidth - marginX, footerLineY);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(6);
  doc.setTextColor(...RC_BLACK);
  doc.text(`© ${year} ${CLINIC.footerName}. All rights reserved.`, marginX, footerLineY + 4);

  if (CLINIC.poweredBy) {
    doc.setFont("helvetica", "italic");
    doc.setFontSize(5.5);
    doc.setTextColor(90, 90, 90);
    doc.text(CLINIC.poweredBy, pageWidth - marginX, footerLineY + 4, { align: "right" });
  }

  doc.setFont("helvetica", "normal");
  doc.setFontSize(5.2);
  doc.setTextColor(90, 90, 90);
  doc.text("This is an official payment receipt. Duplication is prohibited.", marginX, footerLineY + 7.5);

  return doc;
}

// Prints the exact same PDF the download button produces
// (hidden iframe, falls back to opening the PDF in a new tab)
async function printReceiptPdf(r) {
  const doc = await buildReceiptPdf(r);
  const blobUrl = URL.createObjectURL(doc.output("blob"));

  const iframe = document.createElement("iframe");
  Object.assign(iframe.style, {
    position: "fixed",
    right: "0",
    bottom: "0",
    width: "1px",
    height: "1px",
    border: "0",
    opacity: "0",
    pointerEvents: "none",
  });
  iframe.src = blobUrl;

  const cleanup = () =>
    setTimeout(() => {
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
      URL.revokeObjectURL(blobUrl);
    }, 60000);

  iframe.onload = () => {
    setTimeout(() => {
      try {
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
      } catch {
        window.open(blobUrl, "_blank");
      } finally {
        cleanup();
      }
    }, 300);
  };

  document.body.appendChild(iframe);
}

export default function ReceiptModal({ paymentId, show, onClose }) {
  const [receipt, setReceipt] = useState(null);
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [qrFailed, setQrFailed] = useState(false);

  useEffect(() => {
    if (show && paymentId) {
      loadReceipt();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show, paymentId]);

  const loadReceipt = async () => {
    setLoading(true);
    setReceipt(null);
    setQrFailed(false);
    try {
      const data = await getReceipt(paymentId);
      setReceipt(data);
    } catch (err) {
      toast.error(err.message || "Failed to load receipt");
      onClose();
    } finally {
      setLoading(false);
    }
  };

  const handlePrint = async () => {
    if (!receipt || printing) return;
    setPrinting(true);
    try {
      await printReceiptPdf(receipt);
    } catch (err) {
      console.error(err);
      toast.error("Could not prepare the receipt for printing");
    } finally {
      setPrinting(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (!receipt) return;
    setDownloading(true);
    try {
      const doc = await buildReceiptPdf(receipt);
      doc.save(`Receipt_${receipt.receipt_number}.pdf`);
    } catch (err) {
      console.error(err);
      toast.error("Failed to generate PDF.");
    } finally {
      setDownloading(false);
    }
  };

  return (
    <Modal
      show={show}
      onClose={onClose}
      title="Payment Receipt"
      size="modal-md"
      footer={
        !loading && receipt ? (
          <>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Close
            </button>
            <button type="button" className="btn btn-outline-primary" onClick={handlePrint} disabled={printing}>
              {printing ? (
                <span className="spinner-border spinner-border-sm  me-1" role="status" />
              ) : (
                <i className="bi bi-printer  me-1"></i>
              )}
              Print
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleDownloadPdf}
              disabled={downloading}
            >
              {downloading ? (
                <span className="spinner-border spinner-border-sm  me-1" role="status" />
              ) : (
                <i className="bi bi-download  me-1"></i>
              )}
              Download PDF
            </button>
          </>
        ) : null
      }
    >
      {loading ? (
        <LoadingSpinner />
      ) : receipt ? (
        <>
          <style>{`
            .receipt-preview {
              font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
              color: #1f2937;
            }
            .receipt-preview .receipt-doc {
              border: 1px solid #e5e7eb;
              border-radius: 8px;
              overflow: hidden;
              background: #ffffff;
            }
            .receipt-preview .receipt-doc__header {
              display: flex;
              justify-content: space-between;
              align-items: flex-start;
              gap: 16px;
              padding: 24px 24px 18px;
            }
            .receipt-preview .receipt-doc__brand {
              display: flex;
              align-items: center;
              gap: 12px;
            }
            .receipt-preview .receipt-doc__logo {
              width: 58px;
              height: 58px;
              border-radius: 2px;
              display: flex;
              align-items: center;
              justify-content: center;
              flex-shrink: 0;
              overflow: hidden;
              padding: 4px;
            }
            .receipt-preview .receipt-doc__logo img {
              width: 100%;
              height: 100%;
              object-fit: contain;
            }
            .receipt-preview .receipt-doc__hospital-name {
              font-size: 18px;
              font-weight: 600;
              color: #111827;
              line-height: 1.3;
            }
            .receipt-preview .receipt-doc__hospital-tag {
              font-size: 10px;
              color: #6b7280;
              margin-top: 2px;
              letter-spacing: 0.5px;
              text-transform: uppercase;
              font-weight: 500;
            }
            .receipt-preview .receipt-doc__meta {
              text-align: right;
              flex-shrink: 0;
              margin-left: auto;
            }
            .receipt-preview .receipt-doc__meta-row {
              display: flex;
              justify-content: flex-end;
              align-items: baseline;
              gap: 12px;
              font-size: 12px;
              padding: 2px 0;
              white-space: nowrap;
            }
            .receipt-preview .receipt-doc__meta-row span:first-child {
              color: #6b7280;
              font-weight: 400;
            }
            .receipt-preview .receipt-doc__meta-row span:last-child {
              font-weight: 600;
              font-variant-numeric: tabular-nums;
              color: #111827;
            }
            .receipt-preview .receipt-doc__parties {
              display: flex;
              border-top: 1px solid #e5e7eb;
              border-bottom: 1px solid #e5e7eb;
              background: #fafafa;
            }
            .receipt-preview .receipt-doc__party {
              flex: 1;
              padding: 14px 24px;
            }
            .receipt-preview .receipt-doc__party + .receipt-doc__party {
              border-left: 1px solid #e5e7eb;
            }
            .receipt-preview .receipt-doc__party-label {
              font-size: 10px;
              text-transform: uppercase;
              letter-spacing: 0.7px;
              color: #6b7280;
              font-weight: 600;
              display: block;
              margin-bottom: 4px;
            }
            .receipt-preview .receipt-doc__party-name {
              font-size: 14px;
              font-weight: 500;
              line-height: 1.4;
              color: #111827;
            }
            .receipt-preview .receipt-doc__party-sub {
              font-size: 11.5px;
              color: #6b7280;
              margin-top: 2px;
            }
            .receipt-preview .receipt-doc__table {
              width: 100%;
              border-collapse: collapse;
            }
            .receipt-preview .receipt-doc__table thead th {
              background: #f9fafb;
              color: #6b7280;
              font-size: 10px;
              font-weight: 600;
              text-transform: uppercase;
              letter-spacing: 0.5px;
              text-align: left;
              padding: 10px 24px;
              border-bottom: 1px solid #e5e7eb;
            }
            .receipt-preview .receipt-doc__table thead th.text-right {
              text-align: right;
            }
            .receipt-preview .receipt-doc__table tbody td {
              font-size: 13px;
              padding: 12px 24px;
              border-bottom: 1px solid #f3f4f6;
              vertical-align: middle;
              color: #111827;
            }
            .receipt-preview .receipt-doc__table tbody td.text-right {
              text-align: right;
              font-variant-numeric: tabular-nums;
              font-weight: 500;
            }
            .receipt-preview .receipt-doc__method {
              display: inline-block;
              background: #f3f4f6;
              color: #374151;
              padding: 3px 12px;
              border-radius: 12px;
              font-size: 11px;
              font-weight: 500;
            }
            .receipt-preview .receipt-doc__totals {
              padding: 6px 24px 18px;
            }
            .receipt-preview .receipt-doc__totals-row {
              display: flex;
              justify-content: space-between;
              align-items: baseline;
              font-size: 13px;
              padding: 6px 0;
              border-bottom: 1px solid #f3f4f6;
            }
            .receipt-preview .receipt-doc__totals-row span:first-child {
              color: #6b7280;
            }
            .receipt-preview .receipt-doc__totals-row span:last-child {
              font-variant-numeric: tabular-nums;
              font-weight: 500;
            }
            .receipt-preview .receipt-doc__totals-row--main {
              font-size: 16px;
              font-weight: 700;
              color: #111827;
              border-bottom: 2px solid #111827;
              padding: 10px 0 8px;
              margin-top: 4px;
            }
            .receipt-preview .receipt-doc__totals-row--main span:first-child {
              color: #111827;
            }
            .receipt-preview .receipt-doc__totals-row--main span:last-child {
              font-weight: 700;
            }
            .receipt-preview .receipt-doc__verify {
              display: flex;
              align-items: center;
              justify-content: center;
              gap: 30px;
              padding: 20px 24px;
              border-top: 1px solid #e5e7eb;
            }
            .receipt-preview .receipt-doc__qr {
              text-align: center;
            }
            .receipt-preview .receipt-doc__qr img {
              width: 120px;
              height: 120px;
              display: block;
              border-radius: 4px;
            }
            .receipt-preview .receipt-doc__qr-missing {
              width: 120px;
              height: 120px;
              border: 1.5px dashed #d1d5db;
              border-radius: 6px;
              display: flex;
              align-items: center;
              justify-content: center;
              font-size: 10px;
              color: #9ca3af;
              text-align: center;
              padding: 8px;
            }
            .receipt-preview .receipt-doc__qr-caption {
              font-size: 10px;
              color: #6b7280;
              margin-top: 6px;
              letter-spacing: 0.3px;
            }
            .receipt-preview .receipt-doc__stamp-box {
              width: 120px;
              height: 120px;
              border: 1.5px dashed #d1d5db;
              border-radius: 6px;
              display: flex;
              align-items: center;
              justify-content: center;
              text-align: center;
              font-size: 11px;
              color: #9ca3af;
              padding: 8px;
            }
            .receipt-preview .receipt-doc__note {
              font-size: 10.5px;
              color: #6b7280;
              text-align: center;
              line-height: 1.6;
              padding: 14px 28px 18px;
              border-top: 1px solid #f3f4f6;
            }
            .receipt-preview .receipt-doc__footer {
              text-align: center;
              font-size: 12px;
              font-weight: 600;
              color: #6b7280;
              padding: 12px;
              border-top: 1px solid #e5e7eb;
              letter-spacing: 0.3px;
            }
            .receipt-preview .cell-mono {
              font-family: 'SF Mono', 'Courier New', monospace;
              font-variant-numeric: tabular-nums;
            }
            .receipt-preview .fw-semibold { font-weight: 600; }
            .receipt-preview .text-danger { color: #dc2626; }
            .receipt-preview .text-success { color: #16a34a; }
          `}</style>

          <div className="receipt-preview" style={{ maxWidth: 480, margin: "0 auto" }}>
            <div className="receipt-doc">
              <div className="receipt-doc__header">
                <div className="receipt-doc__brand">
                  <div className="receipt-doc__logo">
                    <img
                      src={medicoreLogo}
                      alt="Medicore logo"
                    />
                  </div>
                  <div>
                    <div className="receipt-doc__hospital-name">{receipt.hospital_name}</div>
                    <div className="receipt-doc__hospital-tag">Official Payment Receipt</div>
                  </div>
                </div>

                <div className="receipt-doc__meta">
                  <div className="receipt-doc__meta-row">
                    <span>Receipt No.</span>
                    <span className="cell-mono">{receipt.receipt_number}</span>
                  </div>
                  <div className="receipt-doc__meta-row">
                    <span>Date</span>
                    <span>{formatDateTime(receipt.paid_at)}</span>
                  </div>
                  {receipt.visit_number && (
                    <div className="receipt-doc__meta-row">
                      <span>Visit No.</span>
                      <span className="cell-mono">{receipt.visit_number}</span>
                    </div>
                  )}
                </div>
              </div>

              <div className="receipt-doc__parties">
                <div className="receipt-doc__party">
                  <span className="receipt-doc__party-label">Patient</span>
                  <div className="receipt-doc__party-name">{receipt.patient_name}</div>
                </div>
                <div className="receipt-doc__party">
                  <span className="receipt-doc__party-label">Received By</span>
                  <div className="receipt-doc__party-name">{receipt.cashier || "—"}</div>
                </div>
              </div>

              <table className="receipt-doc__table">
                <thead>
                  <tr>
                    <th>Description</th>
                    <th>Method</th>
                    {receipt.reference_number && <th>Reference</th>}
                    <th className="text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>
                      Payment received{receipt.invoice_number ? ` — Invoice ${receipt.invoice_number}` : ""}
                    </td>
                    <td>
                      <span className="receipt-doc__method">{receipt.payment_method}</span>
                    </td>
                    {receipt.reference_number && (
                      <td className="cell-mono">{receipt.reference_number}</td>
                    )}
                    <td className="text-right fw-semibold">{formatCurrency(receipt.amount_paid)}</td>
                  </tr>
                </tbody>
              </table>

              <div className="receipt-doc__totals">
                <div className="receipt-doc__totals-row receipt-doc__totals-row--main">
                  <span>Amount Paid</span>
                  <span>{formatCurrency(receipt.amount_paid)}</span>
                </div>
                <div className="receipt-doc__totals-row">
                  <span>Balance Remaining</span>
                  <span className={Number(receipt.invoice_balance) > 0 ? "text-danger fw-semibold" : "text-success"}>
                    {formatCurrency(receipt.invoice_balance)}
                  </span>
                </div>
              </div>

              <div className="receipt-doc__verify">
                <div className="receipt-doc__qr">
                  {receipt.qr_code_url && !qrFailed ? (
                    <img
                      src={receipt.qr_code_url}
                      alt="Receipt QR Code"
                      crossOrigin="anonymous"
                      onError={() => setQrFailed(true)}
                    />
                  ) : (
                    <div className="receipt-doc__qr-missing">QR code unavailable</div>
                  )}
                  <div className="receipt-doc__qr-caption">Scan to verify this receipt</div>
                </div>
                <div className="receipt-doc__stamp-box">Official Stamp / Signature</div>
              </div>

              <div className="receipt-doc__note">
                This is an automated receipt generated by the {receipt.hospital_name} Hospital Management
                Information System (HMIS). No handwritten signature is required for validity — authenticity
                can be verified by scanning the QR code above.
              </div>

              <div className="receipt-doc__footer">Thank you for choosing {receipt.hospital_name}</div>
            </div>
          </div>
        </>
      ) : (
        <div className="text-muted text-center py-4">Receipt not found.</div>
      )}
    </Modal>
  );
}