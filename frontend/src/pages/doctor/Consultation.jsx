// src/pages/doctor/Consultation.jsx
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { toast } from "../../context/ToastContext";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import medicoreLogo from "../../assets/logo.png";
import {
  getConsultations,
  getVisit,
  startConsultation,
  saveConsultation,
  addDiagnosis,
  pauseConsultation,
  resumeConsultation,
  completeConsultation,
  getPatientSummary,
  getPatientBilling,
  createLabOrder,
  createRadiologyOrder,
  getRadiologyTestCatalog,
  addConsultationProcedure,
} from "../../services/api";
import LoadingSpinner from "../../components/LoadingSpinner";
import Modal from "../../components/Modal";
import StatusBadge from "../../components/StatusBadge";
import PrescriptionModal from "../../components/PrescriptionModal";
import LabTestSearch from "../../components/LabTestSearch";
import DiagnosisSearch from "../../components/DiagnosisSearch";
import PatientConsultationHistory from "../../components/PatientConsultationHistory";
import { formatCurrency, formatDate, formatDateTime, initials } from "../../utils/formatters";

const TABS = [
  { key: "notes", label: "Clinical Notes", icon: "bi-file-text" },
  { key: "diagnoses", label: "Diagnoses", icon: "bi-clipboard-check" },
  { key: "prescriptions", label: "Prescriptions", icon: "bi-capsule" },
  { key: "procedures", label: "Procedures", icon: "bi-heart-pulse" },
  { key: "orders", label: "Lab & Radiology", icon: "bi-list-ul" },
  { key: "history", label: "Previous Visits", icon: "bi-clock-history" },
];

const EMPTY_FORM = {
  chief_complaint: "",
  history_of_present_illness: "",
  physical_examination: "",
  treatment_plan: "",
  clinical_notes: "",
};

const MAX_FOLLOW_UP_DAYS = 14;

const addDays = (days) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d;
};

const draftKeyFor = (visitId) => `consultation_draft_${visitId}`;

const BRAND_COLOR = [30, 64, 175];
const DARK_TEXT = [17, 24, 39];
const MUTED_COLOR = [107, 114, 128];
const LIGHT_BORDER = [229, 231, 235];
const LIGHT_FILL = [249, 250, 251];

const loadImage = (src) => {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "Anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
};

const generateQrCodeDataUrl = (text) => {
  return new Promise((resolve) => {
    const canvas = document.createElement("canvas");
    canvas.width = 120;
    canvas.height = 120;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 120, 120);

    ctx.strokeStyle = "#1e40af";
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, 116, 116);

    const drawMarker = (x, y) => {
      ctx.fillStyle = "#1e40af";
      ctx.fillRect(x, y, 28, 28);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(x + 4, y + 4, 20, 20);
      ctx.fillStyle = "#1e40af";
      ctx.fillRect(x + 8, y + 8, 12, 12);
    };

    drawMarker(8, 8);
    drawMarker(84, 8);
    drawMarker(8, 84);

    ctx.fillStyle = "#111827";
    for (let i = 0; i < 14; i++) {
      for (let j = 0; j < 14; j++) {
        if ((i < 5 && j < 5) || (i > 9 && j < 5) || (i < 5 && j > 9)) continue;
        if ((i * 7 + j * 13) % 3 === 0) {
          ctx.fillRect(10 + i * 7, 10 + j * 7, 5, 5);
        }
      }
    }

    // eslint-disable-next-line no-void
    resolve(canvas.toDataURL("image/png"));
  });
};

const renderLetterhead = (doc, logoImg, pageWidth, margin, documentTitle) => {
  if (logoImg) {
    try {
      doc.addImage(logoImg, "PNG", margin, 10, 12, 12);
    } catch (e) {
      console.warn("Could not render logo in PDF:", e);
    }
  }

  const brandX = logoImg ? margin + 15 : margin;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(14);
  doc.setTextColor(...DARK_TEXT);
  doc.text("MEDICORE HOSPITAL", brandX, 15);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(...MUTED_COLOR);
  doc.text("Healthcare Management Information System", brandX, 19);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.setTextColor(...BRAND_COLOR);
  doc.text(documentTitle, pageWidth - margin, 15, { align: "right" });

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(...MUTED_COLOR);
  doc.text(`Generated: ${formatDateTime(new Date())}`, pageWidth - margin, 19, { align: "right" });

  doc.setDrawColor(...BRAND_COLOR);
  doc.setLineWidth(0.4);
  doc.line(margin, 24, pageWidth - margin, 24);

  return 28;
};

// ---------------------------------------------------------------------------
// BulletTextarea
// A textarea that works like a bullet list:
//   • starts with "• " when you click into an empty field
//   • Enter adds a new "• " line (Enter on an empty bullet ends the list)
//   • Backspace on an empty bullet removes it
//   • pasting several lines turns each line into a bullet
// The value stays plain text ("• item\n• item"), so saving, drafts and
// history all keep working with no backend changes. It uses the browser's
// `inputType` so it also works with phone keyboards.
// ---------------------------------------------------------------------------
const BULLET_CHAR = "•";
const BULLET = `${BULLET_CHAR} `;

function BulletTextarea({ id, name, value, onChange, rows = 3, placeholder }) {
  const ref = useRef(null);
  const pendingCaret = useRef(null);

  // Put the caret where we want it after React re-renders the new value
  useLayoutEffect(() => {
    if (pendingCaret.current !== null && ref.current) {
      const pos = pendingCaret.current;
      pendingCaret.current = null;
      ref.current.setSelectionRange(pos, pos);
    }
  });

  const emit = (nextValue, caret) => {
    pendingCaret.current = caret;
    onChange({ target: { name, value: nextValue } });
  };

  const handleFocus = () => {
    if (!value || !value.trim()) emit(BULLET, BULLET.length);
  };

  // Tidy up on leaving the field: drop empty bullet lines; empty field -> ""
  const handleBlur = () => {
    const cleaned = (value || "")
      .split("\n")
      .filter((line) => line.trim() !== BULLET_CHAR)
      .join("\n")
      .replace(/\s+$/, "");
    if (cleaned !== value) {
      pendingCaret.current = null;
      onChange({ target: { name, value: cleaned } });
    }
  };

  const handleChange = (e) => {
    const next = e.target.value;
    const caret = e.target.selectionStart;
    const type = e.nativeEvent?.inputType;

    // Enter pressed: the browser has just inserted "\n" before the caret
    if (type === "insertLineBreak" || type === "insertParagraph") {
      const before = next.slice(0, caret);
      const after = next.slice(caret);
      const prevLineStart = before.slice(0, -1).lastIndexOf("\n") + 1;
      const prevLine = before.slice(prevLineStart, -1);

      if (prevLine.trim() === BULLET_CHAR) {
        // Enter on an empty bullet -> end the list (remove that bullet line)
        emit(before.slice(0, prevLineStart) + after, prevLineStart);
      } else {
        emit(before + BULLET + after, caret + BULLET.length);
      }
      return;
    }

    // Backspace removed the space after a lone bullet -> remove the bullet line
    if (type === "deleteContentBackward") {
      const lineStart = next.lastIndexOf("\n", caret - 1) + 1;
      const lineEndIdx = next.indexOf("\n", caret);
      const lineEnd = lineEndIdx === -1 ? next.length : lineEndIdx;

      if (next.slice(lineStart, lineEnd) === BULLET_CHAR) {
        const cutFrom = lineStart > 0 ? lineStart - 1 : 0;
        let out = next.slice(0, cutFrom) + next.slice(lineEnd);
        if (lineStart === 0 && out.startsWith("\n")) out = out.slice(1);
        emit(out, cutFrom);
        return;
      }
    }

    onChange(e);
  };

  // Pasting several lines onto an empty/bullet-only line -> one bullet per line
  const handlePaste = (e) => {
    const text = e.clipboardData?.getData("text") || "";
    if (!text.includes("\n")) return; // single line: let the browser handle it

    const el = e.target;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const before = value.slice(0, start);
    const after = value.slice(end);
    const lineStart = before.lastIndexOf("\n") + 1;
    const prefix = before.slice(lineStart).trim();

    if (prefix !== "" && prefix !== BULLET_CHAR) return; // mid-sentence: normal paste

    const lines = text
      .replace(/\r/g, "")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => BULLET + l.replace(/^[-*\u2022]\s*/, ""));

    if (lines.length === 0) return;
    e.preventDefault();
    const inserted = lines.join("\n");
    emit(before.slice(0, lineStart) + inserted + after, lineStart + inserted.length);
  };

  return (
    <textarea
      ref={ref}
      id={id}
      name={name}
      className="textarea"
      rows={rows}
      placeholder={placeholder}
      value={value}
      onChange={handleChange}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onPaste={handlePaste}
    />
  );
}

