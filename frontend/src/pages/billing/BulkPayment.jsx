import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import QRCode from "qrcode"; // npm install qrcode
import { toast } from "../../context/ToastContext";
import {
  getPatients,
  getMe, // used to put the logged-in staff member's name on the bill
  getOutstandingInvoicesForPatient,
  createBulkPayment,
  getBulkPayments,
  amendBulkPayment,
  adjustInvoiceAmount,
  cancelInvoice,
  addInvoiceCharge,
} from "../../services/api";
import PatientSearch from "../../components/PatientSearch";
import Modal from "../../components/Modal";
import { formatCurrency, formatDate } from "../../utils/formatters";
import medicoreLogo from "../../assets/logo.png";
// To use a different image on the right, import it here, e.g.:
// import clinicLogo from "../../assets/clinic-logo.png";

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Types a manually added charge can be billed under.
const CHARGE_TYPES = [
  { value: "PROCEDURE", label: "Procedure" },
  { value: "CONSULTATION", label: "Consultation" },
  { value: "LAB", label: "Laboratory" },
  { value: "RADIOLOGY", label: "Radiology" },
  { value: "PHARMACY", label: "Pharmacy" },
  { value: "INPATIENT", label: "Inpatient" },
  { value: "EMERGENCY", label: "Emergency" },
  { value: "MCH", label: "Maternal & Child Health" },
];

// Max patients listed when the search box is empty (click-to-browse mode).
// Keep in sync with BROWSE_LIMIT in PatientSearch.jsx.
const BROWSE_LIMIT = 200;

// Deliberately branch-scoped — getPatients() hits the branch-scoped list
// action, and that's intentional here: a bulk payment can only ever settle
// invoices already raised at THIS branch, so there's no reason to search
// across branches the way patient registration or visit/admission search does.
//
// Two modes:
//   * typed text -> filters by name / phone / hospital number
//   * empty box  -> click-to-browse: the first BROWSE_LIMIT patients A-Z,
//                   which then narrow down as the cashier types.
const branchPatientSearch = async (query = "") => {
  const q = (query || "").trim();
  const data = await getPatients(
    q ? { search: q } : { ordering: "full_name", page_size: BROWSE_LIMIT }
  );
  return data.results ?? data;
};

// ---------------------------------------------------------------------------
// BILL PDF — clinic details (same as the receipt page; edit here if they change)
// ---------------------------------------------------------------------------
const CLINIC = {
  name: "WELLNESS MEDICAL CLINIC",
  subtitle: "(Kwa Dr. Gordon)", // shown under the clinic name ("" to hide)
  addressLine1: "P.O BOX 80700, MOMBASA",
  addressLine2: "Tel: +254 700 000 000  |  Email: gordon21owens@yahoo.com",
  motto: "YOUR HEALTH, OUR PRIORITY",
  footerName: "Wellness Medical Clinic",
  poweredBy: "Powered by Medicore (www.medicorehmis.com)",
};

// PDF header logos: one at the far left, one at the far right.
// Both use the same image for now. Point `right` at a second import to change it.
const BL_LOGOS = {
  left: medicoreLogo,
  right: medicoreLogo, // e.g. clinicLogo
};

const BL_NAVY = [31, 56, 100];
const BL_GREY = [242, 242, 242];
const BL_BORDER = [166, 166, 166];
const BL_BLACK = [0, 0, 0];

// Unique bill number, e.g. BILL-261025-7K3QX9 (random, not guessable)
const generateBillNumber = () => {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I
  const bytes = new Uint32Array(6);
  window.crypto.getRandomValues(bytes);
  const rand = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
  const d = new Date();
  const ymd = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  return `BILL-${ymd}-${rand}`;
};

// Short checksum over the bill's contents: if anyone edits the figures
// on a copy, the code no longer matches what the QR / records say.
const checksum = (str) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).toUpperCase().padStart(8, "0");
};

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

// "DOCTOR" -> "Doctor", "GROUP_ADMIN" -> "Group Admin"
const prettyRole = (r) =>
  (r || "")
    .toString()
    .toLowerCase()
    .split("_")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

