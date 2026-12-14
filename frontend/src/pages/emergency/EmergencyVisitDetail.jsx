import { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import {
  getEmergencyVisit,
  getEmergencyBilling,
  saveTriageVitals,
  createEmergencyNote,
  orderEmergencyProcedure,
  completeEmergencyProcedure,
  cancelEmergencyProcedure,
  recordEmergencyMedicationAdministration,
  updateEmergencyMedicationOrder,
  orderEmergencyLab,
  cancelEmergencyLabOrder,
  adjustEmergencyLabOrderAmount,
  dischargeHome,
  transferToAdmission,
  emergencyLama,
  emergencyDeceased,
  getAvailableBeds,
  getWards,
  getUsers,
  addEmergencyCharge,
  addInvoiceCharge,
  adjustInvoiceAmount,
  cancelInvoice,
  addEmergencyDiagnosis,
  removeEmergencyDiagnosis,
} from "../../services/api";
import { formatCurrency, formatDateTime } from "../../utils/formatters";
import medicoreLogo from "../../assets/logo.png";
// To use a different image on the right, import it here, e.g.:
// import clinicLogo from "../../assets/clinic-logo.png";
import { toast } from "../../context/ToastContext.jsx";
import Modal from "../../components/Modal";
import PrescriptionModal from "../../components/PrescriptionModal";
import EmergencyProcedureSearch from "../../components/EmergencyProcedureSearch";
import LabTestSearch from "../../components/LabTestSearch";
import DiagnosisSearch from "../../components/DiagnosisSearch";

// ---------------------------------------------------------------------------
// Flash messages (replaces the old inline red error card)
// ---------------------------------------------------------------------------
const flashSuccess = (msg) => toast.success(msg);
const flashError = (msg) =>
  typeof toast.error === "function" ? toast.error(msg || "Something went wrong") : window.alert(msg);

const TRIAGE_META = {
  1: { label: "Resuscitation", badge: "badge-danger" },
  2: { label: "Emergent", badge: "badge-warning" },
  3: { label: "Urgent", badge: "badge-primary" },
  4: { label: "Less Urgent", badge: "badge-info" },
  5: { label: "Non-Urgent", badge: "badge-neutral" },
};

const LAB_BADGE = {
  ORDERED: "badge-warning",
  COLLECTED: "badge-info",
  COMPLETED: "badge-success",
  CANCELLED: "badge-neutral",
};

// ---------------------------------------------------------------------------
// Billing edit / add / delete modal state
// ---------------------------------------------------------------------------
// Shared "Edit amount" modal (medication line / lab order / procedure / any invoice)
const EMPTY_AMOUNT_EDIT = {
  open: false,
  kind: null, // "med" | "lab" | "procedure" | "invoice"
  item: null,
  label: "",
  amount: "",
  description: "",
  reason: "",
};
// Kinds that must give a reason (they go through the generic invoice endpoint)
const REASON_REQUIRED = ["invoice", "procedure"];

// "Add charge" and "Delete charge" modals
const EMPTY_CHARGE = { open: false, description: "", amount: "", source_type: "EMERGENCY", reason: "" };
const EMPTY_DELETE = { open: false, bill: null, target: null, reason: "" };
const CHARGE_TYPES = [
  { value: "EMERGENCY", label: "Emergency" },
  { value: "PROCEDURE", label: "Procedure" },
  { value: "LAB", label: "Laboratory" },
  { value: "RADIOLOGY", label: "Radiology" },
  { value: "PHARMACY", label: "Pharmacy" },
  { value: "CONSULTATION", label: "Consultation" },
  { value: "INPATIENT", label: "Inpatient" },
  { value: "MCH", label: "Maternal & Child Health" },
];

const CLINIC = {
  name: "WELLNESS MEDICAL CLINIC",
  subtitle: "(Kwa Dr. Gordon)", // shown under the clinic name ("" to hide)
  addressLine1: "P.O BOX 80700, MOMBASA",
  addressLine2: "Tel:+254 712 109 615  |  Email: gordon21owens@yahoo.com",
  motto: "YOUR HEALTH, OUR PRIORITY",
  footerName: "Wellness Medical Clinic",
  poweredBy: "Powered by Medicore (www.medicore.com)",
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

const EMPTY_VITALS = {
  weight_kg: "",
  temperature_c: "",
  pulse_bpm: "",
  respiratory_rate: "",
  bp_systolic: "",
  bp_diastolic: "",
  oxygen_saturation: "",
  gcs_score: "",
  pain_score: "",
};

export default function EmergencyVisitDetail() {
  const { id } = useParams();
  const navigate = useNavigate();

  const [ed, setEd] = useState(null);
  const [billing, setBilling] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [generatingPdf, setGeneratingPdf] = useState(false);
  const [activeTab, setActiveTab] = useState("vitals");
  const [saving, setSaving] = useState(false);

  const [vitals, setVitals] = useState(EMPTY_VITALS);
  const [noteText, setNoteText] = useState("");

  // --- Procedure order form (picker itself is <EmergencyProcedureSearch>) ---
  const [selectedProcedure, setSelectedProcedure] = useState("");
  const [procKey, setProcKey] = useState(0);
  const [procedureNotes, setProcedureNotes] = useState("");

  // --- Lab order form (picker itself is <LabTestSearch>) -------------------
  // The ED endpoint takes a list, so picked tests collect here before ordering.
  const [labKey, setLabKey] = useState(0);
  const [selectedLabs, setSelectedLabs] = useState([]); // [{ id, name, price }]
  const [labUrgent, setLabUrgent] = useState(true);
  const [labNotes, setLabNotes] = useState("");
  const [orderingLabs, setOrderingLabs] = useState(false);

  // --- Medicine order form -------------------------------------------------
  // Create / edit is handled by the shared <PrescriptionModal mode="emergency">.
  const [medModal, setMedModal] = useState({ open: false, order: null });
  const openNewMedOrder = () => setMedModal({ open: true, order: null });
  const openEditMedOrder = (order) => setMedModal({ open: true, order });
  const closeMedModal = () => setMedModal({ open: false, order: null });

  // --- Diagnosis form (picker itself is <DiagnosisSearch>) -----------------
  const [selectedDiagnosis, setSelectedDiagnosis] = useState(null);
  const [diagKey, setDiagKey] = useState(0);
  const [diagPrimary, setDiagPrimary] = useState(false);
  const [diagNotes, setDiagNotes] = useState("");

  // --- Billing modals ------------------------------------------------------
  const [amountEdit, setAmountEdit] = useState(EMPTY_AMOUNT_EDIT);
  const [chargeModal, setChargeModal] = useState(EMPTY_CHARGE);
  const [deleteModal, setDeleteModal] = useState(EMPTY_DELETE);

  const [dispositionNotes, setDispositionNotes] = useState("");

  const [wards, setWards] = useState([]);
  const [doctors, setDoctors] = useState([]);
  const [transferWard, setTransferWard] = useState("");
  const [transferBeds, setTransferBeds] = useState([]);
  const [transferForm, setTransferForm] = useState({
    bed: "",
    admitting_doctor: "",
    admission_diagnosis: "",
  });

  useEffect(() => {
    load();
    loadBilling();
    loadWards();
    loadDoctors();
  }, [id]);

  const load = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const data = await getEmergencyVisit(id);
      setEd(data);
    } catch (err) {
      flashError(err.message);
    } finally {
      if (!silent) setLoading(false);
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    await Promise.all([load(true), loadBilling()]);
    setRefreshing(false);
    flashSuccess("Visit refreshed");
  };

  const loadBilling = async () => {
    try {
      const data = await getEmergencyBilling(id);
      setBilling(data);
    } catch (err) {
      flashError(err.message);
    }
  };

  const loadWards = async () => {
    try {
      const data = await getWards();
      setWards(data.results ?? data);
    } catch (err) {
      flashError(err.message);
    }
  };

  const loadDoctors = async () => {
    try {
      const data = await getUsers({ role: "DOCTOR" });
      setDoctors(data.results ?? data);
    } catch (err) {
      flashError(err.message);
    }
  };

  const loadTransferBeds = async (wardId) => {
    try {
      const data = await getAvailableBeds(wardId);
      setTransferBeds(data);
    } catch (err) {
      flashError(err.message);
    }
  };

  const handleVitalsChange = (f) => (e) => setVitals((p) => ({ ...p, [f]: e.target.value }));
  const submitVitals = async (e) => {
    e.preventDefault();
    try {
      await saveTriageVitals({ emergency_visit: id, ...vitals });
      setVitals(EMPTY_VITALS);
      flashSuccess("Vitals saved");
      load(true);
    } catch (err) {
      flashError(err.message);
    }
  };

  const submitNote = async (e) => {
    e.preventDefault();
    try {
      await createEmergencyNote({ emergency_visit: id, note: noteText });
      setNoteText("");
      flashSuccess("Note added");
      load(true);
    } catch (err) {
      flashError(err.message);
    }
  };

  // --- Diagnosis: pick from <DiagnosisSearch> ------------------------------
  const submitDiagnosis = async (e) => {
    e.preventDefault();
    if (!selectedDiagnosis) {
      flashError("Please pick a diagnosis from the list.");
      return;
    }
    try {
      await addEmergencyDiagnosis(id, {
        code: selectedDiagnosis.code,
        is_primary: diagPrimary,
        notes: diagNotes,
      });
      setSelectedDiagnosis(null);
      setDiagKey((k) => k + 1); // clears the picker
      setDiagPrimary(false);
      setDiagNotes("");
      flashSuccess("Diagnosis added");
      load(true);
    } catch (err) {
      flashError(err.message);
    }
  };

  const handleRemoveDiagnosis = async (diagId) => {
    if (!window.confirm("Remove this diagnosis?")) return;
    try {
      await removeEmergencyDiagnosis(id, diagId);
      flashSuccess("Diagnosis removed");
      load(true);
    } catch (err) {
      flashError(err.message);
    }
  };

  // --- Procedure: pick from <EmergencyProcedureSearch> ---------------------
  const handleProcedurePicked = (p) => setSelectedProcedure(p.id);
  const handleProcedureCleared = () => setSelectedProcedure("");

  const submitProcedure = async (e) => {
    e.preventDefault();
    if (!selectedProcedure) {
      flashError("Please pick a procedure from the list.");
      return;
    }
    try {
      await orderEmergencyProcedure(id, { procedure: selectedProcedure, notes: procedureNotes });
      setSelectedProcedure("");
      setProcKey((k) => k + 1); // clears the picker
      setProcedureNotes("");
      flashSuccess("Procedure ordered and added to the bill");
      load(true);
      loadBilling();
    } catch (err) {
      flashError(err.message);
    }
  };

  const handleCompleteProcedure = async (procId) => {
    try {
      await completeEmergencyProcedure(procId);
      flashSuccess("Procedure marked complete");
      load(true);
    } catch (err) {
      flashError(err.message);
    }
  };

  // --- Lab: pick from <LabTestSearch>, collect, then order in one call -----
  const handleLabPicked = (t) => {
    setSelectedLabs((prev) =>
      prev.some((x) => x.id === t.id) ? prev : [...prev, { id: t.id, name: t.name, price: t.price }]
    );
    setLabKey((k) => k + 1); // clears the picker so the next test can be added
  };

  const removeLab = (testId) => setSelectedLabs((prev) => prev.filter((x) => x.id !== testId));

  const submitLabOrder = async (e) => {
    e.preventDefault();
    if (selectedLabs.length === 0) {
      flashError("Pick at least one lab test from the list.");
      return;
    }
    setOrderingLabs(true);
    try {
      await orderEmergencyLab(id, {
        tests: selectedLabs.map((t) => t.id),
        is_urgent: labUrgent,
        clinical_notes: labNotes,
      });
      setSelectedLabs([]);
      setLabNotes("");
      setLabKey((k) => k + 1);
      flashSuccess("Lab tests ordered and added to the bill");
      load(true);
      loadBilling();
    } catch (err) {
      flashError(err.message);
    } finally {
      setOrderingLabs(false);
    }
  };

  const handleCancelLab = async (orderId) => {
    if (!window.confirm("Cancel this lab order?")) return;
    try {
      await cancelEmergencyLabOrder(orderId);
      flashSuccess("Lab order cancelled");
      load(true);
      loadBilling();
    } catch (err) {
      flashError(err.message);
    }
  };

  const handleAdministerMed = async (orderId) => {
    try {
      await recordEmergencyMedicationAdministration({ medication_order: orderId, status: "GIVEN" });
      flashSuccess("Dose recorded and added to the bill");
      load(true);
      loadBilling();
    } catch (err) {
      flashError(err.message);
    }
  };

  // -------------------------------------------------------------------------
  // EDIT AMOUNT — one modal for a medication line, a lab order, a procedure,
  // or any invoice. Whatever is typed is saved and the bill follows it.
  // -------------------------------------------------------------------------
  const openAmountEdit = (kind, item) => {
    const labels = {
      med: item.medicine_name,
      lab: item.test_name,
      procedure: item.procedure_name,
      invoice: item.invoice_number,
    };
    const current =
      kind === "med"
        ? item.total_amount
        : kind === "lab"
        ? item.amount ?? item.test_price
        : kind === "procedure"
        ? item.amount ?? item.procedure_price
        : item.amount;
    setAmountEdit({
      open: true,
      kind,
      item,
      label: labels[kind],
      amount: String(current ?? ""),
      description: kind === "invoice" ? item.description || "" : "",
      reason: "",
    });
  };

  const closeAmountEdit = () => setAmountEdit(EMPTY_AMOUNT_EDIT);

  // useListPrice=true (medication only) clears the custom amount so the
  // normal unit price x quantity applies again.
  const saveAmountEdit = async (useListPrice = false) => {
    const { kind, item, amount, description, reason } = amountEdit;
    const amt = parseFloat(amount);
    if (!useListPrice && (!amt || amt <= 0)) {
      flashError("Enter an amount greater than 0");
      return;
    }
    if (REASON_REQUIRED.includes(kind) && !reason.trim()) {
      flashError("Enter a reason for the change");
      return;
    }
    setSaving(true);
    try {
      if (kind === "med") {
        await updateEmergencyMedicationOrder(item.id, { line_amount: useListPrice ? null : amt });
      } else if (kind === "lab") {
        await adjustEmergencyLabOrderAmount(item.id, { amount: amt, reason: reason.trim() });
      } else if (kind === "procedure") {
        // A procedure's charge is its invoice, so adjust that invoice directly.
        await adjustInvoiceAmount(item.invoice, { amount: amt, reason: reason.trim() });
      } else {
        await adjustInvoiceAmount(item.id, {
          amount: amt,
          description: description.trim() || item.description,
          reason: reason.trim(),
        });
      }
      flashSuccess("Amount updated");
      closeAmountEdit();
      load(true);
      loadBilling();
    } catch (err) {
      flashError(err.message || "Failed to update amount");
    } finally {
      setSaving(false);
    }
  };

  // -------------------------------------------------------------------------
  // ADD CHARGE — raise any invoice on this visit
  // -------------------------------------------------------------------------
  const closeChargeModal = () => setChargeModal(EMPTY_CHARGE);

  const saveCharge = async () => {
    const amt = parseFloat(chargeModal.amount);
    if (!chargeModal.description.trim()) {
      flashError("Enter a description");
      return;
    }
    if (!amt || amt <= 0) {
      flashError("Enter an amount greater than 0");
      return;
    }
    if (!chargeModal.reason.trim()) {
      flashError("Enter a reason for adding this charge");
      return;
    }
    setSaving(true);
    try {
      const description = `${chargeModal.description.trim()} (${ed.visit_number})`;
      if (ed.visit) {
        await addInvoiceCharge({
          patient: ed.patient,
          visit: ed.visit,
          description,
          amount: amt,
          source_type: chargeModal.source_type,
          reason: chargeModal.reason.trim(),
        });
      } else {
        // Rare: visit not linked yet. The ED endpoint links it and raises the invoice.
        await addEmergencyCharge(id, { description: chargeModal.description.trim(), amount: amt });
      }
      flashSuccess("Charge added to the bill");
      closeChargeModal();
      load(true);
      loadBilling();
    } catch (err) {
      flashError(err.message || "Failed to add charge");
    } finally {
      setSaving(false);
    }
  };

  // -------------------------------------------------------------------------
  // DELETE CHARGE — the invoice is cancelled with a reason (refused by the
  // server if money was already paid). If it belongs to a lab order or a
  // procedure that hasn't been done yet, that order is cancelled too so
  // nothing is left running without a charge.
  // -------------------------------------------------------------------------
  const closeDeleteModal = () => setDeleteModal(EMPTY_DELETE);

  const confirmDelete = async () => {
    const { bill, target, reason } = deleteModal;
    if (!reason.trim()) {
      flashError("Enter a reason for deleting this charge");
      return;
    }
    setSaving(true);
    try {
      await cancelInvoice(bill.id, { reason: reason.trim() });
      try {
        if (target?.kind === "lab" && target.item.status === "ORDERED") {
          await cancelEmergencyLabOrder(target.item.id);
        } else if (target?.kind === "procedure" && target.item.status === "ORDERED") {
          await cancelEmergencyProcedure(target.item.id);
        }
      } catch (err) {
        flashError(`Charge deleted, but the linked order could not be cancelled: ${err.message}`);
      }
      flashSuccess("Charge deleted");
      closeDeleteModal();
    } catch (err) {
      flashError(err.message || "Failed to delete charge");
    } finally {
      setSaving(false);
      load(true);
      loadBilling();
    }
  };

  const handleDischargeHome = async (e) => {
    e.preventDefault();
    try {
      await dischargeHome(id, { disposition_notes: dispositionNotes });
      flashSuccess("Patient discharged home");
      load(true);
      loadBilling();
    } catch (err) {
      flashError(err.message);
    }
  };

  const handleLama = async (e) => {
    e.preventDefault();
    try {
      await emergencyLama(id, { disposition_notes: dispositionNotes });
      flashSuccess("Recorded: left against medical advice");
      load(true);
      loadBilling();
    } catch (err) {
      flashError(err.message);
    }
  };

  const handleDeceased = async (e) => {
    e.preventDefault();
    try {
      await emergencyDeceased(id, { disposition_notes: dispositionNotes });
      flashSuccess("Patient recorded as deceased");
      load(true);
      loadBilling();
    } catch (err) {
      flashError(err.message);
    }
  };

  const handleTransferWardChange = (e) => {
    setTransferWard(e.target.value);
    setTransferForm((p) => ({ ...p, bed: "" }));
    if (e.target.value) loadTransferBeds(e.target.value);
  };

  const handleTransferFormChange = (f) => (e) => setTransferForm((p) => ({ ...p, [f]: e.target.value }));

  const submitTransfer = async (e) => {
    e.preventDefault();
    try {
      // If the admission diagnosis box is empty, fall back to the visit's primary diagnosis.
      const primary = (ed?.diagnoses || []).find((d) => d.is_primary);
      const admission = await transferToAdmission(id, {
        bed: transferForm.bed,
        admitting_doctor: transferForm.admitting_doctor,
        admission_diagnosis:
          transferForm.admission_diagnosis || (primary ? `${primary.code} — ${primary.description}` : ""),
        disposition_notes: dispositionNotes,
      });
      flashSuccess("Patient transferred to admission");
      navigate(`/inpatient/admissions/${admission.admission ? admission.admission : ""}`);
    } catch (err) {
      flashError(err.message);
    }
  };

  const hasOutstandingBalance = Number(billing?.balance || 0) > 0;

  const getStatusLabel = (status) => {
    const labelMap = {
      IN_ED: "In ED",
      ADMITTED: "Admitted",
      DISCHARGED: "Discharged",
      TRANSFERRED_OUT: "Transferred Out",
      LAMA: "Left Against Medical Advice",
      DECEASED: "Deceased",
    };
    return labelMap[status] || status;
  };

  const generateEmergencyReportPdf = async (visit, billingData) => {
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const marginX = 12;
    const year = new Date().getFullYear();
    const footerLineY = pageHeight - 15;
    const contentWidth = pageWidth - marginX * 2;

    const [base64LogoLeft, base64LogoRight] = await Promise.all([
      getImageBase64(RC_LOGOS.left),
      getImageBase64(RC_LOGOS.right),
    ]);
    const triage = TRIAGE_META[visit.triage_level] || { label: "—" };

    // --- Header: logo at the far LEFT, logo at the far RIGHT,
    //     clinic details centred between them ---
    const LOGO_TOP = 6;
    const LOGO_MAX_H = 14;
    const LOGO_MAX_W = 26; // kept narrow so the centred text never runs under a logo

    const drawLogo = (base64, side) => {
      if (!base64) return;
      try {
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
      } catch (e) {
        console.warn("Could not render logo in PDF:", e);
      }
    };

    drawLogo(base64LogoLeft, "left");
    drawLogo(base64LogoRight, "right");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(15);
    doc.setTextColor(...RC_NAVY);
    doc.text(CLINIC.name, pageWidth / 2, 11, { align: "center" });

    if (CLINIC.subtitle) {
      doc.setFont("helvetica", "bold");
      doc.setFontSize(8);
      doc.setTextColor(...RC_NAVY);
      doc.text(CLINIC.subtitle, pageWidth / 2, 15.5, { align: "center" });
    }

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    doc.setTextColor(...RC_BLACK);
    doc.text(CLINIC.addressLine1, pageWidth / 2, 19, { align: "center" });
    doc.text(CLINIC.addressLine2, pageWidth / 2, 22, { align: "center" });

    if (CLINIC.motto) {
      doc.setFont("helvetica", "italic");
      doc.setFontSize(7);
      doc.setTextColor(110, 110, 110);
      doc.text(CLINIC.motto, pageWidth / 2, 25, { align: "center" });
    }

    doc.setDrawColor(...RC_NAVY);
    doc.setLineWidth(0.6);
    doc.line(marginX, 26.8, pageWidth - marginX, 26.8);

    // --- Title (generated date sits on the right of the title row,
    //     because the top-right corner is now taken by the logo) ---
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.setTextColor(...RC_NAVY);
    doc.text("EMERGENCY VISIT REPORT", pageWidth / 2, 31.5, { align: "center" });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(6);
    doc.setTextColor(110, 110, 110);
    doc.text(`Generated ${formatDateTime(new Date())}`, pageWidth - marginX, 31.5, { align: "right" });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...RC_BLACK);
    doc.text(`Visit No: ${visit.visit_number || "N/A"}`, marginX, 36.5);
    doc.text(
      `Arrived: ${visit.arrived_at ? formatDateTime(visit.arrived_at) : "N/A"}`,
      pageWidth - marginX,
      36.5,
      { align: "right" }
    );

    const gridStyles = {
      font: "helvetica",
      fontSize: 7.5,
      cellPadding: 1.3,
      lineColor: RC_BORDER,
      lineWidth: 0.2,
      textColor: RC_BLACK,
      overflow: "linebreak",
      valign: "middle",
    };
    const labelCol = { fontStyle: "bold", fillColor: RC_GREY, cellWidth: 30 };
    const pageMargin = { top: 14, left: marginX, right: marginX, bottom: 24 };

    const sectionTitle = (title, y) => {
      if (y > footerLineY - 30) {
        doc.addPage();
        y = 18;
      }
      doc.setFont("helvetica", "bold");
      doc.setFontSize(9);
      doc.setTextColor(...RC_NAVY);
      doc.text(title, marginX, y);
      return y + 2.5;
    };

    let y = sectionTitle("1. Patient & Visit Summary", 42);
    const valueW = (contentWidth - 60) / 2;
    autoTable(doc, {
      startY: y,
      margin: pageMargin,
      theme: "grid",
      styles: gridStyles,
      columnStyles: {
        0: labelCol,
        1: { cellWidth: valueW },
        2: labelCol,
        3: { cellWidth: valueW },
      },
      body: [
        ["Visit Number", visit.visit_number || "N/A", "Patient Name", visit.patient_name || "N/A"],
        ["Hospital Number", visit.hospital_number || "N/A", "Status", getStatusLabel(visit.status)],
        ["Bay", visit.bay_number || "Unassigned", "Arrival Mode", visit.arrival_mode || "N/A"],
        ["Triage Level", triage.label, "Arrived At", visit.arrived_at ? formatDateTime(visit.arrived_at) : "N/A"],
        ["Duration in ED", `${(Number(visit.duration_hours) || 0).toFixed(1)} hrs`, "", ""],
        ["Chief Complaint", { content: visit.chief_complaint || "—", colSpan: 3 }],
        ["Disposition Notes", { content: visit.disposition_notes || "—", colSpan: 3 }],
      ],
    });
    y = doc.lastAutoTable.finalY + 6;

    y = sectionTitle("2. Financial & Billing Summary", y);
    const bw = (contentWidth - 3 * 28) / 3;
    autoTable(doc, {
      startY: y,
      margin: pageMargin,
      theme: "grid",
      styles: gridStyles,
      columnStyles: {
        0: { ...labelCol, cellWidth: 28 },
        1: { cellWidth: bw, halign: "right" },
        2: { ...labelCol, cellWidth: 28 },
        3: { cellWidth: bw, halign: "right" },
        4: { ...labelCol, cellWidth: 28 },
        5: { cellWidth: bw, halign: "right" },
      },
      body: [[
        "Grand Total", formatCurrency(billingData?.grand_total || 0),
        "Amount Paid", formatCurrency(billingData?.amount_paid || 0),
        "Balance", formatCurrency(billingData?.balance || 0),
      ]],
    });
    y = doc.lastAutoTable.finalY + 3;

    const invoicesList = billingData?.invoices || [];
    if (invoicesList.length > 0) {
      autoTable(doc, {
        startY: y,
        margin: pageMargin,
        head: [["Invoice #", "Description", "Amount", "Balance", "Status"]],
        body: invoicesList.map((inv) => [
          inv.invoice_number || "-",
          inv.description || "-",
          formatCurrency(inv.amount),
          formatCurrency(inv.balance),
          inv.status || "-",
        ]),
        theme: "grid",
        styles: { ...gridStyles, fontSize: 6.8, cellPadding: 1, lineColor: [191, 191, 191] },
        headStyles: { fillColor: RC_NAVY, textColor: [255, 255, 255], fontStyle: "bold", lineColor: RC_NAVY },
        alternateRowStyles: { fillColor: RC_GREY },
        columnStyles: {
          2: { halign: "right" },
          3: { halign: "right", fontStyle: "bold" },
        },
      });
      y = doc.lastAutoTable.finalY + 6;
    } else {
      y += 4;
    }

    const renderTableSection = (title, head, rows, emptyLabel, columnStyles = {}) => {
      y = sectionTitle(title, y);
      if (rows.length > 0) {
        autoTable(doc, {
          startY: y,
          margin: pageMargin,
          head: [head],
          body: rows,
          theme: "grid",
          styles: { ...gridStyles, fontSize: 6.8, cellPadding: 1, lineColor: [191, 191, 191] },
          headStyles: { fillColor: RC_NAVY, textColor: [255, 255, 255], fontStyle: "bold", lineColor: RC_NAVY },
          alternateRowStyles: { fillColor: RC_GREY },
          columnStyles,
        });
        y = doc.lastAutoTable.finalY + 6;
      } else {
        doc.setFont("helvetica", "italic");
        doc.setFontSize(8);
        doc.setTextColor(110, 110, 110);
        doc.text(emptyLabel, marginX, y + 3);
        y += 10;
      }
    };

    renderTableSection(
      "3. Triage Vitals",
      ["Recorded At", "BP (mmHg)", "Temp (°C)", "Pulse (bpm)", "SpO2 (%)", "GCS", "Pain"],
      (visit.vitals || []).map((v) => [
        formatDateTime(v.recorded_at),
        `${v.bp_systolic ?? "—"}/${v.bp_diastolic ?? "—"}`,
        v.temperature_c ?? "—",
        v.pulse_bpm ?? "—",
        v.oxygen_saturation ?? "—",
        v.gcs_score ?? "—",
        v.pain_score ?? "—",
      ]),
      "No vitals recorded."
    );

    renderTableSection(
      "4. Diagnoses",
      ["Code", "Description", "Type", "Notes"],
      (visit.diagnoses || []).map((d) => [
        d.code,
        d.description,
        d.is_primary ? "Primary" : "Secondary",
        d.notes || "—",
      ]),
      "No diagnoses recorded.",
      { 0: { cellWidth: 20 } }
    );

    renderTableSection(
      "5. Clinical Notes",
      ["Date / Time", "Author", "Note"],
      (visit.notes || []).map((n) => [formatDateTime(n.created_at), n.author_name || "-", n.note || "-"]),
      "No notes recorded.",
      { 2: { cellWidth: 100 } }
    );

    renderTableSection(
      "6. Ordered Procedures",
      ["Procedure", "Notes", "Status"],
      (visit.procedures || []).map((p) => [p.procedure_name || "-", p.notes || "—", p.status || "-"]),
      "No procedures recorded."
    );

    renderTableSection(
      "7. Medication Orders",
      ["Medicine", "Dosage", "Route", "Qty", "Status"],
      (visit.medication_orders || []).map((m) => [
        m.medicine_name || "-",
        m.dosage || "-",
        m.route || "-",
        m.quantity ?? "—",
        m.is_active ? "Active" : "Completed",
      ]),
      "No medication orders recorded."
    );

    renderTableSection(
      "8. Laboratory",
      ["Test", "Priority", "Status", "Result"],
      (visit.lab_orders || []).map((o) => [
        o.test_name || "-",
        o.is_urgent ? "STAT" : "Routine",
        o.status || "-",
        o.result ? o.result.result_text || "See attached file" : "Pending",
      ]),
      "No lab tests ordered.",
      { 3: { cellWidth: 70 } }
    );

    const blockHeight = 42;
    if (y + blockHeight > footerLineY - 2) {
      doc.addPage();
      y = 18;
    }
    const stampSize = 28;
    const stampW = 60;
    doc.setDrawColor(...RC_BLACK);
    doc.setLineWidth(0.25);
    doc.rect(marginX, y, stampW, stampSize);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7);
    doc.setTextColor(...RC_BLACK);
    doc.text("Official Clinic Stamp", marginX + stampW / 2, y + 5, { align: "center" });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6);
    doc.setTextColor(120, 120, 120);
    doc.text("(Stamp here)", marginX + stampW / 2, y + stampSize / 2 + 2, { align: "center" });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.5);
    doc.setTextColor(110, 110, 110);
    doc.text(
      "This report reflects the emergency department record at the time of generation.",
      pageWidth - marginX,
      y + 4,
      { align: "right" }
    );

    const sigY = y + stampSize + 6;
    doc.setDrawColor(...RC_BLACK);
    doc.setLineWidth(0.25);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7);
    doc.setTextColor(...RC_BLACK);
    doc.text("Attending Physician / Nurse Signature:", marginX, sigY);
    doc.line(marginX, sigY + 6, pageWidth / 2 - 3, sigY + 6);
    doc.text("Date:", pageWidth / 2 + 3, sigY);
    doc.line(pageWidth / 2 + 3, sigY + 6, pageWidth - marginX, sigY + 6);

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
      doc.text("This is an official medical record. Duplication is prohibited.", marginX, footerLineY + 7.5);

      if (totalPages > 1) {
        doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, footerLineY + 7.5, { align: "right" });
      }
    }

    doc.save(`Emergency_Visit_Report_${visit.visit_number}.pdf`);
  };

  const handleDownloadPdfReport = async () => {
    if (!ed) return;
    setGeneratingPdf(true);
    try {
      await generateEmergencyReportPdf(ed, billing);
      flashSuccess("PDF report downloaded");
    } catch (err) {
      flashError(err.message || "Failed to generate PDF report.");
    } finally {
      setGeneratingPdf(false);
    }
  };

  if (loading) {
    return (
      <div className="loading-screen">
        <div className="spinner spinner-lg"></div>
        <span className="loading-screen__label">Loading emergency visit...</span>
      </div>
    );
  }

  if (!ed) {
    return (
      <div className="card">
        <div className="card-body text-center" style={{ padding: "var(--space-8, 2rem)" }}>
          <p className="text-muted">This emergency visit could not be loaded.</p>
          <div className="flex gap-2" style={{ justifyContent: "center" }}>
            <button className="btn btn-secondary" onClick={() => navigate("/emergency")}>
              <i className="bi bi-arrow-left me-1"></i> Back to ED Board
            </button>
            <button className="btn btn-primary" onClick={() => load()}>
              <i className="bi bi-arrow-clockwise me-1"></i> Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  const isActive = ed.status === "IN_ED";

  const getStatusBadge = (status) => {
    const statusMap = {
      IN_ED: "badge-primary",
      ADMITTED: "badge-info",
      DISCHARGED: "badge-success",
      TRANSFERRED_OUT: "badge-info",
      LAMA: "badge-warning",
      DECEASED: "badge-danger",
    };
    return statusMap[status] || "badge-neutral";
  };

  const triage = TRIAGE_META[ed.triage_level] || { label: "—", badge: "badge-neutral" };
  const durationHours = Number(ed.duration_hours) || 0;

  const vitalsList = ed.vitals || [];
  const notesList = ed.notes || [];
  const diagnosesList = ed.diagnoses || [];
  const proceduresList = ed.procedures || [];
  const labOrdersList = ed.lab_orders || [];
  const medOrdersList = ed.medication_orders || [];
  const medOrdersTotal = medOrdersList.reduce((sum, m) => sum + Number(m.total_amount || 0), 0);

  // Finds the lab order / procedure an invoice belongs to, so deleting the
  // charge can also cancel that order. Anything else is a plain invoice.
  const deleteTargetFor = (bill) => {
    const same = (a) => a != null && String(a) === String(bill.id);
    const lab = labOrdersList.find((o) => same(o.invoice));
    if (lab) return { kind: "lab", item: lab };
    const proc = proceduresList.find((p) => same(p.invoice));
    if (proc) return { kind: "procedure", item: proc };
    return { kind: "invoice", item: bill };
  };

  const tabs = [
    { key: "vitals", label: "Vitals", icon: "bi-heart-pulse", count: vitalsList.length },
    { key: "notes", label: "Notes", icon: "bi-file-text", count: notesList.length },
    { key: "diagnosis", label: "Diagnosis", icon: "bi-clipboard2-pulse", count: diagnosesList.length },
    { key: "procedures", label: "Procedures", icon: "bi-scissors", count: proceduresList.length },
    { key: "labs", label: "Lab", icon: "bi-droplet", count: labOrdersList.length },
    { key: "medications", label: "Medications", icon: "bi-capsule", count: medOrdersList.length },
    { key: "billing", label: "Billing", icon: "bi-currency-dollar", alert: hasOutstandingBalance },
    ...(isActive ? [{ key: "disposition", label: "Disposition", icon: "bi-door-open" }] : []),
  ];
  const currentTab = tabs.some((t) => t.key === activeTab) ? activeTab : "vitals";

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
          display: flex;
          gap: 2px;
          overflow-x: auto;
          border-bottom: 1px solid var(--border, #e5e7eb);
          padding: 0 var(--space-3, 0.75rem);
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
        .ed-chips { display: flex; flex-wrap: wrap; gap: var(--space-2, 0.5rem); margin-top: var(--space-2, 0.5rem); }
        .ed-chip {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 4px 6px 4px 10px;
          border: 1px solid var(--border, #e5e7eb);
          border-radius: 999px;
          background: var(--surface-muted, #f3f4f6);
          font-size: 0.8125rem;
        }
        .ed-chip__remove {
          border: none;
          background: none;
          cursor: pointer;
          padding: 0 4px;
          font-size: 1rem;
          line-height: 1;
          color: var(--text-muted, #6b7280);
        }
        .ed-chip__remove:hover { color: var(--danger, #dc2626); }
        @media (max-width: 992px) {
          .ed-side, .ed-main { grid-column: span 12; }
        }
      `}</style>

      <div className="page-header">
        <div>
          <div className="page-eyebrow">Emergency Department</div>
          <h1 className="page-title">{ed.visit_number}</h1>
          <p className="page-subtitle">
            {ed.patient_name} • {ed.hospital_number}
          </p>
        </div>
        <div className="page-header__actions">
          <button className="btn btn-secondary" onClick={() => navigate("/emergency")}>
            <i className="bi bi-arrow-left me-1"></i> Back to ED Board
          </button>
          <button className="btn btn-primary" onClick={handleDownloadPdfReport} disabled={generatingPdf}>
            <i className="bi bi-file-earmark-pdf me-1"></i>
            {generatingPdf ? "Generating..." : "PDF Report"}
          </button>
          <button className="btn btn-secondary" onClick={handleRefresh} disabled={refreshing}>
            <i className="bi bi-arrow-clockwise me-1"></i> {refreshing ? "Refreshing..." : "Refresh"}
          </button>
        </div>
      </div>

      <div className="ed-layout">
        <aside className="ed-side">
          <div className="card">
            <div className="card-body">
              <div className="patient-header">
                <div className="avatar avatar-lg">
                  <i className="bi bi-heart-pulse fs-2xl"></i>
                </div>
                <div className="patient-header__meta">
                  <div className="patient-header__name">{ed.patient_name}</div>
                  <div className="patient-header__sub">
                    <span className="patient-header__id">
                      <i className="bi bi-hash me-1"></i> {ed.hospital_number}
                    </span>
                  </div>
                </div>
              </div>

              <div style={{ marginTop: "var(--space-3)" }}>
                <div className="ed-row">
                  <span className="ed-row__label">Status</span>
                  <span className="ed-row__value">
                    <span className={`badge ${getStatusBadge(ed.status)}`}>
                      <span className="badge-dot"></span>
                      {getStatusLabel(ed.status)}
                    </span>
                  </span>
                </div>
                <div className="ed-row">
                  <span className="ed-row__label">Triage</span>
                  <span className="ed-row__value">
                    <span className={`badge ${triage.badge}`}>
                      <span className="badge-dot"></span>
                      {triage.label}
                    </span>
                  </span>
                </div>
                <div className="ed-row">
                  <span className="ed-row__label">Bay</span>
                  <span className="ed-row__value">{ed.bay_number || "—"}</span>
                </div>
                <div className="ed-row">
                  <span className="ed-row__label">Arrival</span>
                  <span className="ed-row__value">
                    <span className="tag">{ed.arrival_mode}</span>
                  </span>
                </div>
                <div className="ed-row">
                  <span className="ed-row__label">Arrived</span>
                  <span className="ed-row__value">{new Date(ed.arrived_at).toLocaleString()}</span>
                </div>
                <div className="ed-row">
                  <span className="ed-row__label">Time in ED</span>
                  <span className="ed-row__value">
                    <i className="bi bi-clock me-1"></i>
                    {durationHours.toFixed(1)} hrs
                  </span>
                </div>
              </div>

              {ed.chief_complaint && (
                <div style={{ marginTop: "var(--space-3)" }}>
                  <div className="text-sm text-muted">Chief Complaint</div>
                  <div className="diagnosis-chip">
                    <span className="diagnosis-chip__code">CC</span>
                    {ed.chief_complaint}
                  </div>
                </div>
              )}

              {diagnosesList.length > 0 && (
                <div style={{ marginTop: "var(--space-3)" }}>
                  <div className="text-sm text-muted">Diagnosis</div>
                  {diagnosesList.map((d) => (
                    <div key={d.id} className="diagnosis-chip">
                      <span className="diagnosis-chip__code">{d.code}</span>
                      {d.description}
                      {d.is_primary && (
                        <span className="badge badge-primary" style={{ marginLeft: 6 }}>
                          Primary
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {ed.disposition_notes && (
                <div style={{ marginTop: "var(--space-3)" }}>
                  <div className="text-sm text-muted">Disposition Notes</div>
                  <div className="text-sm">{ed.disposition_notes}</div>
                </div>
              )}
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <h5 className="card-title">
                <i className="bi bi-currency-dollar me-1"></i> Bill Summary
              </h5>
              {hasOutstandingBalance && (
                <span className="badge badge-warning">
                  <span className="badge-dot"></span>
                  Unpaid
                </span>
              )}
            </div>
            <div className="card-body">
              {!billing ? (
                <div className="text-sm text-muted">Loading billing...</div>
              ) : (
                <>
                  <div className="ed-row">
                    <span className="ed-row__label">Grand Total</span>
                    <span className="ed-row__value">{formatCurrency(billing.grand_total)}</span>
                  </div>
                  <div className="ed-row">
                    <span className="ed-row__label">Amount Paid</span>
                    <span className="ed-row__value">{formatCurrency(billing.amount_paid)}</span>
                  </div>
                  <div className="ed-row">
                    <span className="ed-row__label">Balance</span>
                    <span className="ed-row__value" style={{ color: hasOutstandingBalance ? "#b45309" : undefined }}>
                      {formatCurrency(billing.balance)}
                    </span>
                  </div>
                  <div className="flex gap-2 flex-wrap" style={{ marginTop: "var(--space-3)" }}>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setActiveTab("billing")}
                    >
                      <i className="bi bi-receipt me-1"></i> View Invoices
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => navigate("/billing/bulk-payment")}
                      disabled={!hasOutstandingBalance}
                    >
                      <i className="bi bi-cash-stack me-1"></i> Bulk Payment
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </aside>

        <section className="ed-main">
          <div className="card">
            <div className="ed-tabs" role="tablist">
              {tabs.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={currentTab === t.key}
                  className={`ed-tab ${currentTab === t.key ? "is-active" : ""}`}
                  onClick={() => setActiveTab(t.key)}
                >
                  <i className={`bi ${t.icon}`}></i>
                  {t.label}
                  {typeof t.count === "number" && t.count > 0 && <span className="ed-tab__count">{t.count}</span>}
                  {t.alert && <span className="ed-tab__dot" title="Unpaid balance"></span>}
                </button>
              ))}
            </div>

            <div className="card-body">
              {/* ------------------------- VITALS ------------------------- */}
              {currentTab === "vitals" && (
                <>
                  {isActive && (
                    <form onSubmit={submitVitals} style={{ marginBottom: "var(--space-4)" }}>
                      <div className="vitals-grid">
                        <div className="field">
                          <label className="field-label">Weight (kg)</label>
                          <input
                            type="number"
                            className="input"
                            placeholder="Weight"
                            value={vitals.weight_kg}
                            onChange={handleVitalsChange("weight_kg")}
                          />
                        </div>
                        <div className="field">
                          <label className="field-label">Temp (°C)</label>
                          <input
                            type="number"
                            className="input"
                            placeholder="Temp"
                            value={vitals.temperature_c}
                            onChange={handleVitalsChange("temperature_c")}
                          />
                        </div>
                        <div className="field">
                          <label className="field-label">Pulse (bpm)</label>
                          <input
                            type="number"
                            className="input"
                            placeholder="Pulse"
                            value={vitals.pulse_bpm}
                            onChange={handleVitalsChange("pulse_bpm")}
                          />
                        </div>
                        <div className="field">
                          <label className="field-label">Resp. Rate</label>
                          <input
                            type="number"
                            className="input"
                            placeholder="Resp rate"
                            value={vitals.respiratory_rate}
                            onChange={handleVitalsChange("respiratory_rate")}
                          />
                        </div>
                        <div className="field">
                          <label className="field-label">BP Systolic</label>
                          <input
                            type="number"
                            className="input"
                            placeholder="Systolic"
                            value={vitals.bp_systolic}
                            onChange={handleVitalsChange("bp_systolic")}
                          />
                        </div>
                        <div className="field">
                          <label className="field-label">BP Diastolic</label>
                          <input
                            type="number"
                            className="input"
                            placeholder="Diastolic"
                            value={vitals.bp_diastolic}
                            onChange={handleVitalsChange("bp_diastolic")}
                          />
                        </div>
                        <div className="field">
                          <label className="field-label">SpO2 (%)</label>
                          <input
                            type="number"
                            className="input"
                            placeholder="SpO2"
                            value={vitals.oxygen_saturation}
                            onChange={handleVitalsChange("oxygen_saturation")}
                          />
                        </div>
                        <div className="field">
                          <label className="field-label">GCS Score</label>
                          <input
                            type="number"
                            className="input"
                            placeholder="GCS"
                            value={vitals.gcs_score}
                            onChange={handleVitalsChange("gcs_score")}
                          />
                        </div>
                        <div className="field">
                          <label className="field-label">Pain Score (0-10)</label>
                          <input
                            type="number"
                            className="input"
                            placeholder="Pain"
                            value={vitals.pain_score}
                            onChange={handleVitalsChange("pain_score")}
                          />
                        </div>
                      </div>
                      <button type="submit" className="btn btn-primary" style={{ marginTop: "var(--space-3)" }}>
                        <i className="bi bi-floppy me-1"></i> Save Vitals
                      </button>
                    </form>
                  )}
                  {vitalsList.length === 0 ? (
                    <div className="text-sm text-muted text-center" style={{ padding: "var(--space-4)" }}>
                      No vitals recorded
                    </div>
                  ) : (
                    <div className="table-scroll ed-scroll">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Date/Time</th>
                            <th className="cell-numeric">BP</th>
                            <th className="cell-numeric">Temp</th>
                            <th className="cell-numeric">Pulse</th>
                            <th className="cell-numeric">SpO2</th>
                            <th className="cell-numeric">GCS</th>
                            <th className="cell-numeric">Pain</th>
                          </tr>
                        </thead>
                        <tbody>
                          {vitalsList.map((v) => (
                            <tr key={v.id}>
                              <td>{new Date(v.recorded_at).toLocaleString()}</td>
                              <td className="cell-numeric">
                                {v.bp_systolic}/{v.bp_diastolic}
                              </td>
                              <td className="cell-numeric">{v.temperature_c}°C</td>
                              <td className="cell-numeric">{v.pulse_bpm}</td>
                              <td className="cell-numeric">{v.oxygen_saturation}%</td>
                              <td className="cell-numeric">{v.gcs_score}</td>
                              <td className="cell-numeric">{v.pain_score}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}

              {/* -------------------------- NOTES -------------------------- */}
              {currentTab === "notes" && (
                <>
                  {isActive && (
                    <form onSubmit={submitNote} style={{ marginBottom: "var(--space-4)" }}>
                      <div className="field">
                        <textarea
                          className="textarea"
                          placeholder="Enter note..."
                          value={noteText}
                          onChange={(e) => setNoteText(e.target.value)}
                          required
                        />
                      </div>
                      <button type="submit" className="btn btn-primary" style={{ marginTop: "var(--space-3)" }}>
                        <i className="bi bi-plus-circle me-1"></i> Add Note
                      </button>
                    </form>
                  )}
                  {notesList.length === 0 ? (
                    <div className="text-sm text-muted text-center" style={{ padding: "var(--space-4)" }}>
                      No notes recorded
                    </div>
                  ) : (
                    <div className="timeline ed-scroll">
                      {notesList.map((n) => (
                        <div key={n.id} className="timeline-item">
                          <div className="timeline-item__title">{n.note}</div>
                          <div className="timeline-item__time">
                            {n.author_name} • {new Date(n.created_at).toLocaleString()}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}

              {/* ----------------------- DIAGNOSIS ------------------------ */}
              {currentTab === "diagnosis" && (
                <>
                  {isActive && (
                    <form onSubmit={submitDiagnosis} style={{ marginBottom: "var(--space-4)" }}>
                      {/* Click to browse every ICD-10 code, type to search, or add
                          a missing one from the pop-up. */}
                      <DiagnosisSearch
                        key={diagKey}
                        id={`ed-diag-${id}`}
                        label=""
                        required
                        excludeCodes={diagnosesList.map((d) => d.code)}
                        onSelect={setSelectedDiagnosis}
                        onClear={() => setSelectedDiagnosis(null)}
                      />
                      <div
                        style={{
                          display: "flex",
                          gap: "var(--space-3)",
                          alignItems: "center",
                          marginTop: "var(--space-3)",
                        }}
                      >
                        <div className="field" style={{ marginBottom: 0, flex: 1, minWidth: 0 }}>
                          <input
                            type="text"
                            className="input"
                            placeholder="Notes (optional)"
                            maxLength={255}
                            value={diagNotes}
                            onChange={(e) => setDiagNotes(e.target.value)}
                          />
                        </div>
                        <label
                          className="text-sm"
                          style={{ display: "flex", alignItems: "center", gap: 6, whiteSpace: "nowrap" }}
                        >
                          <input
                            type="checkbox"
                            checked={diagPrimary}
                            onChange={(e) => setDiagPrimary(e.target.checked)}
                          />
                          Primary
                        </label>
                        <button type="submit" className="btn btn-primary" disabled={!selectedDiagnosis}>
                          <i className="bi bi-plus-circle me-1"></i> Add
                        </button>
                      </div>
                    </form>
                  )}

                  {diagnosesList.length === 0 ? (
                    <div className="text-sm text-muted text-center" style={{ padding: "var(--space-4)" }}>
                      No diagnoses recorded
                    </div>
                  ) : (
                    <div className="rx-list ed-scroll">
                      {diagnosesList.map((d) => (
                        <div key={d.id} className="rx-item">
                          <div style={{ minWidth: 0 }}>
                            <div className="rx-item__name">
                              {d.code} — {d.description}{" "}
                              {d.is_primary && <span className="badge badge-primary">Primary</span>}
                            </div>
                            <div className="rx-item__detail">
                              {d.notes || "—"} • {d.diagnosed_by_name} • {new Date(d.diagnosed_at).toLocaleString()}
                            </div>
                          </div>
                          {isActive && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => handleRemoveDiagnosis(d.id)}
                            >
                              Remove
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}

              {/* ----------------------- PROCEDURES ----------------------- */}
              {currentTab === "procedures" && (
                <>
                  {isActive && (
                    <form onSubmit={submitProcedure} style={{ marginBottom: "var(--space-4)" }}>
                      <div
                        className="field-row"
                        style={{
                          display: "flex",
                          gap: "var(--space-2)",
                          alignItems: "flex-start",
                          flexWrap: "nowrap",
                        }}
                      >
                        {/* Click to browse every ED procedure, type to search,
                            or add a missing one from the pop-up. */}
                        <div style={{ flex: "2 1 0", minWidth: 0 }}>
                          <EmergencyProcedureSearch
                            key={procKey}
                            id={`ed-proc-${id}`}
                            label=""
                            required
                            placeholder="Click to browse or search procedures..."
                            onSelect={handleProcedurePicked}
                            onClear={handleProcedureCleared}
                          />
                        </div>

                        <div className="field" style={{ marginBottom: 0, flex: "1 1 0" }}>
                          <input
                            type="text"
                            className="input"
                            placeholder="Notes"
                            value={procedureNotes}
                            onChange={(e) => setProcedureNotes(e.target.value)}
                          />
                        </div>

                        <div className="field" style={{ marginBottom: 0, flex: "0 0 auto" }}>
                          <button type="submit" className="btn btn-primary">
                            <i className="bi bi-plus-circle me-1"></i> Order
                          </button>
                        </div>
                      </div>
                    </form>
                  )}
                  {proceduresList.length === 0 ? (
                    <div className="text-sm text-muted text-center" style={{ padding: "var(--space-4)" }}>
                      No procedures ordered
                    </div>
                  ) : (
                    <div className="rx-list ed-scroll">
                      {proceduresList.map((p) => {
                        const cancelled = p.status === "CANCELLED";
                        return (
                          <div key={p.id} className="rx-item">
                            <div style={{ minWidth: 0 }}>
                              <div className="rx-item__name">{p.procedure_name}</div>
                              <div className="rx-item__detail">
                                {p.notes || "—"} • {formatCurrency(p.amount ?? p.procedure_price)}
                                {p.invoice_status && p.invoice_status !== "PAID" && (
                                  <span className="text-muted"> • {p.invoice_status}</span>
                                )}
                              </div>
                            </div>
                            <div className="flex gap-2 align-items-center">
                              <span
                                className={`badge ${
                                  p.status === "ORDERED"
                                    ? "badge-warning"
                                    : p.status === "IN_PROGRESS"
                                    ? "badge-info"
                                    : cancelled
                                    ? "badge-neutral"
                                    : "badge-success"
                                }`}
                              >
                                <span className="badge-dot"></span>
                                {p.status}
                              </span>
                              {p.invoice && !cancelled && p.invoice_status !== "CANCELLED" && (
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  title="Edit billed amount"
                                  onClick={() => openAmountEdit("procedure", p)}
                                >
                                  <i className="bi bi-cash-coin"></i>
                                </button>
                              )}
                              {isActive && p.status === "ORDERED" && (
                                <button
                                  className="btn btn-success btn-sm"
                                  onClick={() => handleCompleteProcedure(p.id)}
                                >
                                  <i className="bi bi-check me-1"></i> Complete
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}

              {/* --------------------------- LAB --------------------------- */}
              {currentTab === "labs" && (
                <>
                  {isActive && (
                    <form onSubmit={submitLabOrder} style={{ marginBottom: "var(--space-4)" }}>
                      {/* Click to browse every lab test, type to search, or add
                          a missing one from the pop-up. Each pick is added to
                          the list below; the picker clears for the next test. */}
                      <LabTestSearch
                        key={labKey}
                        id={`ed-lab-${id}`}
                        label=""
                        placeholder="Click to browse or search lab tests..."
                        onSelect={handleLabPicked}
                      />

                      {selectedLabs.length > 0 && (
                        <div className="ed-chips">
                          {selectedLabs.map((t) => (
                            <span key={t.id} className="ed-chip">
                              {t.name}
                              {t.price != null && t.price !== "" && (
                                <span className="text-muted"> · {formatCurrency(t.price)}</span>
                              )}
                              <button
                                type="button"
                                className="ed-chip__remove"
                                onClick={() => removeLab(t.id)}
                                aria-label={`Remove ${t.name}`}
                                title="Remove"
                              >
                                ×
                              </button>
                            </span>
                          ))}
                        </div>
                      )}

                      <div
                        className="field-row"
                        style={{
                          display: "flex",
                          gap: "var(--space-3)",
                          alignItems: "center",
                          marginTop: "var(--space-3)",
                        }}
                      >
                        <div className="field" style={{ marginBottom: 0, flex: 1, minWidth: 0 }}>
                          <input
                            type="text"
                            className="input"
                            placeholder="Clinical notes / indication (optional)"
                            maxLength={255}
                            value={labNotes}
                            onChange={(e) => setLabNotes(e.target.value)}
                          />
                        </div>
                        <label
                          className="text-sm"
                          style={{ display: "flex", alignItems: "center", gap: 6, whiteSpace: "nowrap" }}
                        >
                          <input
                            type="checkbox"
                            checked={labUrgent}
                            onChange={(e) => setLabUrgent(e.target.checked)}
                          />
                          Urgent (STAT)
                        </label>
                        <button
                          type="submit"
                          className="btn btn-primary"
                          disabled={orderingLabs || selectedLabs.length === 0}
                        >
                          {orderingLabs ? (
                            <span className="spinner-border spinner-border-sm" />
                          ) : (
                            <i className="bi bi-plus-circle me-1"></i>
                          )}{" "}
                          Order{selectedLabs.length > 0 ? ` (${selectedLabs.length})` : ""}
                        </button>
                      </div>
                    </form>
                  )}

                  {labOrdersList.length === 0 ? (
                    <div className="text-sm text-muted text-center" style={{ padding: "var(--space-4)" }}>
                      No lab tests ordered
                    </div>
                  ) : (
                    <div className="rx-list ed-scroll">
                      {labOrdersList.map((o) => (
                        <div key={o.id} className="rx-item">
                          <div style={{ minWidth: 0 }}>
                            <div className="rx-item__name">
                              {o.test_name}{" "}
                              {o.is_urgent && <span className="badge badge-danger">STAT</span>}
                            </div>
                            <div className="rx-item__detail">
                              {o.clinical_notes || "—"} • {formatCurrency(o.amount ?? o.test_price)}
                              {o.invoice_status && o.invoice_status !== "PAID" && (
                                <span className="text-muted"> • {o.invoice_status}</span>
                              )}
                            </div>
                            {o.result && (
                              <div className="text-sm" style={{ marginTop: 4 }}>
                                <strong>Result:</strong> {o.result.result_text || "See attached file"}
                                {o.result.result_file && (
                                  <>
                                    {" "}
                                    <a href={o.result.result_file} target="_blank" rel="noopener noreferrer">
                                      <i className="bi bi-paperclip"></i> File
                                    </a>
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                          <div className="flex gap-2 align-items-center">
                            <span className={`badge ${LAB_BADGE[o.status] || "badge-neutral"}`}>
                              <span className="badge-dot"></span>
                              {o.status}
                            </span>
                            {o.invoice && o.status !== "CANCELLED" && o.invoice_status !== "CANCELLED" && (
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                title="Edit billed amount"
                                onClick={() => openAmountEdit("lab", o)}
                              >
                                <i className="bi bi-cash-coin"></i>
                              </button>
                            )}
                            {isActive && o.status === "ORDERED" && (
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => handleCancelLab(o.id)}
                              >
                                Cancel
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}

              {/* ----------------------- MEDICATIONS ---------------------- */}
              {currentTab === "medications" && (
                <>
                  {isActive && (
                    <div style={{ marginBottom: "var(--space-4)" }}>
                      <button type="button" className="btn btn-primary" onClick={openNewMedOrder}>
                        <i className="bi bi-plus-circle me-1"></i> Order Medication
                      </button>
                    </div>
                  )}
                  {medOrdersList.length === 0 ? (
                    <div className="text-sm text-muted text-center" style={{ padding: "var(--space-4)" }}>
                      No medication orders
                    </div>
                  ) : (
                    <div className="rx-list ed-scroll">
                      {medOrdersList.map((m) => (
                        <div key={m.id} className="rx-item">
                          <div>
                            <div className="rx-item__name">{m.medicine_name}</div>
                            <div className="rx-item__detail">
                              {m.dosage} • {m.route} • Qty: {m.quantity}
                              {m.line_amount != null ? (
                                <> • custom price</>
                              ) : (
                                m.unit_price != null && <> • {formatCurrency(m.unit_price)} each</>
                              )}
                            </div>
                          </div>
                          <div className="flex gap-2 align-items-center">
                            <strong>{formatCurrency(m.total_amount || 0)}</strong>
                            {m.line_amount != null && <span className="badge badge-warning">Custom</span>}
                            <span className={`badge ${m.is_active ? "badge-success" : "badge-neutral"}`}>
                              <span className="badge-dot"></span>
                              {m.is_active ? "Active" : "Complete"}
                            </span>
                            {isActive && (
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                title={m.is_locked ? "Already given - cannot edit" : "Edit amount"}
                                disabled={m.is_locked}
                                onClick={() => openAmountEdit("med", m)}
                              >
                                <i className="bi bi-cash-coin"></i>
                              </button>
                            )}
                            {isActive && (
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                title={m.is_locked ? "Already given - cannot edit" : "Edit order"}
                                disabled={m.is_locked}
                                onClick={() => openEditMedOrder(m)}
                              >
                                <i className="bi bi-pencil"></i>
                              </button>
                            )}
                            {isActive && m.is_active && (
                              <button
                                className="btn btn-success btn-sm"
                                onClick={() => handleAdministerMed(m.id)}
                              >
                                <i className="bi bi-check me-1"></i> Give
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {medOrdersList.length > 0 && (
                    <div className="ed-row" style={{ marginTop: "var(--space-3)" }}>
                      <span className="ed-row__label">Total ordered (estimate, billed when given)</span>
                      <span className="ed-row__value">{formatCurrency(medOrdersTotal)}</span>
                    </div>
                  )}
                </>
              )}

              {/* -------------------------- BILLING ------------------------ */}
              {currentTab === "billing" && (
                <>
                  {!billing ? (
                    <div className="loading-screen" style={{ padding: "var(--space-4)" }}>
                      <div className="spinner"></div>
                      <span className="loading-screen__label">Loading billing...</span>
                    </div>
                  ) : (
                    <>
                      <div className="stat-grid" style={{ marginBottom: "var(--space-4)" }}>
                        <div className="stat-card">
                          <div className="stat-card__top">
                            <span className="stat-card__label">Grand Total</span>
                            <div className="stat-card__icon tone-info">
                              <i className="bi bi-receipt"></i>
                            </div>
                          </div>
                          <div className="stat-card__value">{formatCurrency(billing.grand_total)}</div>
                        </div>
                        <div className="stat-card">
                          <div className="stat-card__top">
                            <span className="stat-card__label">Amount Paid</span>
                            <div className="stat-card__icon tone-success">
                              <i className="bi bi-check-circle"></i>
                            </div>
                          </div>
                          <div className="stat-card__value">{formatCurrency(billing.amount_paid)}</div>
                        </div>
                        <div className="stat-card">
                          <div className="stat-card__top">
                            <span className="stat-card__label">Balance</span>
                            <div className="stat-card__icon tone-warning">
                              <i className="bi bi-currency-dollar"></i>
                            </div>
                          </div>
                          <div className="stat-card__value">{formatCurrency(billing.balance)}</div>
                        </div>
                      </div>

                      <div className="table-scroll ed-scroll" style={{ marginBottom: "var(--space-4)" }}>
                        <table className="data-table">
                          <thead>
                            <tr>
                              <th>Invoice #</th>
                              <th>Description</th>
                              <th className="cell-numeric">Amount</th>
                              <th className="cell-numeric">Balance</th>
                              <th>Status</th>
                              <th className="cell-actions"></th>
                            </tr>
                          </thead>
                          <tbody>
                            {(billing.invoices || []).map((inv) => (
                              <tr key={inv.id}>
                                <td className="cell-mono">{inv.invoice_number}</td>
                                <td>{inv.description}</td>
                                <td className="cell-numeric">{formatCurrency(inv.amount)}</td>
                                <td className="cell-numeric">{formatCurrency(inv.balance)}</td>
                                <td>
                                  <span
                                    className={`badge ${
                                      inv.status === "PAID"
                                        ? "badge-success"
                                        : inv.status === "PARTIAL"
                                        ? "badge-warning"
                                        : "badge-danger"
                                    }`}
                                  >
                                    <span className="badge-dot"></span>
                                    {inv.status}
                                  </span>
                                </td>
                                <td className="cell-actions">
                                  <div className="flex gap-1 justify-end">
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-sm"
                                      title="Edit amount"
                                      onClick={() => openAmountEdit("invoice", inv)}
                                    >
                                      <i className="bi bi-pencil"></i>
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-sm text-danger"
                                      title="Delete charge"
                                      onClick={() =>
                                        setDeleteModal({
                                          open: true,
                                          bill: inv,
                                          target: deleteTargetFor(inv),
                                          reason: "",
                                        })
                                      }
                                    >
                                      <i className="bi bi-trash"></i>
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      <div className="form-actions">
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={() => setChargeModal({ ...EMPTY_CHARGE, open: true })}
                        >
                          <i className="bi bi-plus-lg me-1"></i> Add Charge
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={() => navigate("/billing/bulk-payment")}
                          disabled={Number(billing.balance) <= 0}
                        >
                          <i className="bi bi-cash-stack me-1"></i> Bulk Payment / Installments
                        </button>
                      </div>
                    </>
                  )}
                </>
              )}

              {/* ------------------------ DISPOSITION ---------------------- */}
              {currentTab === "disposition" && isActive && (
                <>
                  <div className="field" style={{ marginBottom: "var(--space-4)" }}>
                    <label className="field-label">Disposition Notes</label>
                    <textarea
                      className="textarea"
                      placeholder="Enter disposition notes..."
                      value={dispositionNotes}
                      onChange={(e) => setDispositionNotes(e.target.value)}
                    />
                  </div>

                  {hasOutstandingBalance && (
                    <div
                      className="alert"
                      style={{
                        marginBottom: "var(--space-3)",
                        padding: "var(--space-3)",
                        borderRadius: "6px",
                        color: "#92400e",
                        backgroundColor: "#fffbeb",
                        border: "1px solid #fde68a",
                      }}
                    >
                      <i className="bi bi-info-circle-fill me-2"></i>
                      <strong>Unpaid balance:</strong> {formatCurrency(billing?.balance)} remains on this patient's
                      account. The patient can still be discharged — the balance stays outstanding and can be settled
                      later in full, in installments, or with a discount/waiver via Bulk Payment.
                    </div>
                  )}

                  <div className="flex gap-3 flex-wrap" style={{ marginBottom: "var(--space-4)" }}>
                    <button className="btn btn-success" onClick={handleDischargeHome}>
                      <i className="bi bi-house me-1"></i> Discharge Home
                    </button>
                    <button className="btn btn-warning" onClick={handleLama}>
                      <i className="bi bi-exclamation-triangle me-1"></i> Left Against Medical Advice
                    </button>
                    <button className="btn btn-danger" onClick={handleDeceased}>
                      <i className="bi bi-heart me-1"></i> Deceased
                    </button>
                  </div>

                  <h6 className="text-sm font-semibold" style={{ marginBottom: "var(--space-2)" }}>
                    Transfer to Admission
                  </h6>
                  <form onSubmit={submitTransfer}>
                    <div className="field-row">
                      <div className="field" style={{ marginBottom: 0 }}>
                        <select
                          className="select"
                          value={transferWard}
                          onChange={handleTransferWardChange}
                          required
                        >
                          <option value="">Select ward</option>
                          {wards.map((w) => (
                            <option key={w.id} value={w.id}>
                              {w.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="field" style={{ marginBottom: 0 }}>
                        <select
                          className="select"
                          value={transferForm.bed}
                          onChange={handleTransferFormChange("bed")}
                          required
                        >
                          <option value="">Select bed</option>
                          {transferBeds.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.bed_number}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="field" style={{ marginBottom: 0 }}>
                        <select
                          className="select"
                          value={transferForm.admitting_doctor}
                          onChange={handleTransferFormChange("admitting_doctor")}
                          required
                        >
                          <option value="">Select admitting doctor</option>
                          {doctors.map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.full_name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                    <div className="field" style={{ marginBottom: "var(--space-3)", marginTop: "12px" }}>
                      <textarea
                        className="textarea"
                        placeholder={
                          diagnosesList.find((d) => d.is_primary)
                            ? "Admission diagnosis (defaults to the primary diagnosis if left blank)"
                            : "Admission diagnosis"
                        }
                        value={transferForm.admission_diagnosis}
                        onChange={handleTransferFormChange("admission_diagnosis")}
                      />
                    </div>
                    <button type="submit" className="btn btn-primary" style={{ marginTop: "var(--space-3)" }}>
                      <i className="bi bi-arrow-right me-1"></i> Transfer to Admission
                    </button>
                  </form>
                </>
              )}
            </div>
          </div>
        </section>
      </div>

      <PrescriptionModal
        mode="emergency"
        show={medModal.open}
        emergencyVisitId={id}
        prescription={medModal.order}
        onClose={closeMedModal}
        onSaved={() => {
          load(true);
          loadBilling();
        }}
      />

      {/* Edit amount modal (medication line / lab order / procedure / any invoice) */}
      <Modal
        show={amountEdit.open}
        onClose={() => {
          if (!saving) closeAmountEdit();
        }}
        title={`Edit amount — ${amountEdit.label || ""}`}
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={closeAmountEdit} disabled={saving}>
              Cancel
            </button>
            {amountEdit.kind === "med" && amountEdit.item?.line_amount != null && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => saveAmountEdit(true)}
                disabled={saving}
              >
                Use list price
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => saveAmountEdit(false)}
              disabled={
                saving ||
                !amountEdit.amount ||
                (REASON_REQUIRED.includes(amountEdit.kind) && !amountEdit.reason.trim())
              }
            >
              {saving ? <span className="spinner-border spinner-border-sm" /> : "Save amount"}
            </button>
          </>
        }
      >
        {amountEdit.kind === "invoice" && (
          <div className="field">
            <label className="field-label" htmlFor="ed_edit_desc">
              Description
            </label>
            <input
              id="ed_edit_desc"
              type="text"
              className="input"
              value={amountEdit.description}
              onChange={(e) => setAmountEdit((p) => ({ ...p, description: e.target.value }))}
            />
          </div>
        )}

        <div className={`field${amountEdit.kind === "med" ? " mb-0" : ""}`}>
          <label className="field-label" htmlFor="ed_edit_amount">
            {amountEdit.kind === "med" ? "Total for this medication line (KES)" : "Amount (KES)"}
          </label>
          <input
            id="ed_edit_amount"
            type="number"
            min="0.01"
            step="0.01"
            className="input"
            value={amountEdit.amount}
            onChange={(e) => setAmountEdit((p) => ({ ...p, amount: e.target.value }))}
          />
          {amountEdit.kind === "med" && (
            <span className="field-hint">
              Total for the whole line (e.g. 6 tablets sold for 100), not per tablet. It is billed when the dose is
              given.
            </span>
          )}
        </div>

        {amountEdit.kind !== "med" && (
          <div className="field mb-0">
            <label className="field-label" htmlFor="ed_edit_reason">
              Reason {REASON_REQUIRED.includes(amountEdit.kind) ? <span className="required">*</span> : "(optional)"}
            </label>
            <input
              id="ed_edit_reason"
              type="text"
              className="input"
              placeholder="e.g. Negotiated price"
              value={amountEdit.reason}
              onChange={(e) => setAmountEdit((p) => ({ ...p, reason: e.target.value }))}
            />
          </div>
        )}
      </Modal>

      {/* Add charge modal — any invoice, on this visit */}
      <Modal
        show={chargeModal.open}
        onClose={() => {
          if (!saving) closeChargeModal();
        }}
        title="Add charge"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={closeChargeModal} disabled={saving}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={saveCharge}
              disabled={
                saving || !chargeModal.description.trim() || !chargeModal.amount || !chargeModal.reason.trim()
              }
            >
              {saving ? <span className="spinner-border spinner-border-sm" /> : "Add charge"}
            </button>
          </>
        }
      >
        <div className="field">
          <label className="field-label" htmlFor="ed_charge_desc">
            Description <span className="required">*</span>
          </label>
          <input
            id="ed_charge_desc"
            type="text"
            className="input"
            placeholder="e.g., Dressing materials, Oxygen, Ambulance fee"
            value={chargeModal.description}
            onChange={(e) => setChargeModal((p) => ({ ...p, description: e.target.value }))}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="ed_charge_type">
            Charge type
          </label>
          <select
            id="ed_charge_type"
            className="select"
            value={chargeModal.source_type}
            onChange={(e) => setChargeModal((p) => ({ ...p, source_type: e.target.value }))}
          >
            {CHARGE_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="ed_charge_amount">
            Amount (KES) <span className="required">*</span>
          </label>
          <input
            id="ed_charge_amount"
            type="number"
            min="0.01"
            step="0.01"
            className="input"
            value={chargeModal.amount}
            onChange={(e) => setChargeModal((p) => ({ ...p, amount: e.target.value }))}
          />
        </div>
        <div className="field mb-0">
          <label className="field-label" htmlFor="ed_charge_reason">
            Reason <span className="required">*</span>
          </label>
          <input
            id="ed_charge_reason"
            type="text"
            className="input"
            placeholder="Why is this charge being added?"
            value={chargeModal.reason}
            onChange={(e) => setChargeModal((p) => ({ ...p, reason: e.target.value }))}
          />
          <span className="field-hint">
            The charge is added to this visit's bill and recorded in the audit trail.
          </span>
        </div>
      </Modal>

      {/* Delete charge modal */}
      <Modal
        show={deleteModal.open}
        onClose={() => {
          if (!saving) closeDeleteModal();
        }}
        title="Delete charge"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={closeDeleteModal} disabled={saving}>
              Keep it
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={confirmDelete}
              disabled={saving || !deleteModal.reason.trim()}
            >
              {saving ? <span className="spinner-border spinner-border-sm" /> : "Delete charge"}
            </button>
          </>
        }
      >
        {deleteModal.bill && (
          <>
            <p style={{ marginTop: 0 }}>
              Delete <strong>{deleteModal.bill.invoice_number}</strong> — {deleteModal.bill.description} (
              {formatCurrency(deleteModal.bill.amount)})?
            </p>
            {deleteModal.target &&
              deleteModal.target.kind !== "invoice" &&
              deleteModal.target.item.status === "ORDERED" && (
                <p className="text-sm text-muted">
                  This also cancels the {deleteModal.target.kind === "lab" ? "lab order" : "procedure"} it belongs
                  to, so nothing is left running without a charge.
                </p>
              )}
            <div className="field mb-0">
              <label className="field-label" htmlFor="ed_delete_reason">
                Reason <span className="required">*</span>
              </label>
              <input
                id="ed_delete_reason"
                type="text"
                className="input"
                placeholder="Why is this charge being deleted?"
                value={deleteModal.reason}
                onChange={(e) => setDeleteModal((p) => ({ ...p, reason: e.target.value }))}
              />
            </div>
            <p className="text-xs text-muted" style={{ marginBottom: 0, marginTop: "var(--space-2)" }}>
              If the patient has already paid something towards this charge, it can't be deleted until the payment
              is refunded.
            </p>
          </>
        )}
      </Modal>
    </>
  );
}