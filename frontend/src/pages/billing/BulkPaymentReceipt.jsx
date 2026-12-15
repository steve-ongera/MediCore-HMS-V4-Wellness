import { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { toast } from "../../context/ToastContext";
import { getBulkPaymentReceipt } from "../../services/api";
import { formatCurrency, formatDateTime } from "../../utils/formatters";
import medicoreLogo from "../../assets/logo.png";
// To use a different image on the right, import it here, e.g.:
// import clinicLogo from "../../assets/clinic-logo.png";

// ---------------------------------------------------------------------------
// RECEIPT PDF — EDIT THESE: clinic details shown on the receipt header/footer
// ---------------------------------------------------------------------------
const CLINIC = {
  name: "WELLNESS MEDICAL CLINIC",
  subtitle: "(Kwa Dr. Gordon)", // shown under the clinic name ("" to hide)
  addressLine1: "P.O BOX 80700, MOMBASA", // <-- your P.O. Box + address
  addressLine2: "Tel:+254 712 109 615  |  Email: gordon21owens@yahoo.com", // <-- phone + email
  motto: "YOUR HEALTH, OUR PRIORITY", // <-- motto ("" to hide)
  footerName: "Wellness Medical Clinic",
  poweredBy: "Powered by Medicore (www.medicore.com)", // ("" to hide)
};

// PDF header logos: one at the far left, one at the far right.
// Both use the same image for now. Point `right` at a second import to change it.
const RC_LOGOS = {
  left: medicoreLogo,
  right: medicoreLogo, // e.g. clinicLogo
};

const RC_NAVY = [31, 56, 100];
const RC_GREY = [242, 242, 242];
const RC_BORDER = [166, 166, 166];
const RC_BLACK = [0, 0, 0];

const METHOD_LABEL = { CASH: "Cash", MPESA: "M-Pesa", CARD: "Card", INSURANCE: "Insurance" };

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

export default function BulkPaymentReceipt() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [receipt, setReceipt] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    load();
  }, [id]);

  const load = async () => {
    setLoading(true);
    try {
      const data = await getBulkPaymentReceipt(id);
      setReceipt(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  /**
   * Generates the A5 receipt PDF (jsPDF + jspdf-autotable) in the clinic format:
   * header, title, info table, invoices table, total, QR + stamp, signatures, footer.
   *
   * STRICTLY ONE PAGE: the receipt is first drawn at normal size. If that spills
   * onto a second page, it is redrawn at progressively smaller scale (fonts,
   * spacing, cell padding, header, QR / stamp / signature block) until it fits
   * on a single page.
   */
  const generatePdf = async () => {
    if (!receipt) return null;

    // ---------- 1. Load async assets ONCE ----------
    const [base64LogoLeft, base64LogoRight, base64Qr] = await Promise.all([
      getImageBase64(RC_LOGOS.left),
      getImageBase64(RC_LOGOS.right),
      getImageBase64(receipt.qr_code_url),
    ]);

    const year = new Date().getFullYear();
    const lines = receipt.lines || [];
    const methodLabel = METHOD_LABEL[receipt.method] || receipt.method || "N/A";

    // ---------- 2. Render function (pure drawing, sync) ----------
    // s = 1 is the normal size. Smaller s = tighter spacing + smaller text.
    const render = (s) => {
      const f = s >= 1 ? 1 : 0.65 + 0.35 * s; // font scale (shrinks slower than spacing)
      const hs = s >= 1 ? 1 : 0.6 + 0.4 * s; // header scale
      const bs = Math.max(s, 0.5); // bottom-block (QR / stamp / signatures) scale
      const F = (n) => n * f;
      const G = (n) => n * s;
      const pad = (base) => Math.max(0.4, base * s);

      const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a5" });
      const pageWidth = doc.internal.pageSize.getWidth(); // 148
      const pageHeight = doc.internal.pageSize.getHeight(); // 210
      const marginX = s >= 1 ? 10 : 6 + 4 * s;

      // --- Header: logo at the far LEFT, logo at the far RIGHT,
      //     clinic details centred between them ---
      const LOGO_TOP = 6 * hs;
      const LOGO_MAX_H = 13 * hs;
      const LOGO_MAX_W = 22 * hs; // kept narrow so the centred text never runs under a logo

      const drawLogo = (base64, side) => {
        if (!base64) return;
        const props = doc.getImageProperties(base64);
        const ratio = props.width / props.height || 1;
        let drawW = LOGO_MAX_H * ratio;
        let drawH = LOGO_MAX_H;
        if (drawW > LOGO_MAX_W) {
          drawW = LOGO_MAX_W;
          drawH = drawW / ratio;
        }
        const x = side === "left" ? marginX : pageWidth - marginX - drawW;
        const yPos = LOGO_TOP + (LOGO_MAX_H - drawH) / 2; // vertically centre each logo
        doc.addImage(base64, "PNG", x, yPos, drawW, drawH);
      };

      drawLogo(base64LogoLeft, "left");
      drawLogo(base64LogoRight, "right");

      doc.setFont("helvetica", "bold");
      doc.setFontSize(F(13));
      doc.setTextColor(...RC_NAVY);
      doc.text(CLINIC.name, pageWidth / 2, 11 * hs, { align: "center" });

      if (CLINIC.subtitle) {
        doc.setFont("helvetica", "bold");
        doc.setFontSize(F(7.5));
        doc.setTextColor(...RC_NAVY);
        doc.text(CLINIC.subtitle, pageWidth / 2, 15 * hs, { align: "center" });
      }

      doc.setFont("helvetica", "normal");
      doc.setFontSize(F(6.5));
      doc.setTextColor(...RC_BLACK);
      doc.text(CLINIC.addressLine1, pageWidth / 2, 18.5 * hs, { align: "center" });
      doc.text(CLINIC.addressLine2, pageWidth / 2, 21.5 * hs, { align: "center" });

      if (CLINIC.motto) {
        doc.setFont("helvetica", "italic");
        doc.setFontSize(F(6.5));
        doc.setTextColor(110, 110, 110);
        doc.text(CLINIC.motto, pageWidth / 2, 24.5 * hs, { align: "center" });
      }

      doc.setDrawColor(...RC_NAVY);
      doc.setLineWidth(0.6);
      doc.line(marginX, 26.8 * hs, pageWidth - marginX, 26.8 * hs);

      // --- Title (generated date sits on the right of the title row) ---
      doc.setFont("helvetica", "bold");
      doc.setFontSize(F(9.5));
      doc.setTextColor(...RC_NAVY);
      doc.text("COMBINED PAYMENT RECEIPT", pageWidth / 2, 31.5 * hs, { align: "center" });

      doc.setFont("helvetica", "normal");
      doc.setFontSize(F(5.5));
      doc.setTextColor(110, 110, 110);
      doc.text(
        `Generated ${new Date().toLocaleDateString("en-KE", { year: "numeric", month: "long", day: "numeric" })}`,
        pageWidth - marginX,
        31.5 * hs,
        { align: "right" }
      );

      // --- Receipt no + date ---
      doc.setFont("helvetica", "normal");
      doc.setFontSize(F(7.5));
      doc.setTextColor(...RC_BLACK);
      doc.text(`Receipt No: ${receipt.receipt_number || "N/A"}`, marginX, 36.5 * hs);
      doc.text(`Date: ${new Date(receipt.paid_at).toLocaleString("en-KE")}`, pageWidth - marginX, 36.5 * hs, {
        align: "right",
      });

      // --- Bottom block geometry (pinned from the page bottom, scales with bs) ---
      const footerLineY = pageHeight - 15;
      const sigY = footerLineY - 12 * bs;
      const qrSize = 28 * bs;
      const qrX = marginX;
      const qrY = sigY - qrSize - 10 * bs;

      // --- Info table ---
      autoTable(doc, {
        startY: 39.5 * hs,
        margin: { left: marginX, right: marginX },
        pageBreak: "avoid",
        body: [
          ["Patient", receipt.patient_name || "N/A"],
          ["Hospital No", receipt.hospital_number || "N/A"],
          ["Payment Method", methodLabel],
          ["Reference", receipt.reference_number || "-"],
          ["Invoices Covered", `${lines.length} invoice(s)`],
          ["Received By", receipt.cashier_name || "N/A"],
        ],
        theme: "grid",
        styles: {
          font: "helvetica",
          fontSize: F(7.5),
          cellPadding: pad(1.3),
          lineColor: RC_BORDER,
          lineWidth: 0.2,
          textColor: RC_BLACK,
          overflow: "ellipsize",
        },
        columnStyles: {
          0: { fontStyle: "bold", cellWidth: 30, fillColor: RC_GREY },
          1: { cellWidth: "auto" },
        },
      });

      // --- Invoices table ---
      // Bottom margin keeps the table (and the total row below it) clear of the
      // QR / stamp / signature block, so overflowing rows are what trigger a shrink.
      autoTable(doc, {
        startY: doc.lastAutoTable.finalY + G(3),
        margin: {
          top: 14,
          left: marginX,
          right: marginX,
          bottom: pageHeight - qrY + G(12),
        },
        head: [["Invoice #", "Service", "Type", "Receipt #", "Amount Paid"]],
        body: lines.map((line) => [
          line.invoice_number || "-",
          line.invoice_description || "-",
          line.invoice_source_type || "-",
          line.receipt_number || "-",
          formatCurrency(line.amount_applied),
        ]),
        theme: "grid",
        styles: {
          font: "helvetica",
          fontSize: F(6.8),
          cellPadding: pad(1),
          overflow: "linebreak",
          textColor: RC_BLACK,
          lineColor: [191, 191, 191],
          lineWidth: 0.2,
          valign: "middle",
        },
        headStyles: { fillColor: RC_NAVY, textColor: [255, 255, 255], fontStyle: "bold", lineColor: RC_NAVY },
        alternateRowStyles: { fillColor: RC_GREY },
        columnStyles: {
          0: { cellWidth: 24 },
          1: { cellWidth: "auto" },
          2: { cellWidth: 20 },
          3: { cellWidth: 26 },
          4: { cellWidth: 22, halign: "right", fontStyle: "bold" },
        },
      });

      // --- Total paid ---
      autoTable(doc, {
        startY: doc.lastAutoTable.finalY + G(3),
        margin: { left: pageWidth / 2, right: marginX },
        pageBreak: "avoid",
        body: [["Total Paid", formatCurrency(receipt.total_amount)]],
        theme: "grid",
        styles: {
          font: "helvetica",
          fontSize: F(8.5),
          cellPadding: pad(1.3),
          lineColor: RC_BORDER,
          lineWidth: 0.2,
          textColor: RC_BLACK,
          fontStyle: "bold",
        },
        columnStyles: {
          0: { fillColor: RC_GREY, cellWidth: 26 },
          1: { halign: "right" },
        },
      });

      // ================================================================
      // BOTTOM BLOCK: QR + stamp -> signatures
      // If the tables reach into it, it moves to a 2nd page (which makes this
      // attempt fail the one-page check and triggers a tighter scale).
      // ================================================================
      if (doc.lastAutoTable.finalY > qrY - G(3)) {
        doc.addPage();
      }

      if (base64Qr) {
        doc.addImage(base64Qr, "PNG", qrX, qrY, qrSize, qrSize);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(F(6));
        doc.setTextColor(110, 110, 110);
        doc.text("Scan to verify this receipt", qrX + qrSize / 2, qrY + qrSize + 3, { align: "center" });
      } else {
        doc.setDrawColor(...RC_BORDER);
        doc.setLineWidth(0.2);
        doc.rect(qrX, qrY, qrSize, qrSize);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(F(6));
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
      doc.setFontSize(F(7));
      doc.setTextColor(...RC_BLACK);
      doc.text("Official Clinic Stamp", stampX + stampWidth / 2, qrY + 5 * bs, { align: "center" });
      doc.setFont("helvetica", "normal");
      doc.setFontSize(F(6));
      doc.setTextColor(120, 120, 120);
      doc.text("(Stamp here)", stampX + stampWidth / 2, qrY + qrSize / 2 + 2, { align: "center" });

      // Signature lines
      doc.setDrawColor(...RC_BLACK);
      doc.setLineWidth(0.25);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(F(7));
      doc.setTextColor(...RC_BLACK);
      doc.text("Cashier's Signature:", marginX, sigY);
      doc.line(marginX, sigY + 6 * bs, pageWidth / 2 - 3, sigY + 6 * bs);
      doc.text("Patient's Signature:", pageWidth / 2 + 3, sigY);
      doc.line(pageWidth / 2 + 3, sigY + 6 * bs, pageWidth - marginX, sigY + 6 * bs);

      // ---- FOOTER on every page (fixed size) ----
      const totalPages = doc.internal.getNumberOfPages();
      for (let p = 1; p <= totalPages; p++) {
        doc.setPage(p);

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

        if (totalPages > 1) {
          doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, footerLineY + 7.5, { align: "right" });
        }
      }

      return doc;
    };

    // ---------- 3. Strict one-page fit ----------
    let best = render(1);
    let bestPages = best.internal.getNumberOfPages();

    if (bestPages > 1) {
      // Try progressively tighter scales; stop at the first single-page result
      for (let s = 0.95; s >= 0.2; s -= 0.05) {
        const candidate = render(s);
        const pages = candidate.internal.getNumberOfPages();
        if (pages < bestPages) {
          best = candidate;
          bestPages = pages;
        }
        if (pages === 1) break;
      }
    }

    return best;
  };

  const handlePrint = async () => {
    try {
      const doc = await generatePdf();
      if (!doc) return;
      doc.autoPrint();
      const blobUrl = doc.output("bloburl");
      window.open(blobUrl, "_blank");
    } catch (err) {
      console.error("Print error:", err);
      toast.error("Failed to prepare receipt for printing.");
    }
  };

  const handleDownloadPdf = async () => {
    setDownloading(true);
    try {
      const doc = await generatePdf();
      if (doc) {
        doc.save(`Receipt_${receipt.receipt_number || "Bulk_Payment"}.pdf`);
      }
    } catch (err) {
      console.error("PDF generation error:", err);
      toast.error("Failed to generate PDF.");
    } finally {
      setDownloading(false);
    }
  };

  if (loading) {
    return (
      <div className="loading-screen">
        <div className="spinner spinner-lg"></div>
        <span className="loading-screen__label">Loading receipt...</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="card" style={{ padding: "var(--space-6)", textAlign: "center" }}>
        <div className="text-danger font-semibold">Error loading receipt</div>
        <p className="text-sm text-muted" style={{ marginTop: "var(--space-2)" }}>{error}</p>
        <button className="btn btn-primary mt-4" onClick={load}>
          <i className="bi bi-arrow-clockwise me-1"></i> Retry
        </button>
      </div>
    );
  }

  if (!receipt) return null;

  return (
    <>
      <div className="page-header" id="print-header">
        <div>
          <div className="page-eyebrow">Billing</div>
          <h1 className="page-title">Combined Receipt</h1>
          <p className="page-subtitle">{receipt.receipt_number}</p>
        </div>
        <div className="page-header__actions">
          <button className="btn btn-secondary" onClick={() => navigate("/billing/bulk-payment")}>
            <i className="bi bi-arrow-left me-1"></i> Back
          </button>
          <button className="btn btn-outline-primary" onClick={handlePrint}>
            <i className="bi bi-printer me-1"></i> Print
          </button>
          <button className="btn btn-primary" onClick={handleDownloadPdf} disabled={downloading}>
            {downloading ? (
              <span className="spinner-border spinner-border-sm me-1" role="status" />
            ) : (
              <i className="bi bi-download me-1"></i>
            )}
            Download PDF
          </button>
        </div>
      </div>

      <div className="receipt-container" id="receipt-content">
        <div className="card" style={{ marginBottom: "var(--space-6)" }}>
          <div className="card-body">
            <div className="patient-header">
              <div className="avatar avatar-lg">
                <i className="bi bi-receipt fs-2xl"></i>
              </div>
              <div className="patient-header__meta">
                <div className="patient-header__name">{receipt.patient_name}</div>
                <div className="patient-header__sub">
                  <span className="patient-header__id">
                    <i className="bi bi-hash me-1"></i> {receipt.hospital_number}
                  </span>
                  <span>•</span>
                  <span>{receipt.receipt_number}</span>
                </div>
              </div>
              <div className="patient-header__actions">
                <span className="text-sm font-bold">{formatCurrency(receipt.total_amount)}</span>
              </div>
            </div>

            <div className="info-grid">
              <div className="info-item">
                <div className="info-item__label">Total Paid</div>
                <div className="info-item__value font-bold">{formatCurrency(receipt.total_amount)}</div>
              </div>
              <div className="info-item">
                <div className="info-item__label">Method</div>
                <div className="info-item__value">
                  {receipt.method}
                  {receipt.reference_number && (
                    <div className="text-2xs text-tertiary">Ref: {receipt.reference_number}</div>
                  )}
                </div>
              </div>
              <div className="info-item">
                <div className="info-item__label">Cashier</div>
                <div className="info-item__value">{receipt.cashier_name}</div>
              </div>
              <div className="info-item">
                <div className="info-item__label">Date</div>
                <div className="info-item__value">{formatDateTime(receipt.paid_at)}</div>
              </div>
            </div>
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <div className="flex items-center gap-3 flex-wrap">
              <i className="bi bi-list-ul me-1"></i>
              <h5 className="card-title" style={{ marginBottom: 0 }}>Invoices Covered</h5>
            </div>
            <div>
              <span className="text-tertiary text-sm">
                {receipt.lines.length} invoice{receipt.lines.length !== 1 ? "s" : ""}
              </span>
            </div>
          </div>
          <div className="card-body p-0">
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Invoice #</th>
                    <th>Service</th>
                    <th>Type</th>
                    <th className="cell-numeric">Amount Paid</th>
                    <th>Individual Receipt #</th>
                  </tr>
                </thead>
                <tbody>
                  {receipt.lines.map((line) => (
                    <tr key={line.id}>
                      <td className="cell-mono">{line.invoice_number}</td>
                      <td>{line.invoice_description}</td>
                      <td>
                        <span className="tag">{line.invoice_source_type}</span>
                      </td>
                      <td className="cell-numeric">{formatCurrency(line.amount_applied)}</td>
                      <td className="cell-mono">{line.receipt_number}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          {receipt.lines.length > 0 && (
            <div className="card-footer" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span className="text-tertiary text-sm">
                Showing {receipt.lines.length} invoice{receipt.lines.length !== 1 ? "s" : ""}
              </span>
              
              {receipt.qr_code_url && (
                <div style={{ textAlign: "center" }}>
                  <img src={receipt.qr_code_url} alt="Receipt verification QR code" style={{ width: "80px", height: "80px" }} />
                  <p style={{ fontSize: "0.75em", margin: 0 }}>Scan to verify</p>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
}