// bill = { billNumber, issuedAt, verifyCode, patient, lines, total, downloadedBy }
// s    = scale factor (1 = normal, smaller = more compact)
const drawBill = (bill, s, imgs) => {
  const k = (n) => n * s; // scale helper for fonts / paddings / gaps

  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a5" });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 10;
  const year = new Date().getFullYear();

  // ---- Fixed positions of the bottom block (QR, stamp, signatures) ----
  // The QR/stamp block shrinks with the scale too, which frees room for rows.
  const footerLineY = pageHeight - 15;
  const sigY = footerLineY - 12;
  const qrSize = k(28);
  const qrX = marginX;
  const qrY = sigY - qrSize - Math.max(8, k(10));
  // Tables must stop above the bottom block, otherwise they flow to page 2.
  const tableBottomMargin = pageHeight - qrY + 3;

  // --- Header: logo far LEFT, logo far RIGHT, clinic details centred ---
  const LOGO_TOP = 6;
  const LOGO_MAX_H = 13;
  const LOGO_MAX_W = 22;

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
    const yPos = LOGO_TOP + (LOGO_MAX_H - drawH) / 2;
    doc.addImage(base64, "PNG", x, yPos, drawW, drawH);
  };

  drawLogo(imgs.left, "left");
  drawLogo(imgs.right, "right");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);
  doc.setTextColor(...BL_NAVY);
  doc.text(CLINIC.name, pageWidth / 2, 11, { align: "center" });

  if (CLINIC.subtitle) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    doc.setTextColor(...BL_NAVY);
    doc.text(CLINIC.subtitle, pageWidth / 2, 15, { align: "center" });
  }

  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.5);
  doc.setTextColor(...BL_BLACK);
  doc.text(CLINIC.addressLine1, pageWidth / 2, 18.5, { align: "center" });
  doc.text(CLINIC.addressLine2, pageWidth / 2, 21.5, { align: "center" });

  if (CLINIC.motto) {
    doc.setFont("helvetica", "italic");
    doc.setFontSize(6.5);
    doc.setTextColor(110, 110, 110);
    doc.text(CLINIC.motto, pageWidth / 2, 24.5, { align: "center" });
  }

  doc.setDrawColor(...BL_NAVY);
  doc.setLineWidth(0.6);
  doc.line(marginX, 26.8, pageWidth - marginX, 26.8);

  // --- Title ---
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9.5);
  doc.setTextColor(...BL_NAVY);
  doc.text("PATIENT BILL / STATEMENT OF ACCOUNT", pageWidth / 2, 31.5, { align: "center" });

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(...BL_BLACK);
  doc.text(`Bill No: ${bill.billNumber}`, marginX, 36.5);
  doc.text(`Date: ${bill.issuedAt.toLocaleString("en-KE")}`, pageWidth - marginX, 36.5, { align: "right" });

  // --- Patient info (includes who downloaded the bill) ---
  autoTable(doc, {
    startY: 39.5,
    margin: { left: marginX, right: marginX, bottom: tableBottomMargin },
    pageBreak: "avoid",
    body: [
      ["Patient", bill.patient.full_name || "N/A"],
      ["Hospital No", bill.patient.hospital_number || "N/A"],
      ["Phone", bill.patient.phone || "-"],
      ["Invoices Listed", `${bill.lines.length} invoice(s)`],
      ["Bill Downloaded By", bill.downloadedBy || "-"],
    ],
    theme: "grid",
    styles: {
      font: "helvetica",
      fontSize: k(7.5),
      cellPadding: k(1.3),
      lineColor: BL_BORDER,
      lineWidth: 0.2,
      textColor: BL_BLACK,
      overflow: "ellipsize",
    },
    columnStyles: {
      0: { fontStyle: "bold", cellWidth: 30, fillColor: BL_GREY },
      1: { cellWidth: "auto" },
    },
  });

  // --- Invoices table ---
  autoTable(doc, {
    startY: doc.lastAutoTable.finalY + k(3),
    margin: { top: 14, left: marginX, right: marginX, bottom: tableBottomMargin },
    head: [["Invoice #", "Service", "Type", "Date", "Balance"]],
    body: bill.lines.map((l) => [
      l.invoice_number || "-",
      l.description || "-",
      l.source_type || "-",
      l.created_at ? formatDate(l.created_at) : "-",
      formatCurrency(l.balance),
    ]),
    theme: "grid",
    styles: {
      font: "helvetica",
      fontSize: k(6.8),
      cellPadding: k(1),
      overflow: "linebreak",
      textColor: BL_BLACK,
      lineColor: [191, 191, 191],
      lineWidth: 0.2,
      valign: "middle",
    },
    headStyles: { fillColor: BL_NAVY, textColor: [255, 255, 255], fontStyle: "bold", lineColor: BL_NAVY },
    alternateRowStyles: { fillColor: BL_GREY },
    columnStyles: {
      0: { cellWidth: 24 },
      1: { cellWidth: "auto" },
      2: { cellWidth: 18 },
      3: { cellWidth: 22 },
      4: { cellWidth: 24, halign: "right", fontStyle: "bold" },
    },
  });

  // --- Total outstanding ---
  autoTable(doc, {
    startY: doc.lastAutoTable.finalY + k(3),
    margin: { left: pageWidth / 2 - 10, right: marginX, bottom: tableBottomMargin },
    pageBreak: "avoid",
    body: [["Total Outstanding", formatCurrency(bill.total)]],
    theme: "grid",
    styles: {
      font: "helvetica",
      fontSize: k(8.5),
      cellPadding: k(1.3),
      lineColor: BL_BORDER,
      lineWidth: 0.2,
      textColor: BL_BLACK,
      fontStyle: "bold",
    },
    columnStyles: { 0: { fillColor: BL_GREY, cellWidth: 34 }, 1: { halign: "right" } },
  });

  // --- Discount / waiver request (filled by hand by the approving officer) ---
  autoTable(doc, {
    startY: doc.lastAutoTable.finalY + k(4),
    margin: { left: marginX, right: marginX, bottom: tableBottomMargin },
    pageBreak: "avoid",
    head: [[{ content: "FOR OFFICIAL USE - DISCOUNT / WAIVER REQUEST", colSpan: 2 }]],
    body: [
      ["Discount approved (KES)", ""],
      ["Waiver approved (KES)", ""],
      ["Reason / Remarks", ""],
    ],
    theme: "grid",
    styles: {
      font: "helvetica",
      fontSize: k(7),
      cellPadding: k(2.2),
      lineColor: BL_BORDER,
      lineWidth: 0.2,
      textColor: BL_BLACK,
    },
    headStyles: { fillColor: BL_GREY, textColor: BL_NAVY, fontStyle: "bold", halign: "center" },
    columnStyles: { 0: { fontStyle: "bold", cellWidth: 38, fillColor: BL_GREY } },
  });

  // --- Bottom block: QR + stamp, signatures ---
  if (doc.lastAutoTable.finalY > qrY - 3) doc.addPage();

  doc.addImage(imgs.qr, "PNG", qrX, qrY, qrSize, qrSize);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6);
  doc.setTextColor(110, 110, 110);
  doc.text("Scan to view bill details", qrX + qrSize / 2, qrY + qrSize + 3, { align: "center" });
  doc.text(`Code: ${bill.verifyCode}`, qrX + qrSize / 2, qrY + qrSize + 6, { align: "center" });

  const stampX = qrX + qrSize + 5;
  const stampWidth = pageWidth - stampX - marginX;
  doc.setDrawColor(...BL_BLACK);
  doc.setLineWidth(0.25);
  doc.rect(stampX, qrY, stampWidth, qrSize);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7);
  doc.setTextColor(...BL_BLACK);
  doc.text("Official Clinic Stamp", stampX + stampWidth / 2, qrY + 5, { align: "center" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6);
  doc.setTextColor(120, 120, 120);
  doc.text("(Stamp here)", stampX + stampWidth / 2, qrY + qrSize / 2 + 2, { align: "center" });

  doc.setDrawColor(...BL_BLACK);
  doc.setLineWidth(0.25);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7);
  doc.setTextColor(...BL_BLACK);
  doc.text("Authorised By (Doctor/Admin):", marginX, sigY);
  doc.line(marginX, sigY + 6, pageWidth / 2 - 3, sigY + 6);
  doc.text("Patient's Signature:", pageWidth / 2 + 3, sigY);
  doc.line(pageWidth / 2 + 3, sigY + 6, pageWidth - marginX, sigY + 6);

  // --- Footer on every page ---
  const totalPages = doc.internal.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(...BL_BLACK);
    doc.setLineWidth(0.15);
    doc.line(marginX, footerLineY, pageWidth - marginX, footerLineY);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(6);
    doc.setTextColor(...BL_BLACK);
    doc.text(`© ${year} ${CLINIC.footerName}. All rights reserved.`, marginX, footerLineY + 4);
    doc.text(`Bill No: ${bill.billNumber}`, pageWidth - marginX, footerLineY + 4, { align: "right" });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(5.2);
    doc.setTextColor(90, 90, 90);
    doc.text("This is a bill, NOT a receipt. Duplication is prohibited.", marginX, footerLineY + 7.5);
    if (totalPages > 1) {
      doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, footerLineY + 7.5, { align: "right" });
    }

    if (CLINIC.poweredBy) {
      doc.setFont("helvetica", "italic");
      doc.setFontSize(5.5);
      doc.setTextColor(90, 90, 90);
      doc.text(CLINIC.poweredBy, pageWidth / 2, footerLineY + 11, { align: "center" });
    }
  }

  return doc;
};

