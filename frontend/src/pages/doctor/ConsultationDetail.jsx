import { useEffect, useRef, useState } from "react";
import { useParams, useNavigate, useSearchParams, Link } from "react-router-dom";
import { toast } from "../../context/ToastContext";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { getConsultation, saveConsultation, deleteConsultation } from "../../services/api";
import LoadingSpinner from "../../components/LoadingSpinner";
import StatusBadge from "../../components/StatusBadge";
import ConfirmDialog from "../../components/ConfirmDialog";
import { formatDate, formatDateTime, initials } from "../../utils/formatters";
import medicoreLogo from "../../assets/logo.png";

// ---------------------------------------------------------------------------
// PDF — EDIT THESE: clinic details shown on the PDF header/footer
// ---------------------------------------------------------------------------
const CLINIC = {
  name: "WELLNESS MEDICAL CLINIC",
  addressLine1: "P.O BOX 00000-80100, MOMBASA", // <-- your P.O. Box + address
  addressLine2: "Tel: +254 700 000 000  |  Email: info@wellnessmedical.co.ke", // <-- phone + email
  motto: "YOUR HEALTH, OUR PRIORITY", // <-- motto ("" to hide)
  footerName: "Wellness Medical Clinic",
  poweredBy: "Powered by Medicore (www.medicore.com)", // ("" to hide)
};

const PDF_NAVY = [31, 56, 100];
const PDF_GREY = [242, 242, 242];
const PDF_BORDER = [166, 166, 166];
const PDF_BLACK = [0, 0, 0];

// ---------------------------------------------------------------------------
// LAYOUT — fixed-height page frame. Only the table / content areas scroll.
// If the page is slightly too tall or short for your app shell, tweak
// --cd-offset (the combined height of your top bar + page padding).
// ---------------------------------------------------------------------------
const LAYOUT_CSS = `
.cd-page {
  --cd-offset: 96px;
  display: flex;
  flex-direction: column;
  height: calc(100vh - var(--cd-offset));
  height: calc(100dvh - var(--cd-offset));
  min-height: 0;
  overflow: hidden;
}
.cd-page > .page-header { flex-shrink: 0; }
.cd-page .page-header__actions { flex-wrap: wrap; }

.cd-layout {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(260px, 320px) minmax(0, 1fr);
  gap: var(--space-4, 16px);
  overflow: hidden;
}
.cd-sidebar { min-height: 0; min-width: 0; overflow-y: auto; }
.cd-main { min-height: 0; min-width: 0; display: flex; flex-direction: column; }

/* Tab bar: one line, scrolls sideways, edges fade where more tabs are hidden */
.cd-tabs {
  flex-shrink: 0;
  display: flex;
  flex-wrap: nowrap;
  overflow-x: auto;
  overflow-y: hidden;
  white-space: nowrap;
  scrollbar-width: none;
  -ms-overflow-style: none;
  -webkit-overflow-scrolling: touch;
  scroll-behavior: smooth;
}
.cd-tabs::-webkit-scrollbar { display: none; }
.cd-tabs > .tabs__item { flex: 0 0 auto; white-space: nowrap; }
.cd-tabs.fade-right {
  -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 48px), transparent);
  mask-image: linear-gradient(to right, #000 calc(100% - 48px), transparent);
}
.cd-tabs.fade-left {
  -webkit-mask-image: linear-gradient(to right, transparent, #000 48px);
  mask-image: linear-gradient(to right, transparent, #000 48px);
}
.cd-tabs.fade-left.fade-right {
  -webkit-mask-image: linear-gradient(to right, transparent, #000 48px, #000 calc(100% - 48px), transparent);
  mask-image: linear-gradient(to right, transparent, #000 48px, #000 calc(100% - 48px), transparent);
}

.cd-card { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
.cd-card > .card-header { flex-shrink: 0; }
.cd-body { flex: 1; min-height: 0; overflow: auto; }
.cd-body--table { overflow: hidden; }
.cd-body--table .table-scroll { height: 100%; overflow: auto; }
.cd-body--table .data-table thead th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--surface, var(--bg-elevated, #fff));
}

.cd-orders {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-3, 12px);
  overflow: hidden;
}
.cd-orders > .card { min-height: 0; min-width: 0; display: flex; flex-direction: column; overflow: hidden; }
.cd-orders > .card > .card-header { flex-shrink: 0; }
`;

