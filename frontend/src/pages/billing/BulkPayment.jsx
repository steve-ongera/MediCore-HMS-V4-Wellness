import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import QRCode from "qrcode"; // npm install qrcode
import { toast } from "../../context/ToastContext";
import { getPatients, getOutstandingInvoicesForPatient, createBulkPayment } from "../../services/api";
import PatientSearch from "../../components/PatientSearch";
import { formatCurrency, formatDate } from "../../utils/formatters";
import medicoreLogo from "../../assets/logo.png";

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Deliberately branch-scoped — getPatients() hits the branch-scoped list
// action, and that's intentional here: a bulk payment can only ever settle
// invoices already raised at THIS branch, so there's no reason to search
// across branches the way patient registration or visit/admission search does.
const branchPatientSearch = async (query) => {
  const data = await getPatients({ search: query });
  return data.results ?? data;
};

// ---------------------------------------------------------------------------
// BILL PDF — clinic details (same as the receipt page; edit here if they change)
// ---------------------------------------------------------------------------
const CLINIC = {
  name: "WELLNESS MEDICAL CLINIC",
  addressLine1: "P.O BOX 80700, MOMBASA",
  addressLine2: "Tel: +254 700 000 000  |  Email: gordon21owens@yahoo.com",
  motto: "YOUR HEALTH, OUR PRIORITY",
  footerName: "Wellness Medical Clinic",
  poweredBy: "Powered by Medicore (www.medicorehmis.com)",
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

// bill = { billNumber, issuedAt, verifyCode, patient, lines, total }
const buildBillPdf = async (bill) => {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a5" });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 10;
  const year = new Date().getFullYear();

  const qrText = [
    "WELLNESS MEDICAL CLINIC - PATIENT BILL",
    `Bill No: ${bill.billNumber}`,
    `Patient: ${bill.patient.full_name}`,
    `Hospital No: ${bill.patient.hospital_number}`,
    `Invoices: ${bill.lines.map((l) => l.invoice_number).join(", ")}`,
    `Total Outstanding: KES ${bill.total}`,
    `Issued: ${bill.issuedAt.toISOString()}`,
    `Code: ${bill.verifyCode}`,
  ].join("\n");

  const [base64Logo, base64Qr] = await Promise.all([
    getImageBase64(medicoreLogo),
    QRCode.toDataURL(qrText, { margin: 1, width: 300, errorCorrectionLevel: "M" }),
  ]);

  // --- Header ---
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
  doc.setTextColor(...BL_NAVY);
  doc.text(CLINIC.name, pageWidth / 2, 12, { align: "center" });

  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.5);
  doc.setTextColor(...BL_BLACK);
  doc.text(CLINIC.addressLine1, pageWidth / 2, 16.5, { align: "center" });
  doc.text(CLINIC.addressLine2, pageWidth / 2, 19.5, { align: "center" });

  if (CLINIC.motto) {
    doc.setFont("helvetica", "italic");
    doc.setFontSize(6.5);
    doc.setTextColor(110, 110, 110);
    doc.text(CLINIC.motto, pageWidth / 2, 22.8, { align: "center" });
  }

  doc.setDrawColor(...BL_NAVY);
  doc.setLineWidth(0.6);
  doc.line(marginX, 25.5, pageWidth - marginX, 25.5);

  // --- Title ---
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9.5);
  doc.setTextColor(...BL_NAVY);
  doc.text("PATIENT BILL / STATEMENT OF ACCOUNT", pageWidth / 2, 31, { align: "center" });

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(...BL_BLACK);
  doc.text(`Bill No: ${bill.billNumber}`, marginX, 36.5);
  doc.text(`Date: ${bill.issuedAt.toLocaleString("en-KE")}`, pageWidth - marginX, 36.5, { align: "right" });

  // --- Patient info ---
  autoTable(doc, {
    startY: 39.5,
    margin: { left: marginX, right: marginX },
    pageBreak: "avoid",
    body: [
      ["Patient", bill.patient.full_name || "N/A"],
      ["Hospital No", bill.patient.hospital_number || "N/A"],
      ["Phone", bill.patient.phone || "-"],
      ["Invoices Listed", `${bill.lines.length} invoice(s)`],
    ],
    theme: "grid",
    styles: {
      font: "helvetica",
      fontSize: 7.5,
      cellPadding: 1.3,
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
    startY: doc.lastAutoTable.finalY + 3,
    margin: { top: 14, left: marginX, right: marginX, bottom: 24 },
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
      fontSize: 6.8,
      cellPadding: 1,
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
    startY: doc.lastAutoTable.finalY + 3,
    margin: { left: pageWidth / 2 - 10, right: marginX },
    pageBreak: "avoid",
    body: [["Total Outstanding", formatCurrency(bill.total)]],
    theme: "grid",
    styles: {
      font: "helvetica",
      fontSize: 8.5,
      cellPadding: 1.3,
      lineColor: BL_BORDER,
      lineWidth: 0.2,
      textColor: BL_BLACK,
      fontStyle: "bold",
    },
    columnStyles: { 0: { fillColor: BL_GREY, cellWidth: 34 }, 1: { halign: "right" } },
  });

  // --- Discount / waiver request (filled by hand by the approving officer) ---
  autoTable(doc, {
    startY: doc.lastAutoTable.finalY + 4,
    margin: { left: marginX, right: marginX },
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
      fontSize: 7,
      cellPadding: 2.2,
      lineColor: BL_BORDER,
      lineWidth: 0.2,
      textColor: BL_BLACK,
    },
    headStyles: { fillColor: BL_GREY, textColor: BL_NAVY, fontStyle: "bold", halign: "center" },
    columnStyles: { 0: { fontStyle: "bold", cellWidth: 38, fillColor: BL_GREY } },
  });

  // --- Bottom block: QR + stamp, signatures ---
  const footerLineY = pageHeight - 15;
  const sigY = footerLineY - 12;
  const qrSize = 28;
  const qrX = marginX;
  const qrY = sigY - qrSize - 10;

  if (doc.lastAutoTable.finalY > qrY - 3) doc.addPage();

  doc.addImage(base64Qr, "PNG", qrX, qrY, qrSize, qrSize);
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
  const [result, setResult] = useState(null);

  // Discount / waiver already APPROVED by a doctor / accountant / admin for this
  // patient. Fetched with the outstanding invoices and applied automatically.
  const [approvals, setApprovals] = useState([]);
  const [approvalApplied, setApprovalApplied] = useState(false);
  const [approvalAutoApplied, setApprovalAutoApplied] = useState(false);

  const resetPaymentFields = () => {
    setAmount("");
    setDiscount("");
    setWaiver("");
    setAdjustmentReason("");
    setReferenceNumber("");
    setApprovalApplied(false);
    setApprovalAutoApplied(false);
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
      const doc = await buildBillPdf({ billNumber, issuedAt, verifyCode, patient: selectedPatient, lines, total });
      doc.save(`Bill_${billNumber}.pdf`);
    } catch (err) {
      console.error("Bill error:", err);
      toast.error("Failed to generate bill.");
    } finally {
      setDownloadingBill(false);
    }
  };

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
        apply_approvals: approvalApplied && (discountNum > 0 || waiverNum > 0),
      });
      setResult(payment);
      const refreshed = await getOutstandingInvoicesForPatient(selectedPatient.id);
      setInvoices(refreshed.invoices);
      setApprovals(refreshed.adjustment_approvals || []);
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