// Builds the bill, shrinking step by step until everything sits on ONE page.
// The ladder goes down to 0.42 (about 2.9pt text), so 1 page is kept even for long
// bills. Only if it STILL doesn't fit (a really huge bill, which would be 3+
// pages anyway) do we go back to a comfortable, readable size and let it flow.
const BILL_FIT_SCALES = [1, 0.93, 0.86, 0.8, 0.74, 0.68, 0.62, 0.57, 0.52, 0.47, 0.42];
const BILL_MULTIPAGE_SCALE = 0.8;

const buildBillPdf = async (bill) => {
  const qrText = [
    "WELLNESS MEDICAL CLINIC - PATIENT BILL",
    `Bill No: ${bill.billNumber}`,
    `Patient: ${bill.patient.full_name}`,
    `Hospital No: ${bill.patient.hospital_number}`,
    `Invoices: ${bill.lines.map((l) => l.invoice_number).join(", ")}`,
    `Total Outstanding: KES ${bill.total}`,
    `Downloaded By: ${bill.downloadedBy || "-"}`,
    `Issued: ${bill.issuedAt.toISOString()}`,
    `Code: ${bill.verifyCode}`,
  ].join("\n");

  const [left, right, qr] = await Promise.all([
    getImageBase64(BL_LOGOS.left),
    getImageBase64(BL_LOGOS.right),
    QRCode.toDataURL(qrText, { margin: 1, width: 300, errorCorrectionLevel: "M" }),
  ]);
  const imgs = { left, right, qr };

  for (const s of BILL_FIT_SCALES) {
    const doc = drawBill(bill, s, imgs);
    if (doc.internal.getNumberOfPages() === 1) return doc;
  }
  // Too long for one page even at the smallest size -> multi-page, readable.
  return drawBill(bill, BILL_MULTIPAGE_SCALE, imgs);
};

// ---------------------------------------------------------------------------
// EDIT / CORRECT A PROCESSED BULK PAYMENT
// Find a payment that was already processed (or open one straight from the
// "Payment Processed" card), fix the figures, and save. The server reverses the
// old allocation, applies the corrected one, and keeps a before/after audit
// record with the reason, so every correction can be traced.
// ---------------------------------------------------------------------------
const toList = (data) => (Array.isArray(data) ? data : data?.results ?? []);
const PAY_METHOD_LABEL = { CASH: "Cash", MPESA: "M-Pesa", CARD: "Card", INSURANCE: "Insurance" };