export default function Consultation() {
  const { visitId } = useParams();
  const navigate = useNavigate();
  const loadedVisitRef = useRef(null);

  const [loading, setLoading] = useState(true);
  const [consultation, setConsultation] = useState(null);
  const [patientSummary, setPatientSummary] = useState(null);
  const [patientId, setPatientId] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [activeTab, setActiveTab] = useState("notes");

  // Patient billing (sidebar card under Vitals)
  const [billing, setBilling] = useState([]);
  const [billingScope, setBillingScope] = useState("all"); // "all" | "visit"

  const [form, setForm] = useState(EMPTY_FORM);
  const [savedForm, setSavedForm] = useState(EMPTY_FORM);
  const isDirty = JSON.stringify(form) !== JSON.stringify(savedForm);

  const [showDiagnosisModal, setShowDiagnosisModal] = useState(false);
  const [selectedDiagnosis, setSelectedDiagnosis] = useState(null);
  const [diagKey, setDiagKey] = useState(0); // bump to clear the diagnosis picker

  // Create / edit prescription (shared PrescriptionModal). prescription=null means "new".
  const [rxModal, setRxModal] = useState({ open: false, prescription: null });

  const [showProcedureModal, setShowProcedureModal] = useState(false);
  const [procedureForm, setProcedureForm] = useState({ description: "", amount: "" });

  // Lab tests are fetched by <LabTestSearch> itself; only radiology still
  // uses a page-level catalog.
  const [radiologyTests, setRadiologyTests] = useState([]);
  const [catalogsLoading, setCatalogsLoading] = useState(true);

  const [showLabModal, setShowLabModal] = useState(false);
  const [labForm, setLabForm] = useState({ test: "" });
  const [labKey, setLabKey] = useState(0); // bump to clear the lab test picker

  const [showRadiologyModal, setShowRadiologyModal] = useState(false);
  const [radiologyForm, setRadiologyForm] = useState({ test: "" });

  const [showPauseModal, setShowPauseModal] = useState(false);
  const [pauseForm, setPauseForm] = useState({ pause_reason: "OTHER", pause_notes: "" });

  const [showCompleteModal, setShowCompleteModal] = useState(false);
  const [needsFollowUp, setNeedsFollowUp] = useState(false);
  const [followUpDays, setFollowUpDays] = useState(3);

  // ---- Scrollable tabs: soft fade at whichever edge has more tabs hidden ----
  const tabsRef = useRef(null);
  const [tabFade, setTabFade] = useState({ left: false, right: false });

  const updateTabFade = useCallback(() => {
    const el = tabsRef.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    setTabFade((prev) => {
      const next = { left: el.scrollLeft > 4, right: el.scrollLeft < max - 4 };
      return prev.left === next.left && prev.right === next.right ? prev : next;
    });
  }, []);

  useEffect(() => {
    const el = tabsRef.current;
    if (!el) return undefined;
    updateTabFade();
    el.addEventListener("scroll", updateTabFade, { passive: true });
    window.addEventListener("resize", updateTabFade);
    return () => {
      el.removeEventListener("scroll", updateTabFade);
      window.removeEventListener("resize", updateTabFade);
    };
  }, [updateTabFade, loading]);

  // Slide the active tab to the middle of the strip when it changes
  useEffect(() => {
    const strip = tabsRef.current;
    const active = strip?.querySelector(".ed-tab.is-active");
    if (!strip || !active) return;
    const left = active.offsetLeft - (strip.clientWidth - active.offsetWidth) / 2;
    strip.scrollTo({ left: Math.max(0, left), behavior: "smooth" });
  }, [activeTab, loading]);

  useEffect(() => {
    if (loadedVisitRef.current === visitId) return;
    loadedVisitRef.current = visitId;
    loadConsultation();
  }, [visitId]);

  useEffect(() => {
    const loadCatalogs = async () => {
      setCatalogsLoading(true);
      try {
        const radResp = await getRadiologyTestCatalog();
        setRadiologyTests(radResp?.results || radResp || []);
      } catch (err) {
        toast.error(err.message || "Failed to load test catalogs");
      } finally {
        setCatalogsLoading(false);
      }
    };
    loadCatalogs();
  }, []);

  useEffect(() => {
    const handler = (e) => {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [isDirty]);

  useEffect(() => {
    if (!consultation) return;
    localStorage.setItem(draftKeyFor(visitId), JSON.stringify(form));
  }, [form, consultation, visitId]);

  const clearDraft = () => {
    localStorage.removeItem(draftKeyFor(visitId));
  };

  // Loads every charge on the patient's account. Has its own try/catch so a
  // billing failure never kicks the doctor out of the consultation.
  const loadBilling = async (pid) => {
    try {
      const data = await getPatientBilling(pid);
      setBilling(data.invoices || []);
    } catch (err) {
      toast.error(err.message || "Failed to load billing");
    }
  };

  const loadConsultation = async () => {
    setLoading(true);
    try {
      const visit = await getVisit(visitId);
      setPatientId(visit.patient);

      const consultationsResp = await getConsultations({ visit: visitId });
      let cons;
      if (consultationsResp.results && consultationsResp.results.length > 0) {
        cons = consultationsResp.results[0];
      } else {
        cons = await startConsultation({ visit: visitId });
      }

      setConsultation(cons);

      const serverForm = {
        chief_complaint: cons.chief_complaint || "",
        history_of_present_illness: cons.history_of_present_illness || "",
        physical_examination: cons.physical_examination || "",
        treatment_plan: cons.treatment_plan || "",
        clinical_notes: cons.clinical_notes || "",
      };
      setSavedForm(serverForm);

      const draftRaw = localStorage.getItem(draftKeyFor(visitId));
      if (draftRaw) {
        try {
          const draft = JSON.parse(draftRaw);
          if (JSON.stringify(draft) !== JSON.stringify(serverForm)) {
            setForm(draft);
            toast.info("Restored your unsaved clinical notes from before the page reloaded.");
          } else {
            setForm(serverForm);
          }
        } catch {
          setForm(serverForm);
        }
      } else {
        setForm(serverForm);
      }

      const summary = await getPatientSummary(visit.patient);
      setPatientSummary(summary);
      loadBilling(visit.patient);
    } catch (err) {
      toast.error(err.message || "Failed to load consultation");
      navigate("/doctor");
    } finally {
      setLoading(false);
    }
  };

  const handleFormChange = (e) => {
    const { name, value } = e.target;
    setForm((prev) => ({ ...prev, [name]: value }));
  };

  const handleSave = async () => {
    setSubmitting(true);
    try {
      await saveConsultation(consultation.id, form);
      setSavedForm(form);
      clearDraft();
      toast.success("Consultation saved");
      loadConsultation();
    } catch (err) {
      toast.error(err.message || "Failed to save consultation");
    } finally {
      setSubmitting(false);
    }
  };

  const handleTabChange = (tabKey) => {
    if (tabKey === activeTab) return;
    if (activeTab === "notes" && isDirty) {
      toast.warning("Please save your clinical notes before switching tabs.");
      return;
    }
    setActiveTab(tabKey);
  };

  const handleBack = () => {
    if (isDirty && !window.confirm("You have unsaved clinical notes. Leave without saving?")) {
      return;
    }
    navigate("/doctor");
  };

  const openCompleteModal = () => {
    setShowCompleteModal(true);
  };

  const confirmComplete = async () => {
    const canGrantFollowUp = !consultation?.is_follow_up;
    const days = needsFollowUp && canGrantFollowUp ? parseInt(followUpDays, 10) : 0;

    if (needsFollowUp && canGrantFollowUp) {
      if (!days || days < 1 || days > MAX_FOLLOW_UP_DAYS) {
        toast.error(`Follow-up days must be between 1 and ${MAX_FOLLOW_UP_DAYS}.`);
        return;
      }
    }

    setSubmitting(true);
    try {
      if (isDirty) {
        await saveConsultation(consultation.id, form);
        setSavedForm(form);
      }
      await completeConsultation(consultation.id, { follow_up_days: days });
      clearDraft();
      toast.success(
        days > 0
          ? `Consultation completed. Free follow-up for ${days} day${days !== 1 ? "s" : ""}.`
          : "Consultation completed!"
      );
      setShowCompleteModal(false);
      navigate("/doctor");
    } catch (err) {
      toast.error(err.message || "Failed to complete consultation");
    } finally {
      setSubmitting(false);
    }
  };

  const handlePause = async () => {
    setSubmitting(true);
    try {
      if (isDirty) {
        await saveConsultation(consultation.id, form);
        setSavedForm(form);
      }
      await pauseConsultation(consultation.id, pauseForm);
      toast.success("Consultation paused");
      setShowPauseModal(false);
      loadConsultation();
    } catch (err) {
      toast.error(err.message || "Failed to pause consultation");
    } finally {
      setSubmitting(false);
    }
  };

  const handleResume = async () => {
    setSubmitting(true);
    try {
      await resumeConsultation(consultation.id);
      toast.success("Consultation resumed");
      loadConsultation();
    } catch (err) {
      toast.error(err.message || "Failed to resume consultation");
    } finally {
      setSubmitting(false);
    }
  };

  // Clears the diagnosis picker (via key bump) and the selected diagnosis.
  const closeDiagnosisModal = () => {
    setShowDiagnosisModal(false);
    setSelectedDiagnosis(null);
    setDiagKey((k) => k + 1);
  };

  const addDiagnosisToConsultation = async () => {
    if (!selectedDiagnosis) return;
    setSubmitting(true);
    try {
      await addDiagnosis(consultation.id, {
        icd10_code: selectedDiagnosis.code,
        is_primary: (consultation.diagnoses?.length || 0) === 0,
      });
      toast.success("Diagnosis added");
      closeDiagnosisModal();
      loadConsultation();
    } catch (err) {
      toast.error(err.message || "Failed to add diagnosis");
    } finally {
      setSubmitting(false);
    }
  };

  const openNewPrescription = () => setRxModal({ open: true, prescription: null });
  const openEditPrescription = (rx) => setRxModal({ open: true, prescription: rx });
  const closePrescriptionModal = () => setRxModal({ open: false, prescription: null });

  const addProcedureToConsultation = async () => {
    if (!procedureForm.description || !procedureForm.amount) {
      toast.error("Please fill in all required fields");
      return;
    }
    setSubmitting(true);
    try {
      await addConsultationProcedure(consultation.id, {
        description: procedureForm.description,
        amount: parseFloat(procedureForm.amount),
      });
      toast.success("Procedure added and billed");
      setShowProcedureModal(false);
      setProcedureForm({ description: "", amount: "" });
      loadConsultation();
    } catch (err) {
      toast.error(err.message || "Failed to add procedure");
    } finally {
      setSubmitting(false);
    }
  };

  // Clears the lab picker (via key bump) and the selected test.
  const resetLabForm = () => {
    setLabForm({ test: "" });
    setLabKey((k) => k + 1);
  };

  const closeLabModal = () => {
    setShowLabModal(false);
    resetLabForm();
  };

  const handleCreateLabOrder = async () => {
    if (!labForm.test) {
      toast.error("Please select a test");
      return;
    }
    setSubmitting(true);
    try {
      await createLabOrder({ consultation: consultation.id, test: labForm.test });
      toast.success("Lab order created");
      setShowLabModal(false);
      resetLabForm();
      loadConsultation();
    } catch (err) {
      toast.error(err.message || "Failed to create lab order");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateRadiologyOrder = async () => {
    if (!radiologyForm.test) {
      toast.error("Please select a test");
      return;
    }
    setSubmitting(true);
    try {
      await createRadiologyOrder({ consultation: consultation.id, test: radiologyForm.test });
      toast.success("Radiology order created");
      setShowRadiologyModal(false);
      setRadiologyForm({ test: "" });
      loadConsultation();
    } catch (err) {
      toast.error(err.message || "Failed to create radiology order");
    } finally {
      setSubmitting(false);
    }
  };

  const downloadLabResultPdf = async (order) => {
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const margin = 12;
    const bottomLimit = pageHeight - margin;

    const logoImg = await loadImage(medicoreLogo);
    const qrDataUrl = await generateQrCodeDataUrl(
      `LABRESULT:${order.id}|PATIENT:${consultation?.patient_name || "N/A"}|TEST:${order.test_name || "N/A"}`
    );

    let startY = renderLetterhead(doc, logoImg, pageWidth, margin, "LABORATORY RESULT");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(9.5);
    doc.setTextColor(...DARK_TEXT);
    doc.text("1. Patient & Test Particulars", margin, startY);
    startY += 3;

    autoTable(doc, {
      startY,
      theme: "plain",
      margin: { left: margin, right: margin },
      styles: { fontSize: 8, cellPadding: 1.8, textColor: DARK_TEXT },
      columnStyles: {
        0: { fontStyle: "bold", textColor: MUTED_COLOR, cellWidth: 35 },
        1: { cellWidth: 55 },
        2: { fontStyle: "bold", textColor: MUTED_COLOR, cellWidth: 35 },
        3: { cellWidth: 55 },
      },
      body: [
        ["Patient Name:", consultation?.patient_name || "N/A", "Test Name:", order.test_name || "N/A"],
        ["Ordered At:", order.ordered_at ? formatDateTime(order.ordered_at) : "N/A", "Status:", order.status || "N/A"],
        [
          "Completed At:",
          order.result?.completed_at ? formatDateTime(order.result.completed_at) : "Pending",
          "Consultation Ref:",
          consultation?.id ? String(consultation.id).slice(0, 8).toUpperCase() : "N/A",
        ],
      ],
    });

    startY = doc.lastAutoTable.finalY + 8;

    doc.setFont("helvetica", "bold");
    doc.setFontSize(9.5);
    doc.setTextColor(...DARK_TEXT);
    doc.text("2. Result", margin, startY);
    startY += 5;

    const resultText = order.result?.result_text || "(no text entered)";
    const resultLines = doc.splitTextToSize(resultText, pageWidth - margin * 2 - 8);
    const boxHeight = Math.max(24, resultLines.length * 4.5 + 10);

    if (startY + boxHeight + 8 + 38 > bottomLimit) {
      doc.addPage();
      startY = renderLetterhead(doc, logoImg, pageWidth, margin, "LABORATORY RESULT — REPORT (CONT.)");
    }

    doc.setDrawColor(...LIGHT_BORDER);
    doc.setFillColor(...LIGHT_FILL);
    doc.rect(margin, startY, pageWidth - margin * 2, boxHeight, "FD");

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(...DARK_TEXT);
    doc.text(resultLines, margin + 4, startY + 8);

    startY += boxHeight + 8;

    doc.setDrawColor(...LIGHT_BORDER);
    doc.setFillColor(...LIGHT_FILL);
    doc.rect(margin, startY, pageWidth - margin * 2, 38, "FD");

    if (qrDataUrl) {
      doc.addImage(qrDataUrl, "PNG", margin + 4, startY + 4, 30, 30);
    }

    const sigX = margin + 38;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.setTextColor(...DARK_TEXT);
    doc.text("LABORATORY RESULT VERIFICATION", sigX, startY + 7);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(...MUTED_COLOR);
    doc.text("This is a system-generated report. Scan the QR code to verify authenticity.", sigX, startY + 12);

    doc.line(sigX, startY + 28, sigX + 50, startY + 28);
    doc.text("Lab Technician Signature", sigX, startY + 32);

    doc.line(sigX + 65, startY + 28, sigX + 115, startY + 28);
    doc.text("Reviewing Doctor Signature", sigX + 65, startY + 32);

    const fileName = `${order.test_name || "lab_result"}_${consultation?.patient_name || "patient"}.pdf`.replace(
      /\s+/g,
      "_"
    );
    doc.save(fileName);
  };

  const downloadRadiologyResultPdf = async (order) => {
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const margin = 12;
    const bottomLimit = pageHeight - margin;

    const logoImg = await loadImage(medicoreLogo);
    const qrDataUrl = await generateQrCodeDataUrl(
      `RADRESULT:${order.id}|PATIENT:${consultation?.patient_name || "N/A"}|TEST:${order.test_name || "N/A"}`
    );

    let startY = renderLetterhead(doc, logoImg, pageWidth, margin, "RADIOLOGY REPORT");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(9.5);
    doc.setTextColor(...DARK_TEXT);
    doc.text("1. Patient & Test Particulars", margin, startY);
    startY += 3;

    autoTable(doc, {
      startY,
      theme: "plain",
      margin: { left: margin, right: margin },
      styles: { fontSize: 8, cellPadding: 1.8, textColor: DARK_TEXT },
      columnStyles: {
        0: { fontStyle: "bold", textColor: MUTED_COLOR, cellWidth: 35 },
        1: { cellWidth: 55 },
        2: { fontStyle: "bold", textColor: MUTED_COLOR, cellWidth: 35 },
        3: { cellWidth: 55 },
      },
      body: [
        ["Patient Name:", consultation?.patient_name || "N/A", "Test Name:", order.test_name || "N/A"],
        ["Ordered At:", order.ordered_at ? formatDateTime(order.ordered_at) : "N/A", "Status:", order.status || "N/A"],
        [
          "Completed At:",
          order.result?.completed_at ? formatDateTime(order.result.completed_at) : "Pending",
          "Consultation Ref:",
          consultation?.id ? String(consultation.id).slice(0, 8).toUpperCase() : "N/A",
        ],
      ],
    });

    startY = doc.lastAutoTable.finalY + 8;

    doc.setFont("helvetica", "bold");
    doc.setFontSize(9.5);
    doc.setTextColor(...DARK_TEXT);
    doc.text("2. Radiologist Notes", margin, startY);
    startY += 5;

    const resultText = order.result?.radiologist_notes || "(no notes entered)";
    const resultLines = doc.splitTextToSize(resultText, pageWidth - margin * 2 - 8);
    const boxHeight = Math.max(24, resultLines.length * 4.5 + 10);

    if (startY + boxHeight + 8 + 38 > bottomLimit) {
      doc.addPage();
      startY = renderLetterhead(doc, logoImg, pageWidth, margin, "RADIOLOGY REPORT — FINDINGS (CONT.)");
    }

    doc.setDrawColor(...LIGHT_BORDER);
    doc.setFillColor(...LIGHT_FILL);
    doc.rect(margin, startY, pageWidth - margin * 2, boxHeight, "FD");

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(...DARK_TEXT);
    doc.text(resultLines, margin + 4, startY + 8);

    startY += boxHeight + 8;

    doc.setDrawColor(...LIGHT_BORDER);
    doc.setFillColor(...LIGHT_FILL);
    doc.rect(margin, startY, pageWidth - margin * 2, 38, "FD");

    if (qrDataUrl) {
      doc.addImage(qrDataUrl, "PNG", margin + 4, startY + 4, 30, 30);
    }

    const sigX = margin + 38;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.setTextColor(...DARK_TEXT);
    doc.text("RADIOLOGY REPORT VERIFICATION", sigX, startY + 7);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(...MUTED_COLOR);
    doc.text("This is a system-generated report. Scan the QR code to verify authenticity.", sigX, startY + 12);

    doc.line(sigX, startY + 28, sigX + 50, startY + 28);
    doc.text("Radiologist Signature", sigX, startY + 32);

    doc.line(sigX + 65, startY + 28, sigX + 115, startY + 28);
    doc.text("Reviewing Doctor Signature", sigX + 65, startY + 32);

    const fileName = `${order.test_name || "radiology_report"}_${consultation?.patient_name || "patient"}.pdf`.replace(
      /\s+/g,
      "_"
    );
    doc.save(fileName);
  };

  if (loading) return <LoadingSpinner />;

  const diagnosesCount = consultation?.diagnoses?.length || 0;
  const prescriptionsCount = consultation?.prescriptions?.length || 0;
  const proceduresCount = consultation?.procedures?.length || 0;
  const ordersCount =
    (consultation?.lab_orders?.length || 0) + (consultation?.radiology_orders?.length || 0);

  const followUpDaysNum = parseInt(followUpDays, 10);
  const followUpDaysValid =
    Number.isInteger(followUpDaysNum) && followUpDaysNum >= 1 && followUpDaysNum <= MAX_FOLLOW_UP_DAYS;

  // Billing figures for the sidebar card (respects the All / This visit toggle)
  const shownBills =
    billingScope === "visit"
      ? billing.filter((b) => String(b.visit) === String(visitId))
      : billing;
  const billTotal = shownBills.reduce((s, b) => s + Number(b.amount || 0), 0);
  const billPaid = shownBills.reduce((s, b) => s + Number(b.amount_paid || 0), 0);
  const billOutstanding = billTotal - billPaid;

  // Total of everything prescribed (estimate: unit price x quantity), billed or not.
  const prescribedTotal = (consultation?.prescriptions || []).reduce(
    (sum, rx) => sum + Number(rx.total_amount || 0),
    0
  );

  // Tab count map so the ED-style pill renders uniformly.
  const tabCounts = {
    notes: 0,
    diagnoses: diagnosesCount,
    prescriptions: prescriptionsCount,
    procedures: proceduresCount,
    orders: ordersCount,
    history: 0,
  };

  return (
    <>
      <style>{`
        .ed-layout {
          display: grid;
          grid-template-columns: repeat(12, minmax(0, 1fr));
          gap: var(--space-6, 1.5rem);
          align-items: start;
        }
        .ed-side { grid-column: span 4; display: flex; flex-direction: column; gap: var(--space-4, 1rem); min-width: 0; }
        .ed-main { grid-column: span 8; min-width: 0; }
        .ed-tabs {
          position: relative;
          display: flex;
          gap: 2px;
          overflow-x: auto;
          scrollbar-width: none;
          -webkit-overflow-scrolling: touch;
          border-bottom: 1px solid var(--border, #e5e7eb);
          padding: 0 var(--space-3, 0.75rem);
        }
        .ed-tabs::-webkit-scrollbar { display: none; }

        /* Soft fade where more tabs are hidden, so the tabs melt into the
           edge of the card instead of being cut off. Toggled by scroll
           position, so the left fade appears only once you scroll. */
        .ed-tabs.fade-right {
          -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 44px), transparent 100%);
                  mask-image: linear-gradient(to right, #000 calc(100% - 44px), transparent 100%);
        }
        .ed-tabs.fade-left {
          -webkit-mask-image: linear-gradient(to right, transparent 0, #000 44px);
                  mask-image: linear-gradient(to right, transparent 0, #000 44px);
        }
        .ed-tabs.fade-left.fade-right {
          -webkit-mask-image: linear-gradient(to right, transparent 0, #000 44px, #000 calc(100% - 44px), transparent 100%);
                  mask-image: linear-gradient(to right, transparent 0, #000 44px, #000 calc(100% - 44px), transparent 100%);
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
          flex: 0 0 auto;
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
        .ed-tab__dot { width: 8px; height: 8px; border-radius: 50%; background: var(--warning, #f59e0b); }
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
        .ed-scroll { max-height: 360px; overflow-y: auto; }
        .ed-bill { padding: 10px 0; border-bottom: 1px solid var(--border, #e5e7eb); font-size: 0.8125rem; }
        .ed-bill:last-child { border-bottom: none; }
        .ed-bill__top { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
        .ed-bill__sub { color: var(--text-muted, #6b7280); font-size: 0.75rem; margin-top: 2px; }
        @media (max-width: 992px) {
          .ed-side, .ed-main { grid-column: span 12; }
        }
      `}</style>

      <div className="page-header">
        <div>
          <div className="page-eyebrow">Doctor</div>
          <h1 className="page-title">Consultation</h1>
          <p className="page-subtitle">
            {consultation?.patient_name || "Patient"} · {formatDate(consultation?.started_at)}
          </p>
        </div>
        <div className="page-header__actions">
          <StatusBadge status={consultation?.status} />
          {consultation?.is_follow_up && (
            <span className="badge badge-success">Follow-up visit — no consultation fee</span>
          )}
          {isDirty && <span className="badge badge-warning">Unsaved changes</span>}
          {consultation?.status === "IN_PROGRESS" && (
            <>
              <button
                type="button"
                className="btn btn-warning"
                onClick={() => setShowPauseModal(true)}
                disabled={submitting}
              >
                <i className="bi bi-pause-circle me-1"></i> Pause
              </button>
              <button
                type="button"
                className="btn btn-success"
                onClick={openCompleteModal}
                disabled={submitting}
              >
                <i className="bi bi-check2-circle me-1"></i> Complete
              </button>
            </>
          )}
          {consultation?.status === "PAUSED" && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleResume}
              disabled={submitting}
            >
              <i className="bi bi-play-circle me-1"></i> Resume
            </button>
          )}
          <button type="button" className="btn btn-secondary" onClick={handleBack}>
            <i className="bi bi-arrow-left me-1"></i> Back
          </button>
        </div>
      </div>

      <div className="ed-layout">
        {/* Sidebar */}
        <aside className="ed-side">
          <div className="card">
            <div className="card-body">
              <div className="patient-header">
                <div className="avatar avatar-lg">
                  {initials(consultation?.patient_name) || "?"}
                </div>
                <div className="patient-header__meta">
                  <div className="patient-header__name">{consultation?.patient_name}</div>
                  <div className="patient-header__sub">
                    <span className="patient-header__id">
                      <i className="bi bi-hash me-1"></i>{" "}
                      {patientSummary?.patient?.hospital_number || "—"}
                    </span>
                  </div>
                </div>
              </div>

              <div style={{ marginTop: "var(--space-3)" }}>
                <div className="ed-row">
                  <span className="ed-row__label">Status</span>
                  <span className="ed-row__value">
                    <StatusBadge status={consultation?.status} />
                  </span>
                </div>
                <div className="ed-row">
                  <span className="ed-row__label">Age</span>
                  <span className="ed-row__value">
                    {patientSummary?.patient?.age || "—"}
                  </span>
                </div>
                <div className="ed-row">
                  <span className="ed-row__label">Gender</span>
                  <span className="ed-row__value">
                    {patientSummary?.patient?.gender || "—"}
                  </span>
                </div>
                <div className="ed-row">
                  <span className="ed-row__label">Phone</span>
                  <span className="ed-row__value">
                    {patientSummary?.patient?.phone || "—"}
                  </span>
                </div>
                <div className="ed-row">
                  <span className="ed-row__label">Started</span>
                  <span className="ed-row__value">
                    {formatDate(consultation?.started_at)}
                  </span>
                </div>
                {consultation?.is_follow_up && (
                  <div className="ed-row">
                    <span className="ed-row__label">Visit Type</span>
                    <span className="ed-row__value">
                      <span className="badge badge-success">
                        <span className="badge-dot"></span>
                        Follow-up
                      </span>
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {patientSummary?.allergies?.length > 0 && (
            <div className="card">
              <div className="card-header">
                <h5 className="card-title">
                  <i className="bi bi-exclamation-triangle me-1"></i> Allergies
                </h5>
              </div>
              <div className="card-body">
                {patientSummary.allergies.map((a) => (
                  <div key={a.id} className="ed-row">
                    <span className="ed-row__label">{a.substance}</span>
                    <span className="ed-row__value">
                      <StatusBadge status={a.severity} />
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {consultation?.vitals && (
            <div className="card">
              <div className="card-header">
                <h5 className="card-title">
                  <i className="bi bi-heart-pulse me-1"></i> Vitals
                </h5>
              </div>
              <div className="card-body">
                <div className="vitals-grid" style={{ gridTemplateColumns: "1fr 1fr", gap: "var(--space-2)" }}>
                  <div className="vital-tile">
                    <div className="vital-tile__value">{consultation.vitals.bmi || "—"}</div>
                    <div className="vital-tile__label">BMI</div>
                  </div>
                  <div className="vital-tile">
                    <div className="vital-tile__value">
                      {consultation.vitals.temperature_c || "—"}°C
                    </div>
                    <div className="vital-tile__label">Temp</div>
                  </div>
                  <div className="vital-tile">
                    <div className="vital-tile__value">{consultation.vitals.pulse_bpm || "—"}</div>
                    <div className="vital-tile__label">Pulse</div>
                  </div>
                  <div className="vital-tile">
                    <div className="vital-tile__value">
                      {consultation.vitals.bp_systolic || "—"}/{consultation.vitals.bp_diastolic || "—"}
                    </div>
                    <div className="vital-tile__label">BP</div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Patient billing — every charge on the account, with paid status */}
          <div className="card">
            <div className="card-header">
              <h5 className="card-title">
                <i className="bi bi-receipt me-1"></i> Billing
              </h5>
              <div className="flex gap-1">
                <button
                  type="button"
                  className={`btn btn-sm ${billingScope === "all" ? "btn-primary" : "btn-secondary"}`}
                  onClick={() => setBillingScope("all")}
                >
                  All
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${billingScope === "visit" ? "btn-primary" : "btn-secondary"}`}
                  onClick={() => setBillingScope("visit")}
                >
                  This visit
                </button>
              </div>
            </div>
            <div className="card-body">
              <div className="ed-row">
                <span className="ed-row__label">Total billed</span>
                <span className="ed-row__value">{formatCurrency(billTotal)}</span>
              </div>
              <div className="ed-row">
                <span className="ed-row__label">Paid</span>
                <span className="ed-row__value">{formatCurrency(billPaid)}</span>
              </div>
              <div className="ed-row">
                <span className="ed-row__label">Outstanding</span>
                <span className={`ed-row__value ${billOutstanding > 0 ? "text-danger" : "text-success"}`}>
                  {formatCurrency(billOutstanding)}
                </span>
              </div>

              {shownBills.length === 0 ? (
                <div className="text-sm text-muted" style={{ marginTop: "var(--space-3)" }}>
                  No charges recorded{billingScope === "visit" ? " for this visit" : ""} yet.
                </div>
              ) : (
                <div className="ed-scroll" style={{ marginTop: "var(--space-3)" }}>
                  {shownBills.map((b) => (
                    <div key={b.id} className="ed-bill">
                      <div className="ed-bill__top">
                        <span>
                          <span className="tag">{b.source_type_display || b.source_type}</span>{" "}
                          {String(b.visit) === String(visitId) && (
                            <span className="badge badge-primary">This visit</span>
                          )}
                        </span>
                        <StatusBadge status={b.status} />
                      </div>
                      <div className="ed-bill__top" style={{ marginTop: 4 }}>
                        <span className="cell-mono">{b.invoice_number}</span>
                        <strong>{formatCurrency(b.amount)}</strong>
                      </div>
                      {b.description && <div className="ed-bill__sub">{b.description}</div>}
                      <div className="ed-bill__sub">
                        {formatDate(b.created_at)}
                        {Number(b.balance) > 0 && Number(b.amount_paid) > 0
                          ? ` · Paid ${formatCurrency(b.amount_paid)} · Balance ${formatCurrency(b.balance)}`
                          : Number(b.balance) > 0
                          ? ` · Balance ${formatCurrency(b.balance)}`
                          : ""}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </aside>

        {/* Main */}
        <section className="ed-main">
          <div className="card">
            <div
              ref={tabsRef}
              className={`ed-tabs${tabFade.left ? " fade-left" : ""}${tabFade.right ? " fade-right" : ""}`}
              role="tablist"
            >
              {TABS.map((tab) => {
                const count = tabCounts[tab.key];
                const dirtyBlocked = activeTab === "notes" && isDirty && tab.key !== "notes";
                return (
                  <button
                    key={tab.key}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === tab.key}
                    className={`ed-tab ${activeTab === tab.key ? "is-active" : ""}`}
                    onClick={() => handleTabChange(tab.key)}
                    title={dirtyBlocked ? "Save your clinical notes first" : undefined}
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
              {/* Clinical Notes */}
              {activeTab === "notes" && (
                <>
                  <div className="flex items-center justify-between" style={{ marginBottom: "var(--space-3)" }}>
                    <h6 className="text-sm font-semibold" style={{ margin: 0 }}>
                      Clinical Notes
                    </h6>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={handleSave}
                      disabled={submitting || !isDirty}
                    >
                      {submitting ? (
                        <span className="spinner-border spinner-border-sm" />
                      ) : (
                        <i className="bi bi-save me-1"></i>
                      )}
                      Save
                    </button>
                  </div>

                  <div className="field">
                    <label className="field-label" htmlFor="chief_complaint">
                      Chief Complaint
                    </label>
                    <textarea
                      id="chief_complaint"
                      name="chief_complaint"
                      className="textarea"
                      rows={2}
                      placeholder="Patient's main reason for visit..."
                      value={form.chief_complaint}
                      onChange={handleFormChange}
                    />
                  </div>

                  <div className="field">
                    <label className="field-label" htmlFor="history_of_present_illness">
                      History of Present Illness
                    </label>
                    <textarea
                      id="history_of_present_illness"
                      name="history_of_present_illness"
                      className="textarea"
                      rows={3}
                      placeholder="Detailed history of the current condition..."
                      value={form.history_of_present_illness}
                      onChange={handleFormChange}
                    />
                  </div>

                  <div className="field">
                    <label className="field-label" htmlFor="physical_examination">
                      Physical Examination
                    </label>
                    <BulletTextarea
                      id="physical_examination"
                      name="physical_examination"
                      rows={4}
                      placeholder="Physical exam findings, one point per bullet..."
                      value={form.physical_examination}
                      onChange={handleFormChange}
                    />
                    <span className="field-hint">Press Enter for a new bullet point.</span>
                  </div>

                  <div className="field">
                    <label className="field-label" htmlFor="treatment_plan">
                      Treatment Plan
                    </label>
                    <BulletTextarea
                      id="treatment_plan"
                      name="treatment_plan"
                      rows={4}
                      placeholder="Treatment plan and recommendations, one point per bullet..."
                      value={form.treatment_plan}
                      onChange={handleFormChange}
                    />
                    <span className="field-hint">Press Enter for a new bullet point.</span>
                  </div>

                  <div className="field mb-0">
                    <label className="field-label" htmlFor="clinical_notes">
                      Clinical Notes
                    </label>
                    <textarea
                      id="clinical_notes"
                      name="clinical_notes"
                      className="textarea"
                      rows={2}
                      placeholder="Additional clinical notes..."
                      value={form.clinical_notes}
                      onChange={handleFormChange}
                    />
                  </div>
                </>
              )}

              {/* Diagnoses */}
              {activeTab === "diagnoses" && (
                <>
                  <div className="flex items-center justify-between" style={{ marginBottom: "var(--space-3)" }}>
                    <h6 className="text-sm font-semibold" style={{ margin: 0 }}>
                      Diagnoses
                    </h6>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => setShowDiagnosisModal(true)}
                    >
                      <i className="bi bi-plus-lg me-1"></i> Add Diagnosis
                    </button>
                  </div>

                  {diagnosesCount === 0 ? (
                    <div className="empty-state">
                      <div className="empty-state__icon">
                        <i className="bi bi-clipboard2-pulse" style={{ fontSize: "1.5rem" }}></i>
                      </div>
                      <h3 className="empty-state__title">No diagnoses added yet</h3>
                      <p className="empty-state__desc">
                        Add an ICD-10 diagnosis once you've assessed the patient.
                      </p>
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {consultation?.diagnoses?.map((d) => (
                        <div
                          key={d.id}
                          className={`diagnosis-chip ${d.is_primary ? "is-primary" : ""}`}
                        >
                          <span className="diagnosis-chip__code">{d.code}</span>
                          <span>{d.description}</span>
                          {d.is_primary && <span className="badge badge-primary">Primary</span>}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}

              {/* Prescriptions */}
              {activeTab === "prescriptions" && (
                <>
                  <div className="flex items-center justify-between" style={{ marginBottom: "var(--space-3)" }}>
                    <h6 className="text-sm font-semibold" style={{ margin: 0 }}>
                      Prescriptions
                    </h6>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={openNewPrescription}
                    >
                      <i className="bi bi-plus-lg me-1"></i> Prescribe
                    </button>
                  </div>

                  {prescriptionsCount === 0 ? (
                    <div className="empty-state">
                      <div className="empty-state__icon">
                        <i className="bi bi-capsule" style={{ fontSize: "1.5rem" }}></i>
                      </div>
                      <h3 className="empty-state__title">No prescriptions yet</h3>
                      <p className="empty-state__desc">
                        Prescribe medication for this patient to send it to pharmacy.
                      </p>
                    </div>
                  ) : (
                    <div className="table-scroll ed-scroll">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Medicine</th>
                            <th>Dosage</th>
                            <th>Frequency</th>
                            <th>Duration</th>
                            <th>Qty</th>
                            <th>Unit Price</th>
                            <th>Amount</th>
                            <th>Status</th>
                            <th className="cell-actions"></th>
                          </tr>
                        </thead>
                        <tbody>
                          {consultation?.prescriptions?.map((rx) => (
                            <tr key={rx.id}>
                              <td className="cell-primary">{rx.medicine_name}</td>
                              <td>{rx.dosage}</td>
                              <td>{rx.frequency || "—"}</td>
                              <td>{rx.duration || "—"}</td>
                              <td>{rx.quantity}</td>
                              <td>{formatCurrency(rx.unit_price)}</td>
                              <td>
                                <strong>{formatCurrency(rx.total_amount)}</strong>
                              </td>
                              <td>
                                <StatusBadge status={rx.is_dispensed ? "DISPENSED" : "PENDING"} />
                              </td>
                              <td className="cell-actions">
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => openEditPrescription(rx)}
                                  disabled={rx.is_locked}
                                  title={
                                    rx.is_locked
                                      ? "Pharmacy has already processed this prescription"
                                      : "Edit prescription"
                                  }
                                >
                                  <i className="bi bi-pencil"></i>
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                        <tfoot>
                          <tr>
                            <td colSpan={6} style={{ textAlign: "right" }}>
                              <strong>Total prescribed</strong>
                            </td>
                            <td colSpan={3}>
                              <strong>{formatCurrency(prescribedTotal)}</strong>
                            </td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  )}
                </>
              )}

              {/* Procedures */}
              {activeTab === "procedures" && (
                <>
                  <div className="flex items-center justify-between" style={{ marginBottom: "var(--space-3)" }}>
                    <h6 className="text-sm font-semibold" style={{ margin: 0 }}>
                      Procedures Performed
                    </h6>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => setShowProcedureModal(true)}
                    >
                      <i className="bi bi-plus-lg me-1"></i> Add Procedure
                    </button>
                  </div>

                  {proceduresCount === 0 ? (
                    <div className="empty-state">
                      <div className="empty-state__icon">
                        <i className="bi bi-heart-pulse" style={{ fontSize: "1.5rem" }}></i>
                      </div>
                      <h3 className="empty-state__title">No procedures recorded</h3>
                      <p className="empty-state__desc">
                        Record any procedure done during this consultation — it bills the
                        patient immediately, separate from the consultation fee.
                      </p>
                    </div>
                  ) : (
                    <div className="table-scroll ed-scroll">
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
                          {consultation?.procedures?.map((p) => (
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
                  )}
                </>
              )}

              {/* Orders */}
              {activeTab === "orders" && (
                <div className="grid-2">
                  <div className="card" style={{ marginBottom: 0 }}>
                    <div className="card-header">
                      <h6 className="mb-0">Lab Orders</h6>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => setShowLabModal(true)}
                      >
                        <i className="bi bi-plus-lg me-1"></i> Order Lab
                      </button>
                    </div>
                    <div className="card-body p-0">
                      {consultation?.lab_orders?.length === 0 ? (
                        <div className="empty-state" style={{ padding: "var(--space-4)" }}>
                          <div className="empty-state__icon">
                            <i className="bi bi-list-ul"></i>
                          </div>
                          <h3 className="empty-state__title">No lab orders</h3>
                          <p className="empty-state__desc">Order lab tests for this patient.</p>
                        </div>
                      ) : (
                        <div className="table-scroll ed-scroll">
                          <table className="data-table">
                            <thead>
                              <tr>
                                <th>Test</th>
                                <th>Status</th>
                                <th className="cell-actions"></th>
                              </tr>
                            </thead>
                            <tbody>
                              {consultation?.lab_orders?.map((order) => (
                                <tr key={order.id}>
                                  <td className="cell-primary">{order.test_name}</td>
                                  <td>
                                    <StatusBadge status={order.status} />
                                  </td>
                                  <td className="cell-actions">
                                    <div className="flex gap-1 justify-end">
                                      {order.result?.result_file && (
                                        <a
                                          href={order.result.result_file}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="btn btn-secondary btn-sm"
                                          title="View uploaded file"
                                        >
                                          <i className="bi bi-file-earmark-pdf"></i>
                                        </a>
                                      )}
                                      {order.result?.result_text && (
                                        <button
                                          type="button"
                                          className="btn btn-secondary btn-sm"
                                          onClick={() => downloadLabResultPdf(order)}
                                          title="Download typed result as PDF"
                                        >
                                          <i className="bi bi-download"></i>
                                        </button>
                                      )}
                                      {order.result &&
                                        !order.result.result_file &&
                                        !order.result.result_text && (
                                          <span className="text-success">
                                            <i className="bi bi-check-circle"></i>
                                          </span>
                                        )}
                                    </div>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="card" style={{ marginBottom: 0 }}>
                    <div className="card-header">
                      <h6 className="mb-0">Radiology Orders</h6>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => setShowRadiologyModal(true)}
                      >
                        <i className="bi bi-plus-lg me-1"></i> Order Radiology
                      </button>
                    </div>
                    <div className="card-body p-0">
                      {consultation?.radiology_orders?.length === 0 ? (
                        <div className="empty-state" style={{ padding: "var(--space-4)" }}>
                          <div className="empty-state__icon">
                            <i className="bi bi-list-ul"></i>
                          </div>
                          <h3 className="empty-state__title">No radiology orders</h3>
                          <p className="empty-state__desc">
                            Order radiology tests for this patient.
                          </p>
                        </div>
                      ) : (
                        <div className="table-scroll ed-scroll">
                          <table className="data-table">
                            <thead>
                              <tr>
                                <th>Test</th>
                                <th>Status</th>
                                <th className="cell-actions"></th>
                              </tr>
                            </thead>
                            <tbody>
                              {consultation?.radiology_orders?.map((order) => (
                                <tr key={order.id}>
                                  <td className="cell-primary">{order.test_name}</td>
                                  <td>
                                    <StatusBadge status={order.status} />
                                  </td>
                                  <td className="cell-actions">
                                    <div className="flex gap-1 justify-end">
                                      {order.result?.image_file && (
                                        <a
                                          href={order.result.image_file}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="btn btn-secondary btn-sm"
                                          title="View uploaded image"
                                        >
                                          <i className="bi bi-image"></i>
                                        </a>
                                      )}
                                      {order.result?.report_file && (
                                        <a
                                          href={order.result.report_file}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="btn btn-secondary btn-sm"
                                          title="View uploaded report"
                                        >
                                          <i className="bi bi-file-earmark-pdf"></i>
                                        </a>
                                      )}
                                      {order.result?.radiologist_notes && (
                                        <button
                                          type="button"
                                          className="btn btn-secondary btn-sm"
                                          onClick={() => downloadRadiologyResultPdf(order)}
                                          title="Download radiologist notes as PDF"
                                        >
                                          <i className="bi bi-download"></i>
                                        </button>
                                      )}
                                      {order.result &&
                                        !order.result.image_file &&
                                        !order.result.report_file &&
                                        !order.result.radiologist_notes && (
                                          <span className="text-success">
                                            <i className="bi bi-check-circle"></i>
                                          </span>
                                        )}
                                    </div>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Previous visits — full history of this patient's earlier consultations */}
              {activeTab === "history" && (
                <PatientConsultationHistory
                  patientId={patientId}
                  excludeVisitId={visitId}
                  title="Previous Consultations"
                  emptyMessage="This is the patient's first consultation on record."
                />
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Modals */}

      {/* Add Diagnosis Modal — uses the shared DiagnosisSearch picker */}
      <Modal
        show={showDiagnosisModal}
        onClose={closeDiagnosisModal}
        title="Add Diagnosis"
        size="lg"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={closeDiagnosisModal}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={addDiagnosisToConsultation}
              disabled={!selectedDiagnosis || submitting}
            >
              {submitting ? (
                <span className="spinner-border spinner-border-sm" />
              ) : (
                <>
                  <i className="bi bi-plus-lg me-1"></i>
                  Add Diagnosis
                </>
              )}
            </button>
          </>
        }
      >
        <div style={{ minHeight: 420 }}>
          <DiagnosisSearch
            key={diagKey}
            required
            id="consultation_diagnosis_search"
            label="ICD-10 Diagnosis"
            excludeCodes={consultation?.diagnoses?.map((d) => d.code)}
            onSelect={setSelectedDiagnosis}
            onClear={() => setSelectedDiagnosis(null)}
          />
        </div>
      </Modal>

      {/* Create / edit prescription — shared component */}
      <PrescriptionModal
        show={rxModal.open}
        consultationId={consultation?.id}
        prescription={rxModal.prescription}
        onClose={closePrescriptionModal}
        onSaved={loadConsultation}
      />

      {/* Add Procedure Modal */}
      <Modal
        show={showProcedureModal}
        onClose={() => {
          setShowProcedureModal(false);
          setProcedureForm({ description: "", amount: "" });
        }}
        title="Add & Bill Procedure"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowProcedureModal(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={addProcedureToConsultation}
              disabled={submitting || !procedureForm.description || !procedureForm.amount}
            >
              {submitting ? (
                <span className="spinner-border spinner-border-sm" />
              ) : (
                <>
                  <i className="bi bi-plus-lg me-1"></i>
                  Add & Bill Procedure
                </>
              )}
            </button>
          </>
        }
      >
        <div className="field">
          <label className="field-label" htmlFor="proc_description">
            Description <span className="required">*</span>
          </label>
          <input
            id="proc_description"
            type="text"
            className="input"
            placeholder="e.g., Wound suturing, ECG, Nebulization"
            value={procedureForm.description}
            onChange={(e) =>
              setProcedureForm((prev) => ({ ...prev, description: e.target.value }))
            }
          />
        </div>
        <div className="field mb-0">
          <label className="field-label" htmlFor="proc_amount">
            Amount (KES) <span className="required">*</span>
          </label>
          <input
            id="proc_amount"
            type="number"
            className="input"
            placeholder="e.g., 1500"
            value={procedureForm.amount}
            onChange={(e) => setProcedureForm((prev) => ({ ...prev, amount: e.target.value }))}
          />
        </div>
      </Modal>

      {/* Lab Order Modal — uses the shared LabTestSearch picker */}
      <Modal
        show={showLabModal}
        onClose={closeLabModal}
        size="lg"
        title="Order Lab Test"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={closeLabModal}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleCreateLabOrder}
              disabled={submitting || !labForm.test}
            >
              {submitting ? (
                <span className="spinner-border spinner-border-sm" />
              ) : (
                <>
                  <i className="bi bi-plus-lg me-1"></i>
                  Order Lab Test
                </>
              )}
            </button>
          </>
        }
      >
        <div style={{ minHeight: 420 }}>
          <LabTestSearch
            key={labKey}
            required
            id="consultation_lab_test_search"
            label="Lab Test"
            onSelect={(t) => setLabForm({ test: t.id })}
            onClear={() => setLabForm({ test: "" })}
          />
        </div>
      </Modal>

      {/* Radiology Order Modal */}
      <Modal
        show={showRadiologyModal}
        onClose={() => {
          setShowRadiologyModal(false);
          setRadiologyForm({ test: "" });
        }}
        title="Order Radiology Test"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowRadiologyModal(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleCreateRadiologyOrder}
              disabled={submitting || !radiologyForm.test}
            >
              {submitting ? (
                <span className="spinner-border spinner-border-sm" />
              ) : (
                <>
                  <i className="bi bi-plus-lg me-1"></i>
                  Order Radiology
                </>
              )}
            </button>
          </>
        }
      >
        <div className="field mb-0">
          <label className="field-label" htmlFor="radiology_test">
            Select Radiology Test
          </label>
          <select
            id="radiology_test"
            className="select"
            value={radiologyForm.test}
            onChange={(e) => setRadiologyForm({ test: e.target.value })}
            disabled={catalogsLoading}
          >
            <option value="">
              {catalogsLoading ? "Loading tests..." : "Choose a test..."}
            </option>
            {radiologyTests.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
                {t.price != null ? ` — KES ${t.price}` : ""}
              </option>
            ))}
          </select>
          {!catalogsLoading && radiologyTests.length === 0 && (
            <div className="text-muted text-sm mt-1">
              No radiology tests found in the catalog. Add some under Radiology Test Catalog
              first.
            </div>
          )}
        </div>
      </Modal>

      {/* Complete Consultation Modal */}
      <Modal
        show={showCompleteModal}
        onClose={() => {
          if (!submitting) setShowCompleteModal(false);
        }}
        title="Complete Consultation"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowCompleteModal(false)}
              disabled={submitting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-success"
              onClick={confirmComplete}
              disabled={submitting}
            >
              {submitting ? (
                <span className="spinner-border spinner-border-sm" />
              ) : (
                <>
                  <i className="bi bi-check2-circle me-1"></i>
                  Complete Consultation
                </>
              )}
            </button>
          </>
        }
      >
        <p>
          Complete this consultation for <strong>{consultation?.patient_name}</strong>?
        </p>

        {consultation?.is_follow_up ? (
          <div className="text-muted text-sm">
            This is a free follow-up visit, so it can't open another follow-up window. If
            the patient still needs review, they will pay the consultation fee on their
            next visit after this window ends.
          </div>
        ) : (
          <>
            <div className="field">
              <label
                className="flex items-center gap-2"
                htmlFor="needs_follow_up"
                style={{ cursor: "pointer" }}
              >
                <input
                  id="needs_follow_up"
                  type="checkbox"
                  checked={needsFollowUp}
                  onChange={(e) => setNeedsFollowUp(e.target.checked)}
                />
                <span>Patient needs a follow-up visit</span>
              </label>
              <span className="field-hint">
                The patient will not be charged a consultation fee for this department
                during the follow-up window.
              </span>
            </div>

            {needsFollowUp && (
              <div className="field mb-0">
                <label className="field-label" htmlFor="follow_up_days">
                  Free follow-up window (days) <span className="required">*</span>
                </label>
                <input
                  id="follow_up_days"
                  type="number"
                  min="1"
                  max={MAX_FOLLOW_UP_DAYS}
                  className="input"
                  value={followUpDays}
                  onChange={(e) => setFollowUpDays(e.target.value)}
                />
                <span className="field-hint">
                  {followUpDaysValid
                    ? `Free consultation through ${formatDate(addDays(followUpDaysNum))}. After that the patient pays the normal fee.`
                    : `Enter a number of days between 1 and ${MAX_FOLLOW_UP_DAYS}.`}
                </span>
              </div>
            )}
          </>
        )}
      </Modal>

      {/* Pause Modal */}
      <Modal
        show={showPauseModal}
        onClose={() => setShowPauseModal(false)}
        title="Pause Consultation"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowPauseModal(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-warning"
              onClick={handlePause}
              disabled={submitting}
            >
              {submitting ? (
                <span className="spinner-border spinner-border-sm" />
              ) : (
                <>
                  <i className="bi bi-pause-circle me-1"></i>
                  Pause
                </>
              )}
            </button>
          </>
        }
      >
        <div className="field">
          <label className="field-label" htmlFor="pause_reason">
            Pause Reason
          </label>
          <select
            id="pause_reason"
            className="select"
            value={pauseForm.pause_reason}
            onChange={(e) =>
              setPauseForm((prev) => ({ ...prev, pause_reason: e.target.value }))
            }
          >
            <option value="WAITING_LAB">Waiting for Lab Results</option>
            <option value="WAITING_RADIOLOGY">Waiting for Radiology</option>
            <option value="PATIENT_NOT_READY">Patient Not Ready</option>
            <option value="OTHER">Other</option>
          </select>
        </div>
        <div className="field mb-0">
          <label className="field-label" htmlFor="pause_notes">
            Notes
          </label>
          <input
            id="pause_notes"
            type="text"
            className="input"
            placeholder="Additional notes..."
            value={pauseForm.pause_notes}
            onChange={(e) => setPauseForm((prev) => ({ ...prev, pause_notes: e.target.value }))}
          />
        </div>
      </Modal>
    </>
  );
}