const EDITABLE_FIELDS = [
  ["chief_complaint", "Chief Complaint", 2],
  ["history_of_present_illness", "History of Present Illness", 3],
  ["physical_examination", "Physical Examination", 3],
  ["treatment_plan", "Treatment Plan", 3],
  ["clinical_notes", "Clinical Notes", 2],
];

const fieldsFrom = (cons) =>
  EDITABLE_FIELDS.reduce((acc, [key]) => {
    acc[key] = cons?.[key] || "";
    return acc;
  }, {});

const humanize = (value) => (value ? value.replace(/_/g, " ") : "—");

// Loads the bundled logo asset and returns it as a PNG data URL, plus its
// natural aspect ratio, so it can be embedded in the PDF without distortion.
const loadLogoDataUrl = () =>
  new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0);
        resolve({ dataUrl: canvas.toDataURL("image/png"), ratio: img.naturalWidth / img.naturalHeight });
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = medicoreLogo;
  });

export default function ConsultationDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [consultation, setConsultation] = useState(null);
  const [loading, setLoading] = useState(true);
  const [isEditing, setIsEditing] = useState(searchParams.get("edit") === "1");
  const [form, setForm] = useState({});
  const [saving, setSaving] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [activeTab, setActiveTab] = useState("clinical");
  const tabsRef = useRef(null);
  const [tabFade, setTabFade] = useState({ left: false, right: false });

  const updateTabFade = () => {
    const el = tabsRef.current;
    if (!el) return;
    setTabFade({
      left: el.scrollLeft > 4,
      right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4,
    });
  };

  useEffect(() => {
    updateTabFade();
    window.addEventListener("resize", updateTabFade);
    return () => window.removeEventListener("resize", updateTabFade);
  }, [loading, consultation]);

  useEffect(() => {
    loadConsultation();
  }, [id]);

  const loadConsultation = async () => {
    setLoading(true);
    try {
      const data = await getConsultation(id);
      setConsultation(data);
      setForm(fieldsFrom(data));
    } catch (err) {
      toast.error(err.message || "Failed to load consultation");
      navigate("/doctor/consultations");
    } finally {
      setLoading(false);
    }
  };

  const handleChange = (e) => {
    const { name, value } = e.target;
    setForm((prev) => ({ ...prev, [name]: value }));
  };

  const setEditMode = (value) => {
    setIsEditing(value);
    if (value) {
      searchParams.set("edit", "1");
    } else {
      searchParams.delete("edit");
    }
    setSearchParams(searchParams, { replace: true });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const updated = await saveConsultation(id, form);
      setConsultation(updated);
      setForm(fieldsFrom(updated));
      setEditMode(false);
      toast.success("Consultation updated successfully");
    } catch (err) {
      toast.error(err.message || "Failed to update consultation");
    } finally {
      setSaving(false);
    }
  };

  const handleCancelEdit = () => {
    setForm(fieldsFrom(consultation));
    setEditMode(false);
  };

  const confirmDelete = async () => {
    setDeleting(true);
    try {
      await deleteConsultation(id);
      toast.success("Consultation deleted successfully");
      navigate("/doctor/consultations");
    } catch (err) {
      toast.error(err.message || "Failed to delete consultation");
      setDeleting(false);
      setShowConfirm(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (!consultation) return;
    setDownloading(true);
    try {
      const logo = await loadLogoDataUrl();

      const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
      const pageWidth = doc.internal.pageSize.getWidth(); // 210
      const pageHeight = doc.internal.pageSize.getHeight(); // 297
      const M = 12; // page margin
      const cw = pageWidth - M * 2; // content width
      const footerLineY = pageHeight - 14;
      const bottomLimit = pageHeight - 22; // content never runs into the footer
      const year = new Date().getFullYear();

      let y = 0;
      const ensureSpace = (needed) => {
        if (y + needed > bottomLimit) {
          doc.addPage();
          y = 18;
        }
      };

      // ---- Header: logo (left), clinic details (centre), generated date (right) ----
      if (logo?.dataUrl) {
        const maxH = 21;
        const maxW = 34;
        let h = maxH;
        let w = h * logo.ratio;
        if (w > maxW) {
          w = maxW;
          h = w / logo.ratio;
        }
        doc.addImage(logo.dataUrl, "PNG", M, 9, w, h);
      }

      doc.setFont("helvetica", "bold");
      doc.setFontSize(18);
      doc.setTextColor(...PDF_NAVY);
      doc.text(CLINIC.name, pageWidth / 2, 17, { align: "center" });

      doc.setFont("helvetica", "normal");
      doc.setFontSize(8);
      doc.setTextColor(...PDF_BLACK);
      doc.text(`${CLINIC.addressLine1}   |   ${CLINIC.addressLine2}`, pageWidth / 2, 23, { align: "center" });

      if (CLINIC.motto) {
        doc.setFont("helvetica", "italic");
        doc.setFontSize(7.5);
        doc.setTextColor(110, 110, 110);
        doc.text(CLINIC.motto, pageWidth / 2, 27.5, { align: "center" });
      }

      doc.setFont("helvetica", "normal");
      doc.setFontSize(7);
      doc.setTextColor(110, 110, 110);
      doc.text(
        `Generated ${new Date().toLocaleDateString("en-KE", { year: "numeric", month: "long", day: "numeric" })}`,
        pageWidth - M,
        12,
        { align: "right" }
      );

      doc.setDrawColor(...PDF_NAVY);
      doc.setLineWidth(0.6);
      doc.line(M, 34, pageWidth - M, 34);

      // ---- Title ----
      doc.setFont("helvetica", "bold");
      doc.setFontSize(10.5);
      doc.setTextColor(...PDF_NAVY);
      doc.text("CONSULTATION REPORT", pageWidth / 2, 41, { align: "center" });

      // ---- Patient summary: bordered table with grey label cells ----
      const labelW = 32;
      const valW = (cw - labelW * 2) / 2;
      autoTable(doc, {
        startY: 46,
        margin: { left: M, right: M },
        theme: "grid",
        body: [
          ["Patient", consultation.patient_name || "—", "Status", humanize(consultation.status)],
          [
            "Attending Doctor",
            consultation.doctor_name || "—",
            "Started",
            consultation.started_at ? formatDate(consultation.started_at) : "—",
          ],
          [
            "Visit Reference",
            consultation.visit || "—",
            "Completed",
            consultation.completed_at ? formatDate(consultation.completed_at) : "—",
          ],
        ],
        styles: {
          font: "helvetica",
          fontSize: 8,
          cellPadding: 1.8,
          lineColor: PDF_BORDER,
          lineWidth: 0.2,
          textColor: PDF_BLACK,
          overflow: "linebreak",
        },
        columnStyles: {
          0: { fontStyle: "bold", cellWidth: labelW, fillColor: PDF_GREY },
          1: { cellWidth: valW },
          2: { fontStyle: "bold", cellWidth: labelW, fillColor: PDF_GREY },
          3: { cellWidth: valW },
        },
      });
      y = doc.lastAutoTable.finalY + 8;

      // ---- Section heading: bold navy title + thin rule ----
      const sectionHeading = (title) => {
        doc.setFont("helvetica", "bold");
        doc.setFontSize(9.5);
        doc.setTextColor(...PDF_NAVY);
        doc.text(title.toUpperCase(), M, y);
        doc.setDrawColor(...PDF_BORDER);
        doc.setLineWidth(0.2);
        doc.line(M, y + 1.8, pageWidth - M, y + 1.8);
      };

      const addSection = (title, content) => {
        ensureSpace(16);
        sectionHeading(title);
        y += 6.5;

        doc.setFont("helvetica", "normal");
        doc.setFontSize(8.5);
        doc.setTextColor(...PDF_BLACK);
        const text = content && content.trim() ? content : "None recorded";
        const lines = doc.splitTextToSize(text, cw);
        const lineH = 4.2;
        // Write the lines one by one so long notes flow across pages cleanly
        lines.forEach((line) => {
          ensureSpace(lineH + 2);
          doc.text(line, M, y);
          y += lineH;
        });
        y += 6;
      };

      const addTableSection = (title, head, body) => {
        ensureSpace(24);
        sectionHeading(title);
        y += 4;
        autoTable(doc, {
          startY: y,
          margin: { top: 14, left: M, right: M, bottom: 22 },
          head: [head],
          body,
          theme: "grid",
          styles: {
            font: "helvetica",
            fontSize: 8,
            cellPadding: 1.8,
            lineColor: [191, 191, 191],
            lineWidth: 0.2,
            textColor: PDF_BLACK,
            overflow: "linebreak",
          },
          headStyles: { fillColor: PDF_NAVY, textColor: [255, 255, 255], fontStyle: "bold", lineColor: PDF_NAVY },
          alternateRowStyles: { fillColor: PDF_GREY },
        });
        y = doc.lastAutoTable.finalY + 8;
      };

      addSection("Chief Complaint", consultation.chief_complaint);
      addSection("History of Present Illness", consultation.history_of_present_illness);
      addSection("Physical Examination", consultation.physical_examination);
      addSection("Treatment Plan", consultation.treatment_plan);
      addSection("Clinical Notes", consultation.clinical_notes);

      if (consultation.diagnoses?.length) {
        addTableSection(
          "Diagnoses",
          ["Code", "Description", "Primary"],
          consultation.diagnoses.map((d) => [d.code, d.description, d.is_primary ? "Yes" : ""])
        );
      }

      if (consultation.prescriptions?.length) {
        addTableSection(
          "Prescriptions",
          ["Medicine", "Dosage", "Frequency", "Duration", "Qty", "Instructions", "Dispensed"],
          consultation.prescriptions.map((rx) => [
            rx.medicine_name,
            rx.dosage,
            rx.frequency || "—",
            rx.duration || "—",
            rx.quantity,
            rx.instructions || "—",
            rx.is_dispensed ? "Yes" : "No",
          ])
        );
      }

      if (consultation.procedures?.length) {
        addTableSection(
          "Procedures Performed",
          ["Description", "Amount", "Performed By", "Time"],
          consultation.procedures.map((p) => [
            p.description,
            `KES ${p.amount}`,
            p.performed_by_name || "—",
            p.performed_at ? formatDateTime(p.performed_at) : "—",
          ])
        );
      }

      if (consultation.lab_orders?.length) {
        addTableSection(
          "Lab Orders",
          ["Test", "Status", "Paid"],
          consultation.lab_orders.map((o) => [o.test_name, humanize(o.status), o.is_paid ? "Yes" : "No"])
        );
      }

      if (consultation.radiology_orders?.length) {
        addTableSection(
          "Radiology Orders",
          ["Test", "Status", "Paid"],
          consultation.radiology_orders.map((o) => [o.test_name, humanize(o.status), o.is_paid ? "Yes" : "No"])
        );
      }

      // ---- Doctor's signature, official stamp and date signed ----
      ensureSpace(52);
      y += 2;
      sectionHeading("Doctor Signature & Authorization");
      y += 8;

      const gap = 6;
      const colW = (cw - gap * 2) / 3;
      const col2X = M + colW + gap;
      const col3X = col2X + colW + gap;

      // Column 1: attending doctor + signature line
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.5);
      doc.setTextColor(100, 100, 100);
      doc.text("ATTENDING DOCTOR", M, y);

      doc.setFontSize(9);
      doc.setTextColor(...PDF_BLACK);
      doc.text(consultation.doctor_name || "Dr. —", M, y + 6);

      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.5);
      doc.setTextColor(100, 100, 100);
      doc.text("Medical Practitioner", M, y + 10.5);

      doc.setDrawColor(...PDF_BLACK);
      doc.setLineWidth(0.25);
      doc.line(M, y + 24, M + colW, y + 24);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.5);
      doc.setTextColor(...PDF_BLACK);
      doc.text("Doctor's Signature", M, y + 28);

      // Column 2: official stamp box
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.5);
      doc.setTextColor(100, 100, 100);
      doc.text("OFFICIAL CLINIC STAMP", col2X, y);
      doc.setDrawColor(...PDF_BLACK);
      doc.setLineWidth(0.25);
      doc.rect(col2X, y + 3, colW, 24);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(6.5);
      doc.setTextColor(120, 120, 120);
      doc.text("(Stamp here)", col2X + colW / 2, y + 16, { align: "center" });

      // Column 3: date & time signed
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.5);
      doc.setTextColor(100, 100, 100);
      doc.text("DATE & TIME SIGNED", col3X, y);

      doc.setFont("helvetica", "normal");
      doc.setFontSize(9);
      doc.setTextColor(...PDF_BLACK);
      doc.text(formatDate(consultation.completed_at || new Date().toISOString()), col3X, y + 6);

      doc.setDrawColor(...PDF_BLACK);
      doc.setLineWidth(0.25);
      doc.line(col3X, y + 24, col3X + colW, y + 24);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.5);
      doc.text("Date", col3X, y + 28);

      y += 34;

      // ---- FOOTER on every page ----
      const totalPdfPages = doc.internal.getNumberOfPages();
      for (let p = 1; p <= totalPdfPages; p++) {
        doc.setPage(p);

        doc.setDrawColor(...PDF_BLACK);
        doc.setLineWidth(0.15);
        doc.line(M, footerLineY, pageWidth - M, footerLineY);

        doc.setFont("helvetica", "bold");
        doc.setFontSize(6);
        doc.setTextColor(...PDF_BLACK);
        doc.text(`© ${year} ${CLINIC.footerName}. All rights reserved.`, M, footerLineY + 4);

        doc.setFont("helvetica", "normal");
        doc.setFontSize(6);
        doc.text(`Page ${p} of ${totalPdfPages}`, pageWidth / 2, footerLineY + 4, { align: "center" });

        if (CLINIC.poweredBy) {
          doc.setFont("helvetica", "italic");
          doc.setFontSize(5.5);
          doc.setTextColor(90, 90, 90);
          doc.text(CLINIC.poweredBy, pageWidth - M, footerLineY + 4, { align: "right" });
        }

        doc.setFont("helvetica", "normal");
        doc.setFontSize(5.2);
        doc.setTextColor(90, 90, 90);
        doc.text(
          `This document is the property of ${CLINIC.footerName}. It contains confidential medical information. Duplication or unauthorized printing is prohibited.`,
          M,
          footerLineY + 7.5
        );
      }

      const safeName = (consultation.patient_name || "patient").replace(/[^a-z0-9]+/gi, "_");
      const dateStr = new Date().toISOString().slice(0, 10);
      doc.save(`consultation_${safeName}_${dateStr}.pdf`);
    } catch (err) {
      console.error("PDF generation failed:", err);
      toast.error("Failed to generate PDF");
    } finally {
      setDownloading(false);
    }
  };

  if (loading) return <LoadingSpinner />;
  if (!consultation) return null;

  const tabs = [
    { id: "clinical", label: "Clinical Notes", icon: "bi-file-text" },
    { id: "diagnoses", label: "Diagnoses", icon: "bi-clipboard-check" },
    { id: "prescriptions", label: "Prescriptions", icon: "bi-capsule" },
    { id: "procedures", label: "Procedures", icon: "bi-heart-pulse" },
    { id: "orders", label: "Orders", icon: "bi-list-ul" },
  ];

  return (
    <div className="cd-page">
      <style>{LAYOUT_CSS}</style>

      <div className="page-header">
        <div>
          <div className="page-eyebrow">Doctor</div>
          <h1 className="page-title">{consultation.patient_name}</h1>
          <p className="page-subtitle">Consultation on {formatDate(consultation.started_at)}</p>
        </div>
        <div className="page-header__actions">
          <StatusBadge status={consultation.status} />
          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleDownloadPdf}
            disabled={downloading}
            title="Download a formatted PDF of this consultation"
          >
            {downloading ? (
              <span className="spinner-border spinner-border-sm" />
            ) : (
              <>
                <i className="bi bi-file-earmark-pdf  me-1"></i>
                Download PDF
              </>
            )}
          </button>
          {!isEditing ? (
            <>
              <button type="button" className="btn btn-primary" onClick={() => setEditMode(true)}>
                <i className="bi bi-pencil  me-1"></i>
                Edit
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => setShowConfirm(true)}
                disabled={deleting}
              >
                <i className="bi bi-trash  me-1"></i>
                Delete
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-secondary" onClick={handleCancelEdit} disabled={saving}>
                Cancel
              </button>
              <button type="button" className="btn btn-success" onClick={handleSave} disabled={saving}>
                {saving ? (
                  <span className="spinner-border spinner-border-sm" />
                ) : (
                  <>
                    <i className="bi bi-save  me-1"></i>
                    Save Changes
                  </>
                )}
              </button>
            </>
          )}
          <Link to="/doctor/consultations" className="btn btn-secondary">
            <i className="bi bi-arrow-left  me-1"></i>
            Back to List
          </Link>
        </div>
      </div>

      <div className="cd-layout">
        {/* Sidebar */}
        <div className="cd-sidebar">
          <div className="card">
            <div className="card-body text-center">
              <span className="avatar avatar-xl mb-3" style={{ fontSize: "2.5rem" }}>
                {initials(consultation.patient_name) || "?"}
              </span>
              <h5 className="mb-0">{consultation.patient_name}</h5>
              <p className="text-muted text-sm">@{consultation.visit || "No visit"}</p>
              <div className="flex justify-content-center gap-2" style={{ flexWrap: "wrap" }}>
                <StatusBadge status={consultation.status} />
              </div>
              <hr />
              <div className="text-start">
                <div className="info-item">
                  <div className="info-item__label">Doctor</div>
                  <div className="info-item__value">{consultation.doctor_name || "—"}</div>
                </div>
                <div className="info-item" style={{ marginTop: "var(--space-3)" }}>
                  <div className="info-item__label">Started</div>
                  <div className="info-item__value">{consultation.started_at ? formatDate(consultation.started_at) : "—"}</div>
                </div>
                <div className="info-item" style={{ marginTop: "var(--space-3)" }}>
                  <div className="info-item__label">Completed</div>
                  <div className="info-item__value">{consultation.completed_at ? formatDate(consultation.completed_at) : "—"}</div>
                </div>
                <div className="info-item" style={{ marginTop: "var(--space-3)" }}>
                  <div className="info-item__label">Visit Reference</div>
                  <div className="info-item__value">{consultation.visit || "—"}</div>
                </div>
                <div className="info-item" style={{ marginTop: "var(--space-3)" }}>
                  <div className="info-item__label">Diagnoses</div>
                  <div className="info-item__value">
                    <span className="badge badge-primary">{consultation.diagnoses?.length || 0}</span>
                  </div>
                </div>
                <div className="info-item" style={{ marginTop: "var(--space-3)" }}>
                  <div className="info-item__label">Prescriptions</div>
                  <div className="info-item__value">
                    <span className="badge badge-primary">{consultation.prescriptions?.length || 0}</span>
                  </div>
                </div>
                <div className="info-item" style={{ marginTop: "var(--space-3)" }}>
                  <div className="info-item__label">Procedures</div>
                  <div className="info-item__value">
                    <span className="badge badge-primary">{consultation.procedures?.length || 0}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Main Content */}
        <div className="cd-main">
          {/* Tabs */}
          <div
            ref={tabsRef}
            onScroll={updateTabFade}
            className={`tabs cd-tabs${tabFade.left ? " fade-left" : ""}${tabFade.right ? " fade-right" : ""}`}
            style={{ marginBottom: "var(--space-3)" }}
          >
            {tabs.map((tab) => (
              <button
                key={tab.id}
                className={`tabs__item ${activeTab === tab.id ? "is-active" : ""}`}
                onClick={(e) => {
                  setActiveTab(tab.id);
                  e.currentTarget.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
                }}
              >
                <i className={`bi ${tab.icon}  me-1`}></i>
                {tab.label}
              </button>
            ))}
          </div>

          {/* Clinical Notes Tab */}
          {activeTab === "clinical" && (
            <div className="card cd-card">
              <div className="card-header">
                <h5 className="card-title">Clinical Notes</h5>
                {isEditing && (
                  <span className="badge badge-warning">
                    <span className="badge-dot"></span>
                    Editing Mode
                  </span>
                )}
              </div>
              <div className="card-body cd-body">
                {EDITABLE_FIELDS.map(([key, label, rows]) => (
                  <div className="field" key={key}>
                    <label className="field-label">{label}</label>
                    {isEditing ? (
                      <textarea
                        name={key}
                        className="textarea"
                        rows={rows}
                        value={form[key]}
                        onChange={handleChange}
                      />
                    ) : (
                      <p className="mb-0">
                        {consultation[key] || <span className="text-tertiary">— none recorded —</span>}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Diagnoses Tab */}
          {activeTab === "diagnoses" && (
            <div className="card cd-card">
              <div className="card-header">
                <h5 className="card-title">Diagnoses</h5>
                <span className="badge badge-primary">{consultation.diagnoses?.length || 0}</span>
              </div>
              <div className="card-body cd-body">
                {consultation.diagnoses?.length ? (
                  <div className="flex flex-wrap gap-2">
                    {consultation.diagnoses.map((d) => (
                      <div key={d.id} className={`diagnosis-chip ${d.is_primary ? "is-primary" : ""}`}>
                        <span className="diagnosis-chip__code">{d.code}</span>
                        <span>{d.description}</span>
                        {d.is_primary && <span className="badge badge-primary">Primary</span>}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="empty-state">
                    <div className="empty-state__icon">
                      <i className="bi bi-clipboard-check"></i>
                    </div>
                    <h3 className="empty-state__title">No diagnoses recorded</h3>
                    <p className="empty-state__desc">Diagnoses will appear here once added.</p>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Prescriptions Tab */}
          {activeTab === "prescriptions" && (
            <div className="card cd-card">
              <div className="card-header">
                <h5 className="card-title">Prescriptions</h5>
                <span className="badge badge-primary">{consultation.prescriptions?.length || 0}</span>
              </div>
              <div className="card-body p-0 cd-body cd-body--table">
                {consultation.prescriptions?.length ? (
                  <div className="table-scroll">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Medicine</th>
                          <th>Dosage</th>
                          <th>Frequency</th>
                          <th>Duration</th>
                          <th>Qty</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {consultation.prescriptions.map((rx) => (
                          <tr key={rx.id}>
                            <td className="cell-primary">{rx.medicine_name}</td>
                            <td>{rx.dosage}</td>
                            <td>{rx.frequency || "—"}</td>
                            <td>{rx.duration || "—"}</td>
                            <td className="cell-numeric">{rx.quantity}</td>
                            <td>
                              <StatusBadge status={rx.is_dispensed ? "DISPENSED" : "PENDING"} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="empty-state">
                    <div className="empty-state__icon">
                      <i className="bi bi-capsule"></i>
                    </div>
                    <h3 className="empty-state__title">No prescriptions</h3>
                    <p className="empty-state__desc">Prescriptions will appear here once added.</p>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Procedures Tab */}
          {activeTab === "procedures" && (
            <div className="card cd-card">
              <div className="card-header">
                <h5 className="card-title">Procedures Performed</h5>
                <span className="badge badge-primary">{consultation.procedures?.length || 0}</span>
              </div>
              <div className="card-body p-0 cd-body cd-body--table">
                {consultation.procedures?.length ? (
                  <div className="table-scroll">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Description</th>
                          <th>Amount</th>
                          <th>Performed By</th>
                          <th>Time</th>
                        </tr>
                      </thead>
                      <tbody>
                        {consultation.procedures.map((p) => (
                          <tr key={p.id}>
                            <td className="cell-primary">{p.description}</td>
                            <td>KES {p.amount}</td>
                            <td>{p.performed_by_name || "—"}</td>
                            <td>{p.performed_at ? formatDateTime(p.performed_at) : "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="empty-state">
                    <div className="empty-state__icon">
                      <i className="bi bi-heart-pulse"></i>
                    </div>
                    <h3 className="empty-state__title">No procedures recorded</h3>
                    <p className="empty-state__desc">Procedures performed during this consultation will appear here.</p>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Orders Tab */}
          {activeTab === "orders" && (
            <div className="cd-orders">
              <div className="card">
                <div className="card-header">
                  <h6 className="mb-0">Lab Orders</h6>
                  <span className="badge badge-primary">{consultation.lab_orders?.length || 0}</span>
                </div>
                <div className="card-body p-0 cd-body cd-body--table">
                  {consultation.lab_orders?.length ? (
                    <div className="table-scroll">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Test</th>
                            <th>Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {consultation.lab_orders.map((o) => (
                            <tr key={o.id}>
                              <td className="cell-primary">{o.test_name}</td>
                              <td>
                                <StatusBadge status={o.status} />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="empty-state" style={{ padding: "var(--space-4)" }}>
                      <div className="empty-state__icon">
                        <i className="bi bi-list-ul"></i>
                      </div>
                      <h3 className="empty-state__title">No lab orders</h3>
                      <p className="empty-state__desc">Lab orders will appear here once added.</p>
                    </div>
                  )}
                </div>
              </div>

              <div className="card">
                <div className="card-header">
                  <h6 className="mb-0">Radiology Orders</h6>
                  <span className="badge badge-primary">{consultation.radiology_orders?.length || 0}</span>
                </div>
                <div className="card-body p-0 cd-body cd-body--table">
                  {consultation.radiology_orders?.length ? (
                    <div className="table-scroll">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Test</th>
                            <th>Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {consultation.radiology_orders.map((o) => (
                            <tr key={o.id}>
                              <td className="cell-primary">{o.test_name}</td>
                              <td>
                                <StatusBadge status={o.status} />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="empty-state" style={{ padding: "var(--space-4)" }}>
                      <div className="empty-state__icon">
                        <i className="bi bi-list-ul"></i>
                      </div>
                      <h3 className="empty-state__title">No radiology orders</h3>
                      <p className="empty-state__desc">Radiology orders will appear here once added.</p>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        show={showConfirm}
        onClose={() => setShowConfirm(false)}
        onConfirm={confirmDelete}
        title="Delete Consultation"
        message={`Are you sure you want to delete the consultation record for ${consultation.patient_name}? This action cannot be undone.`}
        variant="danger"
      />
    </div>
  );
}