function EditBulkPaymentModal({ initial, onClose, onSaved }) {
  const [query, setQuery] = useState("");
  const [payments, setPayments] = useState([]);
  const [loadingList, setLoadingList] = useState(false);
  const [bp, setBp] = useState(null); // the payment being corrected

  const [amt, setAmt] = useState("");
  const [disc, setDisc] = useState("");
  const [wav, setWav] = useState("");
  const [adjReason, setAdjReason] = useState("");
  const [mth, setMth] = useState("CASH");
  const [refNo, setRefNo] = useState("");
  const [reason, setReason] = useState("");
  const [sure, setSure] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  const loadIntoForm = (p) => {
    setBp(p);
    setAmt(String(Number(p.total_amount) || 0));
    setDisc(String(Number(p.discount_amount) || 0));
    setWav(String(Number(p.waiver_amount) || 0));
    setAdjReason(p.adjustment_reason || "");
    setMth(p.method || "CASH");
    setRefNo(p.reference_number || "");
    setReason("");
    setSure(false);
    setErr("");
  };

  useEffect(() => {
    if (initial) loadIntoForm(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Step 1: recent payments, or search by receipt no / patient / hospital no / reference.
  useEffect(() => {
    if (bp) return undefined;
    let cancelled = false;
    setLoadingList(true);
    const timer = setTimeout(
      async () => {
        try {
          const data = await getBulkPayments({ search: query.trim() || undefined, page_size: 25 });
          if (!cancelled) setPayments(toList(data));
        } catch (e) {
          if (!cancelled) setErr(e.message || "Failed to load payments");
        } finally {
          if (!cancelled) setLoadingList(false);
        }
      },
      query ? 300 : 0
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, bp]);

  // ---- Figures -------------------------------------------------------------
  const aN = round2(parseFloat(amt));
  const dN = round2(parseFloat(disc));
  const wN = round2(parseFloat(wav));
  const origTotal = bp ? Number(bp.original_total) || 0 : 0;
  const newRemaining = round2(origTotal - aN - dN - wN);
  const hasAdj = dN > 0 || wN > 0;
  const adjLocked = Boolean(bp && bp.approval_reference); // discount/waiver came from an approval

  const changed =
    bp &&
    (aN !== round2(bp.total_amount) ||
      dN !== round2(bp.discount_amount) ||
      wN !== round2(bp.waiver_amount) ||
      mth !== bp.method ||
      (refNo || "").trim() !== (bp.reference_number || "").trim());

  const handleSave = async () => {
    setErr("");
    if (aN < 0 || dN < 0 || wN < 0) return setErr("Amounts cannot be negative.");
    if (aN + dN + wN <= 0) return setErr("Enter a payment amount, a discount, or a waiver.");
    if (round2(aN + dN + wN) > origTotal)
      return setErr(`Payment + discount + waiver (KES ${round2(aN + dN + wN)}) is more than the amount these invoices owed (KES ${origTotal}).`);
    if (hasAdj && !adjReason.trim()) return setErr("Please give a reason for the discount / waiver.");
    if (!changed) return setErr("Nothing has been changed.");
    if (!reason.trim()) return setErr("Please give the reason for this correction.");
    if (!sure) return setErr("Tick the box to confirm the corrected figures are right.");

    setSaving(true);
    try {
      const updated = await amendBulkPayment(bp.id, {
        amount: aN,
        discount: dN,
        waiver: wN,
        adjustment_reason: hasAdj ? adjReason.trim() : "",
        method: mth,
        reference_number: refNo.trim(),
        reason: reason.trim(),
      });
      onSaved(updated);
    } catch (e) {
      setErr(e.message || "Failed to correct the payment");
    } finally {
      setSaving(false);
    }
  };

  const compareRows = bp
    ? [
        ["Amount paid", formatCurrency(bp.total_amount), formatCurrency(aN)],
        ["Discount", formatCurrency(bp.discount_amount), formatCurrency(dN)],
        ["Waiver", formatCurrency(bp.waiver_amount), formatCurrency(wN)],
        ["Method", PAY_METHOD_LABEL[bp.method] || bp.method, PAY_METHOD_LABEL[mth] || mth],
        ["Reference", bp.reference_number || "-", refNo.trim() || "-"],
        ["Balance still owed", formatCurrency(bp.balance_remaining), formatCurrency(Math.max(newRemaining, 0))],
      ]
    : [];

  return (
    <Modal
      show
      onClose={() => !saving && onClose()}
      title={bp ? `Correct payment ${bp.receipt_number}` : "Edit a bulk payment"}
      size="modal-md"
      footer={
        bp ? (
          <>
            {!initial && (
              <button type="button" className="btn btn-secondary" onClick={() => { setBp(null); setErr(""); }} disabled={saving}>
                Back
              </button>
            )}
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={saving}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={handleSave} disabled={saving || !changed || !sure}>
              {saving ? "Saving..." : "Save correction"}
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Close
          </button>
        )
      }
    >
      {err && <div className="field-error" style={{ marginBottom: "var(--space-3)" }}>{err}</div>}

      {!bp ? (
        <>
          <input
            className="input"
            placeholder="Search by receipt no, patient name, hospital no or reference..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
          />
          <div style={{ marginTop: "var(--space-3)" }}>
            {loadingList ? (
              <p className="text-sm text-muted">Loading payments...</p>
            ) : payments.length === 0 ? (
              <p className="text-sm text-muted">No payments found.</p>
            ) : (
              payments.map((p) => (
                <div
                  key={p.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    padding: "10px 0",
                    borderBottom: "1px solid var(--border-subtle)",
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>
                      <span className="cell-mono">{p.receipt_number}</span>
                      {p.amended_at && <span className="text-sm text-muted" style={{ marginLeft: 6 }}>(corrected)</span>}
                    </div>
                    <div className="text-sm text-muted">
                      {p.patient_name} &middot; {new Date(p.paid_at).toLocaleString("en-KE")} &middot; {PAY_METHOD_LABEL[p.method] || p.method}
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <span className="cell-mono">{formatCurrency(p.total_amount)}</span>
                    <button type="button" className="btn btn-outline-primary btn-sm" onClick={() => loadIntoForm(p)}>
                      <i className="bi bi-pencil me-1"></i> Edit
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </>
      ) : (
        <>
          <div className="text-sm text-muted" style={{ marginBottom: "var(--space-3)" }}>
            <strong>{bp.patient_name}</strong> ({bp.hospital_number}) &middot; paid {new Date(bp.paid_at).toLocaleString("en-KE")}
            <br />
            Invoices: {(bp.lines || []).map((l) => l.invoice_number).join(", ") || "-"} &middot; owed at the time{" "}
            {formatCurrency(origTotal)}
          </div>

          <div className="field">
            <label className="field-label">Amount paid (KES) <span className="required">*</span></label>
            <input
              type="number" inputMode="decimal" className="input" min="0" step="0.01"
              value={amt} onChange={(e) => { setAmt(e.target.value); setSure(false); }} onFocus={(e) => e.target.select()}
            />
          </div>

          <div className="field-row">
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label">Discount</label>
              <input
                type="number" inputMode="decimal" className="input" min="0" step="0.01" disabled={adjLocked}
                value={disc} onChange={(e) => { setDisc(e.target.value); setSure(false); }}
              />
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label">Waiver</label>
              <input
                type="number" inputMode="decimal" className="input" min="0" step="0.01" disabled={adjLocked}
                value={wav} onChange={(e) => { setWav(e.target.value); setSure(false); }}
              />
            </div>
          </div>
          {adjLocked && (
            <div className="text-sm text-muted" style={{ marginBottom: "var(--space-3)" }}>
              <i className="bi bi-lock me-1"></i>
              The discount / waiver on this payment came from approval {bp.approval_reference}, so it can't be edited here.
            </div>
          )}
          {hasAdj && !adjLocked && (
            <div className="field">
              <label className="field-label">Reason for discount / waiver <span className="required">*</span></label>
              <input className="input" maxLength={255} value={adjReason} onChange={(e) => setAdjReason(e.target.value)} />
            </div>
          )}

          <div className="field-row">
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label">Payment method</label>
              <select className="select" value={mth} onChange={(e) => { setMth(e.target.value); setSure(false); }}>
                <option value="CASH">Cash</option>
                <option value="MPESA">M-Pesa</option>
                <option value="CARD">Card</option>
                <option value="INSURANCE">Insurance</option>
              </select>
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label">Reference number</label>
              <input className="input" value={refNo} onChange={(e) => { setRefNo(e.target.value); setSure(false); }} />
            </div>
          </div>

          <div className="table-scroll" style={{ marginBottom: "var(--space-3)" }}>
            <table className="data-table">
              <thead>
                <tr><th>What</th><th className="cell-numeric">Was</th><th className="cell-numeric">Now</th></tr>
              </thead>
              <tbody>
                {compareRows.map(([label, was, now]) => (
                  <tr key={label} style={was !== now ? { fontWeight: 600 } : undefined}>
                    <td>{label}</td>
                    <td className="cell-numeric">{was}</td>
                    <td className="cell-numeric">{now}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="field">
            <label className="field-label">Reason for the correction <span className="required">*</span></label>
            <input
              className="input" maxLength={255}
              placeholder="e.g. Wrong amount typed / paid by M-Pesa not cash"
              value={reason} onChange={(e) => setReason(e.target.value)}
            />
          </div>

          <label className="flex items-center gap-2" style={{ cursor: "pointer", marginBottom: 0 }}>
            <input
              type="checkbox" className="checkbox" style={{ width: "auto", margin: 0 }}
              checked={sure} onChange={(e) => { setSure(e.target.checked); setErr(""); }}
            />
            <span className="text-sm">I confirm the corrected figures above are right and match what the patient paid.</span>
          </label>
        </>
      )}
    </Modal>
  );
}

export default function BulkPayment() {
  const navigate = useNavigate();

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
  const [downloadingBill, setDownloadingBill] = useState(false);
  const [error, setError] = useState("");

  // Confirmation step: the cashier must re-type the amount actually received
  // and tick the checkbox before the payment is really processed.
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [receivedInput, setReceivedInput] = useState("");
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [confirmError, setConfirmError] = useState("");

  // "Edit a bulk payment" window (correct a payment that was already processed).
  const [editPayOpen, setEditPayOpen] = useState(false);
  const [editPayTarget, setEditPayTarget] = useState(null);
  const [result, setResult] = useState(null);

  // Discount / waiver already APPROVED by a doctor / accountant / admin for this
  // patient. Fetched with the outstanding invoices and applied automatically.
  const [approvals, setApprovals] = useState([]);
  const [approvalApplied, setApprovalApplied] = useState(false);
  const [approvalAutoApplied, setApprovalAutoApplied] = useState(false);

  // ---- Invoice management: edit amount / delete / add a charge ---------------
  const [editInv, setEditInv] = useState(null);
  const [editAmount, setEditAmount] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [editReason, setEditReason] = useState("");
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState("");

  const [deleteInv, setDeleteInv] = useState(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [deleteSaving, setDeleteSaving] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  const [addOpen, setAddOpen] = useState(false);
  const [addForm, setAddForm] = useState({ description: "", amount: "", source_type: "PROCEDURE", reason: "" });
  const [addSaving, setAddSaving] = useState(false);
  const [addError, setAddError] = useState("");

  const resetPaymentFields = () => {
    setAmount("");
    setDiscount("");
    setWaiver("");
    setAdjustmentReason("");
    setReferenceNumber("");
    setApprovalApplied(false);
    setApprovalAutoApplied(false);
  };

  // Reloads the patient's outstanding invoices (after a payment or an invoice change).
  // Anything ticked that no longer exists (deleted / now fully paid) is un-ticked.
  const refreshInvoices = async (patientId) => {
    const data = await getOutstandingInvoicesForPatient(patientId);
    setInvoices(data.invoices);
    setApprovals(data.adjustment_approvals || []);
    setSelectedInvoiceIds((prev) => prev.filter((id) => data.invoices.some((inv) => inv.id === id)));
    return data;
  };

  // Called by <PatientSearch /> when a patient is picked.
  const selectPatient = async (patient) => {
    setSelectedPatient(patient);
    setSelectedInvoiceIds([]);
    resetPaymentFields();
    setResult(null);
    setApprovals([]);
    setLoadingInvoices(true);
    setError("");
    try {
      const data = await getOutstandingInvoicesForPatient(patient.id);
      setInvoices(data.invoices);
      setApprovals(data.adjustment_approvals || []);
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

  // ---- Approved discount / waiver (set up by the doctor / admin) -----------
  const approvedDiscount = round2(approvals.reduce((sum, a) => sum + Number(a.discount_remaining || 0), 0));
  const approvedWaiver = round2(approvals.reduce((sum, a) => sum + Number(a.waiver_remaining || 0), 0));

  // Fills the discount / waiver / reason from the approvals, capped at what the
  // currently selected invoices actually owe.
  const applyApprovedAdjustment = () => {
    if (selectedInvoiceIds.length === 0 || approvals.length === 0) return;
    const d = Math.min(approvedDiscount, selectedTotal);
    const w = Math.min(approvedWaiver, Math.max(round2(selectedTotal - d), 0));
    setDiscount(d > 0 ? String(round2(d)) : "");
    setWaiver(w > 0 ? String(round2(w)) : "");
    const who = [...new Set(approvals.map((a) => a.approved_by_name).filter(Boolean))].join(", ");
    const refs = approvals.map((a) => a.reference).join(", ");
    const why = [...new Set(approvals.map((a) => a.reason).filter(Boolean))].join("; ");
    setAdjustmentReason(`Approved by ${who || "management"} (${refs}): ${why}`.slice(0, 255));
    setApprovalApplied(true);
  };

  // As soon as invoices are ticked and an approval exists, fill it in once.
  useEffect(() => {
    if (approvals.length > 0 && selectedInvoiceIds.length > 0 && !approvalAutoApplied) {
      setApprovalAutoApplied(true);
      applyApprovedAdjustment();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [approvals, selectedInvoiceIds, approvalAutoApplied]);

  // Download a bill (PDF) for the ticked invoices — to give to the patient,
  // e.g. to take to the doctor/admin to request a discount or waiver.
  const handleDownloadBill = async () => {
    if (!selectedPatient || selectedInvoiceIds.length === 0) return;
    setDownloadingBill(true);
    try {
      const lines = invoices.filter((inv) => selectedInvoiceIds.includes(inv.id));
      const total = round2(lines.reduce((sum, inv) => sum + Number(inv.balance), 0));
      const billNumber = generateBillNumber();
      const issuedAt = new Date();
      const verifyCode = checksum(
        [billNumber, selectedPatient.id, total, issuedAt.toISOString(), ...lines.map((l) => `${l.invoice_number}:${l.balance}`)].join("|")
      );

      // Who is downloading this bill (the logged-in staff member)?
      let downloadedBy = "";
      try {
        const me = await getMe();
        const name = me.full_name || `${me.first_name || ""} ${me.last_name || ""}`.trim() || me.username;
        const role = prettyRole(me.role);
        downloadedBy = role ? `${name} (${role})` : name;
      } catch {
        downloadedBy = ""; // never block the download if this lookup fails
      }

      const doc = await buildBillPdf({ billNumber, issuedAt, verifyCode, patient: selectedPatient, lines, total, downloadedBy });
      doc.save(`Bill_${billNumber}.pdf`);
    } catch (err) {
      console.error("Bill error:", err);
      toast.error("Failed to generate bill.");
    } finally {
      setDownloadingBill(false);
    }
  };

  // ---- Edit an invoice's amount -----------------------------------------------
  const openEdit = (inv) => {
    setEditInv(inv);
    setEditAmount(String(Number(inv.amount)));
    setEditDesc(inv.description || "");
    setEditReason("");
    setEditError("");
  };

  const submitEdit = async () => {
    if (!editInv) return;
    const newAmount = round2(parseFloat(editAmount));
    const paid = Number(editInv.amount_paid) || 0;
    if (!(newAmount > 0)) {
      setEditError("Enter an amount greater than 0. To remove the invoice completely, use Delete.");
      return;
    }
    if (newAmount < paid) {
      setEditError(`KES ${paid} has already been paid on this invoice, so the amount can't be lower than that.`);
      return;
    }
    if (!editReason.trim()) {
      setEditError("Please give a reason for the change.");
      return;
    }
    setEditSaving(true);
    setEditError("");
    try {
      await adjustInvoiceAmount(editInv.id, {
        amount: newAmount,
        description: editDesc.trim(),
        reason: editReason.trim(),
      });
      await refreshInvoices(selectedPatient.id);
      toast.success(`${editInv.invoice_number} updated to ${formatCurrency(newAmount)}`);
      setEditInv(null);
    } catch (err) {
      setEditError(err.message || "Failed to update the invoice");
    } finally {
      setEditSaving(false);
    }
  };

  // ---- Delete (cancel) an invoice -----------------------------------------------
  const openDelete = (inv) => {
    setDeleteInv(inv);
    setDeleteReason("");
    setDeleteError("");
  };

  const submitDelete = async () => {
    if (!deleteInv) return;
    if (!deleteReason.trim()) {
      setDeleteError("Please give a reason for deleting this invoice.");
      return;
    }
    setDeleteSaving(true);
    setDeleteError("");
    try {
      await cancelInvoice(deleteInv.id, { reason: deleteReason.trim() });
      await refreshInvoices(selectedPatient.id);
      toast.success(`${deleteInv.invoice_number} deleted`);
      setDeleteInv(null);
    } catch (err) {
      setDeleteError(err.message || "Failed to delete the invoice");
    } finally {
      setDeleteSaving(false);
    }
  };

  // ---- Add a charge that was never billed -----------------------------------------
  const openAdd = () => {
    setAddForm({ description: "", amount: "", source_type: "PROCEDURE", reason: "" });
    setAddError("");
    setAddOpen(true);
  };

  const submitAdd = async () => {
    const amt = round2(parseFloat(addForm.amount));
    if (!addForm.description.trim()) {
      setAddError("Describe what is being billed.");
      return;
    }
    if (!(amt > 0)) {
      setAddError("Enter an amount greater than 0.");
      return;
    }
    if (!addForm.reason.trim()) {
      setAddError("Please give a reason for adding this charge.");
      return;
    }
    setAddSaving(true);
    setAddError("");
    try {
      const created = await addInvoiceCharge({
        patient: selectedPatient.id,
        description: addForm.description.trim(),
        amount: amt,
        source_type: addForm.source_type,
        reason: addForm.reason.trim(),
      });
      await refreshInvoices(selectedPatient.id);
      // Tick the new invoice so it is ready to be paid.
      setSelectedInvoiceIds((prev) => (prev.includes(created.id) ? prev : [...prev, created.id]));
      toast.success(`${created.invoice_number} added: ${formatCurrency(amt)}`);
      setAddOpen(false);
    } catch (err) {
      setAddError(err.message || "Failed to add the charge");
    } finally {
      setAddSaving(false);
    }
  };

  // A processed payment was corrected: show the corrected receipt data and refresh balances.
  const handlePaymentAmended = async (updated) => {
    setEditPayOpen(false);
    setEditPayTarget(null);
    setResult(updated);
    toast.success(`Payment ${updated.receipt_number} corrected`);
    if (selectedPatient && String(selectedPatient.id) === String(updated.patient)) {
      try { await refreshInvoices(selectedPatient.id); } catch { /* the page still shows the corrected receipt */ }
    }
  };

  // Step A: validate the form, then ask for confirmation (nothing is saved yet).
  const handleSubmit = (e) => {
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
    setReceivedInput("");
    setConfirmChecked(false);
    setConfirmError("");
    setConfirmOpen(true);
  };

  // Does the amount the cashier typed in the modal match what is being recorded?
  const receivedNum = round2(parseFloat(receivedInput));
  const receivedMatches = receivedInput.trim() !== "" && receivedNum === amountNum;

  // Step B: the real payment, only reachable from the confirmation modal.
  const processPayment = async () => {
    if (!receivedMatches) {
      setConfirmError(
        `The amount you entered (KES ${receivedNum}) does not match the payment being recorded (KES ${amountNum}). Correct one of them.`
      );
      return;
    }
    if (!confirmChecked) {
      setConfirmError("Tick the box to confirm the payment has been received.");
      return;
    }
    setConfirmError("");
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
        apply_approvals: approvalApplied && (discountNum > 0 || waiverNum > 0),
      });
      setResult(payment);
      setConfirmOpen(false);
      const refreshed = await getOutstandingInvoicesForPatient(selectedPatient.id);
      setInvoices(refreshed.invoices);
      setApprovals(refreshed.adjustment_approvals || []);
      setSelectedInvoiceIds([]);
      resetPaymentFields();
    } catch (err) {
      setConfirmError(err.message || "Failed to process the payment");
    } finally {
      setSubmitting(false);
    }
  };

  const editPaid = editInv ? Number(editInv.amount_paid) || 0 : 0;

  return (
    <>
      <div className="page-header">
        <div>
          <div className="page-eyebrow">Billing</div>
          <h1 className="page-title">Bulk Payment</h1>
          <p className="page-subtitle">Pay in full or in installments, with discounts and waivers</p>
        </div>
        <div className="page-header__actions">
          <button
            className="btn btn-outline-primary"
            onClick={() => { setEditPayTarget(null); setEditPayOpen(true); }}
          >
            <i className="bi bi-pencil-square me-1"></i> Edit a Payment
          </button>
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
            <PatientSearch
              label="Search Patient"
              placeholder="Click to browse, or type name / phone / hospital number"
              searchFn={branchPatientSearch}
              minChars={0}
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
                    setApprovals([]);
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
              <div className="flex items-center gap-3 flex-wrap">
                <span className="text-tertiary text-sm">
                  {invoices.length} invoice{invoices.length !== 1 ? "s" : ""} outstanding
                </span>
                <button type="button" className="btn btn-outline-primary btn-sm" onClick={openAdd}>
                  <i className="bi bi-plus-lg me-1"></i> Add Charge
                </button>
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
                  <p className="empty-state__desc">
                    This patient has no outstanding balance at your branch. Use "Add Charge" if something still needs to be billed.
                  </p>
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
                    <button
                      type="button"
                      className="btn btn-outline-primary btn-sm ml-auto"
                      onClick={handleDownloadBill}
                      disabled={selectedInvoiceIds.length === 0 || downloadingBill}
                    >
                      {downloadingBill ? (
                        <span className="spinner-border spinner-border-sm me-1" role="status" />
                      ) : (
                        <i className="bi bi-file-earmark-pdf me-1"></i>
                      )}
                      Download Bill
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
                          <th className="cell-numeric">Amount</th>
                          <th className="cell-numeric">Balance</th>
                          <th></th>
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
                            <td className="cell-numeric">{formatCurrency(inv.amount)}</td>
                            <td className="cell-numeric">{formatCurrency(inv.balance)}</td>
                            <td>
                              <div className="flex gap-1 justify-end" style={{ whiteSpace: "nowrap" }}>
                                <button
                                  type="button"
                                  className="btn btn-sm btn-outline-primary"
                                  title="Change the amount (e.g. 1,000 to 1,200)"
                                  onClick={() => openEdit(inv)}
                                >
                                  <i className="bi bi-pencil me-1"></i> Edit
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-sm btn-outline-danger"
                                  title="Delete this invoice"
                                  onClick={() => openDelete(inv)}
                                >
                                  <i className="bi bi-trash me-1"></i> Delete
                                </button>
                              </div>
                            </td>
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
                {approvals.length > 0 && (
                  <div
                    className="card"
                    style={{ borderColor: "var(--success)", background: "var(--success-soft)", marginBottom: "var(--space-4)" }}
                  >
                    <div className="card-body">
                      <div className="flex items-center gap-3 flex-wrap">
                        <i className="bi bi-patch-check fs-xl"></i>
                        <div style={{ flex: 1, minWidth: 220 }}>
                          <div className="font-semibold">Approved discount / waiver on file</div>
                          <div className="text-sm">
                            {approvedDiscount > 0 && <>Discount {formatCurrency(approvedDiscount)}</>}
                            {approvedDiscount > 0 && approvedWaiver > 0 && " · "}
                            {approvedWaiver > 0 && <>Waiver {formatCurrency(approvedWaiver)}</>}
                          </div>
                          {approvals.map((a) => (
                            <div key={a.id} className="text-sm text-muted">
                              {a.reference} · approved by {a.approved_by_name || "management"} — {a.reason}
                            </div>
                          ))}
                          <div className="text-sm text-muted" style={{ marginTop: "var(--space-1)" }}>
                            {selectedInvoiceIds.length === 0
                              ? "Tick the invoices being paid and it fills in automatically."
                              : approvalApplied
                              ? "Applied below. You can re-apply it if you change the selected invoices."
                              : "Click Apply to use it on the selected invoices."}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={applyApprovedAdjustment}
                          disabled={selectedInvoiceIds.length === 0}
                        >
                          <i className="bi bi-arrow-repeat me-1"></i> {approvalApplied ? "Re-apply" : "Apply"}
                        </button>
                      </div>
                    </div>
                  </div>
                )}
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
              {result.amended_at ? "Payment Corrected Successfully" : "Payment Processed Successfully"}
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
                className="btn btn-outline-primary"
                onClick={() => { setEditPayTarget(result); setEditPayOpen(true); }}
              >
                <i className="bi bi-pencil-square me-1"></i> Edit / Correct Payment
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

      {/* ---- Edit / correct a processed bulk payment ---- */}
      {editPayOpen && (
        <EditBulkPaymentModal
          initial={editPayTarget}
          onClose={() => { setEditPayOpen(false); setEditPayTarget(null); }}
          onSaved={handlePaymentAmended}
        />
      )}

      {/* ---- Confirm payment (must be confirmed before anything is saved) ---- */}
      <Modal
        show={confirmOpen}
        onClose={() => !submitting && setConfirmOpen(false)}
        title="Confirm payment received"
        size="modal-md"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setConfirmOpen(false)} disabled={submitting}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={processPayment}
              disabled={submitting || !receivedMatches || !confirmChecked}
            >
              {submitting ? "Processing..." : "Confirm & Process Payment"}
            </button>
          </>
        }
      >
        {confirmError && <div className="field-error" style={{ marginBottom: "var(--space-3)" }}>{confirmError}</div>}

        <div className="text-sm text-muted" style={{ marginBottom: "var(--space-3)" }}>
          Do not process until the patient has actually paid. Patient: <strong>{selectedPatient?.full_name}</strong>
        </div>

        <div className="info-grid" style={{ marginBottom: "var(--space-3)" }}>
          <div className="info-item">
            <div className="info-item__label">Selected balance</div>
            <div className="info-item__value">{formatCurrency(selectedTotal)}</div>
          </div>
          {discountNum > 0 && (
            <div className="info-item">
              <div className="info-item__label">Discount</div>
              <div className="info-item__value">{formatCurrency(discountNum)}</div>
            </div>
          )}
          {waiverNum > 0 && (
            <div className="info-item">
              <div className="info-item__label">Waiver</div>
              <div className="info-item__value">{formatCurrency(waiverNum)}</div>
            </div>
          )}
          <div className="info-item">
            <div className="info-item__label">Payment to record</div>
            <div className="info-item__value font-bold">{formatCurrency(amountNum)}</div>
          </div>
          <div className="info-item">
            <div className="info-item__label">Method</div>
            <div className="info-item__value">{method}{referenceNumber ? ` · ${referenceNumber}` : ""}</div>
          </div>
          <div className="info-item">
            <div className="info-item__label">Balance still owed after</div>
            <div className="info-item__value">{formatCurrency(Math.max(remainingAfter, 0))}</div>
          </div>
        </div>

        <div className="field">
          <label className="field-label">How much has the patient paid? (KES) <span className="required">*</span></label>
          <input
            type="number"
            inputMode="decimal"
            className="input"
            min="0"
            step="0.01"
            placeholder={amountNum > 0 ? "Type the amount received" : "0 (fully waived / discounted)"}
            value={receivedInput}
            onChange={(e) => { setReceivedInput(e.target.value); setConfirmError(""); }}
            autoFocus
          />
          {receivedInput.trim() !== "" && !receivedMatches && (
            <div className="text-sm text-danger" style={{ marginTop: "var(--space-1)" }}>
              Does not match the payment being recorded ({formatCurrency(amountNum)}).
            </div>
          )}
        </div>

        <label className="flex items-center gap-2" style={{ cursor: "pointer", marginBottom: 0 }}>
          <input
            type="checkbox"
            className="checkbox"
            style={{ width: "auto", margin: 0 }}
            checked={confirmChecked}
            onChange={(e) => { setConfirmChecked(e.target.checked); setConfirmError(""); }}
          />
          <span className="text-sm">
            I confirm the payment of {formatCurrency(receivedNum || 0)} has been received and is correct.
          </span>
        </label>
      </Modal>

      {/* ---- Edit invoice amount ---- */}
      <Modal
        show={!!editInv}
        onClose={() => !editSaving && setEditInv(null)}
        title={editInv ? `Edit ${editInv.invoice_number}` : "Edit invoice"}
        size="modal-md"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setEditInv(null)} disabled={editSaving}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={submitEdit} disabled={editSaving}>
              {editSaving ? "Saving..." : "Save change"}
            </button>
          </>
        }
      >
        {editInv && (
          <>
            {editError && <div className="field-error" style={{ marginBottom: "var(--space-3)" }}>{editError}</div>}
            <div className="text-sm text-muted" style={{ marginBottom: "var(--space-3)" }}>
              Currently {formatCurrency(editInv.amount)}
              {editPaid > 0 && <> · already paid {formatCurrency(editPaid)} (the new amount can't be lower than this)</>}
            </div>
            <div className="field">
              <label className="field-label">Description</label>
              <input className="input" maxLength={255} value={editDesc} onChange={(e) => setEditDesc(e.target.value)} />
            </div>
            <div className="field">
              <label className="field-label">New amount (KES) <span className="required">*</span></label>
              <input
                type="number"
                className="input"
                min={editPaid || 0}
                step="0.01"
                value={editAmount}
                onChange={(e) => setEditAmount(e.target.value)}
                onFocus={(e) => e.target.select()}
              />
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <label className="field-label">Reason for the change <span className="required">*</span></label>
              <input
                className="input"
                maxLength={255}
                placeholder="e.g. Rate was entered wrongly / extra time not billed"
                value={editReason}
                onChange={(e) => setEditReason(e.target.value)}
              />
            </div>
          </>
        )}
      </Modal>

      {/* ---- Delete invoice ---- */}
      <Modal
        show={!!deleteInv}
        onClose={() => !deleteSaving && setDeleteInv(null)}
        title={deleteInv ? `Delete ${deleteInv.invoice_number}?` : "Delete invoice"}
        size="modal-md"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setDeleteInv(null)} disabled={deleteSaving}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={submitDelete}
              disabled={deleteSaving || (deleteInv && Number(deleteInv.amount_paid) > 0)}
            >
              {deleteSaving ? "Deleting..." : "Delete invoice"}
            </button>
          </>
        }
      >
        {deleteInv && (
          <>
            {deleteError && <div className="field-error" style={{ marginBottom: "var(--space-3)" }}>{deleteError}</div>}
            <p style={{ marginTop: 0 }}>
              <strong>{deleteInv.description}</strong>
              <br />
              <span className="text-muted">{formatCurrency(deleteInv.amount)}</span>
            </p>
            {Number(deleteInv.amount_paid) > 0 ? (
              <div className="field-error">
                {formatCurrency(deleteInv.amount_paid)} has already been paid on this invoice. Refund the payment first, then delete it.
              </div>
            ) : (
              <>
                <p className="text-sm text-muted">
                  The invoice will be removed from the patient's bill. A record of who deleted it and why is kept.
                </p>
                <div className="field" style={{ marginBottom: 0 }}>
                  <label className="field-label">Reason <span className="required">*</span></label>
                  <input
                    className="input"
                    maxLength={255}
                    placeholder="e.g. Billed twice / patient was not served"
                    value={deleteReason}
                    onChange={(e) => setDeleteReason(e.target.value)}
                  />
                </div>
              </>
            )}
          </>
        )}
      </Modal>

      {/* ---- Add a charge ---- */}
      <Modal
        show={addOpen}
        onClose={() => !addSaving && setAddOpen(false)}
        title="Add charge"
        size="modal-md"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setAddOpen(false)} disabled={addSaving}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={submitAdd} disabled={addSaving}>
              {addSaving ? "Adding..." : "Add charge"}
            </button>
          </>
        }
      >
        {addError && <div className="field-error" style={{ marginBottom: "var(--space-3)" }}>{addError}</div>}
        <div className="text-sm text-muted" style={{ marginBottom: "var(--space-3)" }}>
          Bill something that was missed for {selectedPatient?.full_name}. It is added as a new invoice you can pay straight away.
        </div>
        <div className="field">
          <label className="field-label">What is being billed? <span className="required">*</span></label>
          <input
            className="input"
            maxLength={255}
            placeholder="e.g. Wound dressing"
            value={addForm.description}
            onChange={(e) => setAddForm((f) => ({ ...f, description: e.target.value }))}
          />
        </div>
        <div className="field-row">
          <div className="field" style={{ flex: 1 }}>
            <label className="field-label">Amount (KES) <span className="required">*</span></label>
            <input
              type="number"
              className="input"
              min="0.01"
              step="0.01"
              value={addForm.amount}
              onChange={(e) => setAddForm((f) => ({ ...f, amount: e.target.value }))}
            />
          </div>
          <div className="field" style={{ flex: 1 }}>
            <label className="field-label">Type</label>
            <select
              className="select"
              value={addForm.source_type}
              onChange={(e) => setAddForm((f) => ({ ...f, source_type: e.target.value }))}
            >
              {CHARGE_TYPES.map((t) => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="field" style={{ marginBottom: 0 }}>
          <label className="field-label">Reason <span className="required">*</span></label>
          <input
            className="input"
            maxLength={255}
            placeholder="e.g. Procedure done but not billed at the time"
            value={addForm.reason}
            onChange={(e) => setAddForm((f) => ({ ...f, reason: e.target.value }))}
          />
        </div>
      </Modal>
    </>
  );
}