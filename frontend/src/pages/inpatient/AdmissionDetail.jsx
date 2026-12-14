import { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import {
  getAdmission,
  getAdmissionBilling,
  dischargePatient,
  getAvailableBeds,
  getWards,
  transferBed,
  createWardRound,
  createNursingNote,
  saveInpatientVitals,
  discontinueMedicationOrder,
  updateMedicationOrder,
  recordMedicationAdministration,
  getRadiologyTestCatalog,
  orderLabForAdmission,
  orderRadiologyForAdmission,
  orderProcedureForAdmission,
  completeProcedure,
  cancelInpatientProcedure,
  addAdmissionDiagnosis,
  removeAdmissionDiagnosis,
  addInvoiceCharge,
  adjustInvoiceAmount,
  cancelInvoice,
  adjustLabOrderAmount,
  adjustRadiologyOrderAmount,
  deleteLabOrder,
  deleteRadiologyOrder,
} from "../../services/api";
import { formatCurrency, formatDateTime } from "../../utils/formatters";
import medicoreLogo from "../../assets/logo.png";
// To use a different image on the right, import it here, e.g.:
// import clinicLogo from "../../assets/clinic-logo.png";
import { toast } from "../../context/ToastContext.jsx";
import Modal from "../../components/Modal";
import PrescriptionModal from "../../components/PrescriptionModal";
import LabTestSearch from "../../components/LabTestSearch";
import InpatientProcedureSearch from "../../components/InpatientProcedureSearch";
import DiagnosisSearch from "../../components/DiagnosisSearch";

// ---------------------------------------------------------------------------
// Billing edit / add / delete modal state
// ---------------------------------------------------------------------------
// Shared "Edit amount" modal (medication / lab / radiology / procedure / any invoice)
const EMPTY_AMOUNT_EDIT = {
  open: false,
  kind: null, // "med" | "lab" | "radiology" | "procedure" | "invoice"
  item: null,
  label: "",
  amount: "",
  description: "",
  reason: "",
};
// Kinds that MUST give a reason (they go through the generic invoice endpoint)
const REASON_REQUIRED = ["invoice", "procedure"];

const EMPTY_CHARGE = { open: false, description: "", amount: "", source_type: "INPATIENT", reason: "" };
const EMPTY_DELETE = { open: false, bill: null, target: null, reason: "" };
const CHARGE_TYPES = [
  { value: "INPATIENT", label: "Inpatient" },
  { value: "PROCEDURE", label: "Procedure" },
  { value: "LAB", label: "Laboratory" },
  { value: "RADIOLOGY", label: "Radiology" },
  { value: "PHARMACY", label: "Pharmacy" },
  { value: "CONSULTATION", label: "Consultation" },
  { value: "EMERGENCY", label: "Emergency" },
  { value: "MCH", label: "Maternal & Child Health" },
];

// ---------------------------------------------------------------------------
// REPORT PDF — EDIT THESE: clinic details shown on the report header/footer
// ---------------------------------------------------------------------------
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

export default function AdmissionDetail() {
  const { id } = useParams();
  const navigate = useNavigate();

  const [admission, setAdmission] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // Top-level tab state (UI only).
  const [activeTab, setActiveTab] = useState("patient"); // patient | clinical | medications | procedures | billing | actions
  const [clinicalSub, setClinicalSub] = useState("diagnosis"); // diagnosis | rounds | nursing | vitals | lab | radiology
  const [actionsSub, setActionsSub] = useState("discharge"); // discharge | transfer
  const [patientSub, setPatientSub] = useState("info"); // info | transfers

  const [billing, setBilling] = useState(null);
  const [billingLoading, setBillingLoading] = useState(true);

  const [roundNotes, setRoundNotes] = useState("");
  const [roundPlan, setRoundPlan] = useState("");

  const [nnShift, setNnShift] = useState("MORNING");
  const [nnNote, setNnNote] = useState("");

  const [vitals, setVitals] = useState({
    weight_kg: "",
    height_cm: "",
    temperature_c: "",
    pulse_bpm: "",
    respiratory_rate: "",
    bp_systolic: "",
    bp_diastolic: "",
    oxygen_saturation: "",
    shift: "MORNING",
  });

  // Create / edit is handled by the shared <PrescriptionModal mode="inpatient">.
  const [medModal, setMedModal] = useState({ open: false, order: null });
  const openNewMedOrder = () => setMedModal({ open: true, order: null });
  const openEditMedOrder = (order) => setMedModal({ open: true, order });
  const closeMedModal = () => setMedModal({ open: false, order: null });

  const [wards, setWards] = useState([]);
  const [transferWard, setTransferWard] = useState("");
  const [transferBeds, setTransferBeds] = useState([]);
  const [transferBedId, setTransferBedId] = useState("");
  const [transferReason, setTransferReason] = useState("");

  const [dischargeType, setDischargeType] = useState("NORMAL");
  const [dischargeSummary, setDischargeSummary] = useState("");
  const [discharging, setDischarging] = useState(false);

  // Lab tests: the LabTestSearch component loads its own catalog.
  // labKey resets the search box after a successful order.
  const [selectedLabTest, setSelectedLabTest] = useState("");
  const [labKey, setLabKey] = useState(0);
  const [radiologyTests, setRadiologyTests] = useState([]);
  const [selectedRadiologyTest, setSelectedRadiologyTest] = useState("");
  // Procedures: the InpatientProcedureSearch component loads its own catalog.
  // procKey resets the search box after a successful order.
  const [selectedProcedure, setSelectedProcedure] = useState("");
  const [procedureNotes, setProcedureNotes] = useState("");
  const [procKey, setProcKey] = useState(0);
  const [orderSubmitting, setOrderSubmitting] = useState(false);

  // Diagnoses: the DiagnosisSearch component loads its own ICD-10 list.
  // diagKey resets the search box after a successful add.
  const [selectedDiagnosis, setSelectedDiagnosis] = useState(null);
  const [diagKey, setDiagKey] = useState(0);
  const [diagPrimary, setDiagPrimary] = useState(false);
  const [diagNotes, setDiagNotes] = useState("");

  const [generatingPdf, setGeneratingPdf] = useState(false);

  // --- Billing modals ------------------------------------------------------
  const [saving, setSaving] = useState(false);
  const [amountEdit, setAmountEdit] = useState(EMPTY_AMOUNT_EDIT);
  const [chargeModal, setChargeModal] = useState(EMPTY_CHARGE);
  const [deleteModal, setDeleteModal] = useState(EMPTY_DELETE);

  useEffect(() => {
    loadAdmission();
    loadBilling();
    loadWards();
    loadRadiologyTests();
  }, [id]);

  const loadAdmission = async () => {
    setLoading(true);
    setError("");
    try {
      const data = await getAdmission(id);
      setAdmission(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const loadBilling = async () => {
    setBillingLoading(true);
    try {
      const data = await getAdmissionBilling(id);
      setBilling(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setBillingLoading(false);
    }
  };

  const loadWards = async () => {
    try {
      const data = await getWards({ all: true });
      setWards(data.results ?? data);
    } catch (err) {
      setError(err.message);
    }
  };

  const loadRadiologyTests = async () => {
    try {
      const data = await getRadiologyTestCatalog();
      setRadiologyTests(data.results ?? data);
    } catch (err) {
      setError(err.message);
    }
  };

  const loadTransferBeds = async (wardId) => {
    try {
      const data = await getAvailableBeds(wardId);
      setTransferBeds(data);
    } catch (err) {
      setError(err.message);
    }
  };

  const handleAddWardRound = async (e) => {
    e.preventDefault();
    try {
      await createWardRound({ admission: id, notes: roundNotes, plan: roundPlan });
      setRoundNotes("");
      setRoundPlan("");
      loadAdmission();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleAddNursingNote = async (e) => {
    e.preventDefault();
    try {
      await createNursingNote({ admission: id, shift: nnShift, note: nnNote });
      setNnNote("");
      loadAdmission();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleVitalsChange = (field) => (e) => {
    setVitals((prev) => ({ ...prev, [field]: e.target.value }));
  };

  const handleSaveVitals = async (e) => {
    e.preventDefault();
    try {
      await saveInpatientVitals({ admission: id, ...vitals });
      loadAdmission();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleDiscontinueMed = async (orderId) => {
    try {
      await discontinueMedicationOrder(orderId);
      loadAdmission();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleAdministerMed = async (orderId) => {
    try {
      await recordMedicationAdministration({
        medication_order: orderId,
        status: "GIVEN",
      });
      loadAdmission();
      loadBilling();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleTransferWardChange = (e) => {
    setTransferWard(e.target.value);
    setTransferBedId("");
    if (e.target.value) loadTransferBeds(e.target.value);
  };

  const handleTransferBed = async (e) => {
    e.preventDefault();
    try {
      await transferBed(id, { to_bed: transferBedId, reason: transferReason });
      setTransferWard("");
      setTransferBedId("");
      setTransferReason("");
      loadAdmission();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleDischarge = async (e) => {
    e.preventDefault();
    setError("");
    setDischarging(true);
    try {
      await dischargePatient(id, {
        discharge_type: dischargeType,
        discharge_summary: dischargeSummary,
      });
      loadAdmission();
      loadBilling();
    } catch (err) {
      setError(err.message);
    } finally {
      setDischarging(false);
    }
  };

  const handleOrderLab = async (e) => {
    e.preventDefault();
    if (!selectedLabTest) {
      setError("Please pick a lab test from the list.");
      return;
    }
    setOrderSubmitting(true);
    try {
      await orderLabForAdmission(id, { test: selectedLabTest });
      setSelectedLabTest("");
      setLabKey((k) => k + 1); // clears the search box
      loadAdmission();
      loadBilling();
    } catch (err) {
      setError(err.message);
    } finally {
      setOrderSubmitting(false);
    }
  };

  const handleOrderRadiology = async (e) => {
    e.preventDefault();
    if (!selectedRadiologyTest) return;
    setOrderSubmitting(true);
    try {
      await orderRadiologyForAdmission(id, { test: selectedRadiologyTest });
      setSelectedRadiologyTest("");
      loadAdmission();
      loadBilling();
    } catch (err) {
      setError(err.message);
    } finally {
      setOrderSubmitting(false);
    }
  };

  const handleOrderProcedure = async (e) => {
    e.preventDefault();
    if (!selectedProcedure) {
      setError("Please pick a procedure from the list.");
      return;
    }
    setOrderSubmitting(true);
    try {
      await orderProcedureForAdmission(id, {
        procedure: selectedProcedure,
        notes: procedureNotes,
      });
      setSelectedProcedure("");
      setProcedureNotes("");
      setProcKey((k) => k + 1); // clears the search box
      loadAdmission();
      loadBilling();
    } catch (err) {
      setError(err.message);
    } finally {
      setOrderSubmitting(false);
    }
  };

  const handleCompleteProcedure = async (procId) => {
    try {
      await completeProcedure(procId);
      loadAdmission();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleAddDiagnosis = async (e) => {
    e.preventDefault();
    if (!selectedDiagnosis) {
      setError("Please pick a diagnosis from the list.");
      return;
    }
    setOrderSubmitting(true);
    try {
      await addAdmissionDiagnosis(id, {
        code: selectedDiagnosis.code,
        is_primary: diagPrimary,
        notes: diagNotes,
      });
      setSelectedDiagnosis(null);
      setDiagKey((k) => k + 1); // clears the search box
      setDiagPrimary(false);
      setDiagNotes("");
      loadAdmission();
    } catch (err) {
      setError(err.message);
    } finally {
      setOrderSubmitting(false);
    }
  };

  const handleRemoveDiagnosis = async (diagId) => {
    if (!window.confirm("Remove this diagnosis?")) return;
    try {
      await removeAdmissionDiagnosis(id, diagId);
      loadAdmission();
    } catch (err) {
      setError(err.message);
    }
  };

  const goToBillingPayment = () => {
    const unpaidInvoice = billing?.invoices?.find(
      (inv) => Number(inv.balance) > 0
    );
    if (unpaidInvoice) {
      navigate(`/billing/payments?invoice=${unpaidInvoice.id}`);
    } else {
      navigate("/billing/payments");
    }
  };

  // -------------------------------------------------------------------------
  // EDIT AMOUNT — one modal for a medication line, lab, radiology, procedure
  // or any invoice. Whatever is typed is saved and the bill follows it.
  // -------------------------------------------------------------------------
  const openAmountEdit = (kind, item) => {
    const labels = {
      med: item.medicine_name,
      lab: item.test_name,
      radiology: item.test_name,
      procedure: item.procedure_name,
      invoice: item.invoice_number,
    };
    const current =
      kind === "med"
        ? item.total_amount
        : kind === "lab" || kind === "radiology"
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
      toast.error("Enter an amount greater than 0");
      return;
    }
    if (REASON_REQUIRED.includes(kind) && !reason.trim()) {
      toast.error("Enter a reason for the change");
      return;
    }
    setSaving(true);
    try {
      if (kind === "med") {
        await updateMedicationOrder(item.id, { line_amount: useListPrice ? null : amt });
      } else if (kind === "lab") {
        await adjustLabOrderAmount(item.id, { amount: amt, reason: reason.trim() });
      } else if (kind === "radiology") {
        await adjustRadiologyOrderAmount(item.id, { amount: amt, reason: reason.trim() });
      } else if (kind === "procedure") {
        // A procedure's charge is its invoice, so adjust that invoice directly.
        const inv = (billing?.invoices || []).find((b) => String(b.id) === String(item.invoice));
        await adjustInvoiceAmount(item.invoice, {
          amount: amt,
          description: inv?.description,
          reason: reason.trim(),
        });
      } else {
        await adjustInvoiceAmount(item.id, {
          amount: amt,
          description: description.trim() || item.description,
          reason: reason.trim(),
        });
      }
      toast.success("Amount updated");
      closeAmountEdit();
      loadAdmission();
      loadBilling();
    } catch (err) {
      toast.error(err.message || "Failed to update amount");
    } finally {
      setSaving(false);
    }
  };

  // -------------------------------------------------------------------------
  // ADD CHARGE — raise any invoice on this admission's visit
  // -------------------------------------------------------------------------
  const closeChargeModal = () => setChargeModal(EMPTY_CHARGE);

  const saveCharge = async () => {
    const amt = parseFloat(chargeModal.amount);
    if (!chargeModal.description.trim()) {
      toast.error("Enter a description");
      return;
    }
    if (!amt || amt <= 0) {
      toast.error("Enter an amount greater than 0");
      return;
    }
    if (!chargeModal.reason.trim()) {
      toast.error("Enter a reason for adding this charge");
      return;
    }
    setSaving(true);
    try {
      // The billing lookup links a visit to the admission if it has none yet,
      // so re-read the admission when the cached copy has no visit.
      let visit = admission.visit;
      if (!visit) {
        const fresh = await getAdmission(id);
        visit = fresh.visit;
      }
      if (!visit) {
        toast.error("This admission has no visit yet. Open the Billing tab once, then try again.");
        return;
      }
      await addInvoiceCharge({
        patient: admission.patient,
        visit,
        description: `${chargeModal.description.trim()} (${admission.admission_number})`,
        amount: amt,
        source_type: chargeModal.source_type,
        reason: chargeModal.reason.trim(),
      });
      toast.success("Charge added to the bill");
      closeChargeModal();
      loadAdmission();
      loadBilling();
    } catch (err) {
      toast.error(err.message || "Failed to add charge");
    } finally {
      setSaving(false);
    }
  };

  // -------------------------------------------------------------------------
  // DELETE CHARGE — a lab / radiology / not-yet-done procedure charge is
  // removed together with its order (nothing left orphaned); any other invoice
  // is cancelled with a reason. Refused by the server if money was paid.
  // -------------------------------------------------------------------------
  const closeDeleteModal = () => setDeleteModal(EMPTY_DELETE);

  const confirmDelete = async () => {
    const { bill, target, reason } = deleteModal;
    const isPlainInvoice = !target || target.kind === "invoice";
    if (isPlainInvoice && !reason.trim()) {
      toast.error("Enter a reason for deleting this charge");
      return;
    }
    setSaving(true);
    try {
      if (target?.kind === "lab") {
        await deleteLabOrder(target.item.id);
      } else if (target?.kind === "radiology") {
        await deleteRadiologyOrder(target.item.id);
      } else if (target?.kind === "procedure") {
        await cancelInpatientProcedure(target.item.id);
      } else {
        await cancelInvoice(bill.id, { reason: reason.trim() });
      }
      toast.success("Charge deleted");
      closeDeleteModal();
    } catch (err) {
      toast.error(err.message || "Failed to delete charge");
    } finally {
      setSaving(false);
      loadAdmission();
      loadBilling();
    }
  };

  // -------------------------------------------------------------------------
  // PDF generation
  // -------------------------------------------------------------------------
  const generateAdmissionReportPdf = async (admissionData, billingData) => {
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
    doc.text("INPATIENT ADMISSION REPORT", pageWidth / 2, 31.5, {
      align: "center",
    });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(6);
    doc.setTextColor(110, 110, 110);
    doc.text(
      `Generated ${formatDateTime(new Date())}`,
      pageWidth - marginX,
      31.5,
      { align: "right" }
    );

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...RC_BLACK);
    doc.text(
      `Admission No: ${admissionData.admission_number || "N/A"}`,
      marginX,
      36.5
    );
    doc.text(
      `Admitted: ${
        admissionData.admission_date
          ? formatDateTime(admissionData.admission_date)
          : "N/A"
      }`,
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

    let y = sectionTitle("1. Patient & Admission Particulars", 42);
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
        ["Admission #", admissionData.admission_number || "N/A", "Status", admissionData.status || "N/A"],
        ["Patient Name", admissionData.patient_name || "N/A", "Hospital #", admissionData.hospital_number || "N/A"],
        ["Ward", admissionData.ward_name || "N/A", "Bed", admissionData.bed_number || "N/A"],
        ["Admission Type", admissionData.admission_type || "N/A", "Length of Stay", `${admissionData.length_of_stay_days ?? 0} day(s)`],
        ["Admission Date", admissionData.admission_date ? formatDateTime(admissionData.admission_date) : "N/A", "Discharge Date", admissionData.discharge_date ? formatDateTime(admissionData.discharge_date) : "—"],
        ["Admitting Doctor", admissionData.admitting_doctor_name || "N/A", "Attending Doctor", admissionData.attending_doctor_name || "N/A"],
        ["Discharge Type", admissionData.discharge_type || "—", "Diagnosis", admissionData.admission_diagnosis || "—"],
      ],
    });
    y = doc.lastAutoTable.finalY + 3;

    if (admissionData.discharge_summary) {
      autoTable(doc, {
        startY: y,
        margin: pageMargin,
        theme: "grid",
        styles: gridStyles,
        columnStyles: { 0: labelCol, 1: { cellWidth: "auto" } },
        body: [["Discharge Summary", admissionData.discharge_summary]],
      });
      y = doc.lastAutoTable.finalY + 3;
    }
    y += 3;

    y = sectionTitle("2. Billing Summary", y);
    if (billingData?.has_visit) {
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
          "Grand Total", formatCurrency(billingData.grand_total || 0),
          "Amount Paid", formatCurrency(billingData.amount_paid || 0),
          "Balance", formatCurrency(billingData.balance || 0),
        ]],
      });
      y = doc.lastAutoTable.finalY + 3;

      const invoicesList = billingData.invoices || [];
      if (invoicesList.length > 0) {
        autoTable(doc, {
          startY: y,
          margin: pageMargin,
          head: [["Invoice #", "Type", "Description", "Amount", "Paid", "Balance", "Status"]],
          body: invoicesList.map((inv) => [
            inv.invoice_number || "-",
            inv.source_type || "-",
            inv.description || "-",
            formatCurrency(inv.amount),
            formatCurrency(inv.amount_paid),
            formatCurrency(inv.balance),
            inv.status || "-",
          ]),
          theme: "grid",
          styles: { ...gridStyles, fontSize: 6.8, cellPadding: 1, lineColor: [191, 191, 191] },
          headStyles: { fillColor: RC_NAVY, textColor: [255, 255, 255], fontStyle: "bold", lineColor: RC_NAVY },
          alternateRowStyles: { fillColor: RC_GREY },
          columnStyles: {
            3: { halign: "right" },
            4: { halign: "right" },
            5: { halign: "right", fontStyle: "bold" },
          },
        });
        y = doc.lastAutoTable.finalY + 6;
      } else {
        y += 4;
      }
    } else {
      doc.setFont("helvetica", "italic");
      doc.setFontSize(8);
      doc.setTextColor(110, 110, 110);
      doc.text("No billing data available.", marginX, y + 3);
      y += 10;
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
      "3. Diagnoses",
      ["Code", "Description", "Type", "Notes"],
      (admissionData.diagnoses || []).map((d) => [
        d.code,
        d.description,
        d.is_primary ? "Primary" : "Secondary",
        d.notes || "—",
      ]),
      "No diagnoses recorded.",
      { 0: { cellWidth: 20 } }
    );

    renderTableSection(
      "4. Ward Rounds",
      ["Date", "Doctor", "Notes", "Plan"],
      (admissionData.ward_rounds || []).map((r) => [
        formatDateTime(r.round_date),
        r.doctor_name || "—",
        r.notes || "—",
        r.plan || "—",
      ]),
      "No ward rounds recorded."
    );

    renderTableSection(
      "5. Nursing Notes",
      ["Shift", "Nurse", "Note"],
      (admissionData.nursing_notes || []).map((n) => [
        n.shift || "—",
        n.nurse_name || "—",
        n.note || "—",
      ]),
      "No nursing notes recorded."
    );

    renderTableSection(
      "6. Vitals",
      ["Date/Time", "Shift", "BP", "Temp", "Pulse", "RR", "SpO2", "BMI"],
      (admissionData.vitals || []).map((v) => [
        formatDateTime(v.recorded_at),
        v.shift || "—",
        `${v.bp_systolic ?? "—"}/${v.bp_diastolic ?? "—"}`,
        v.temperature_c ? `${v.temperature_c}°C` : "—",
        v.pulse_bpm ?? "—",
        v.respiratory_rate ?? "—",
        v.oxygen_saturation ? `${v.oxygen_saturation}%` : "—",
        v.bmi || "—",
      ]),
      "No vitals recorded."
    );

    renderTableSection(
      "7. Medication Orders",
      ["Medicine", "Dosage", "Route", "Frequency", "Qty", "Per dose", "Status"],
      (admissionData.medication_orders || []).map((m) => [
        m.medicine_name || "—",
        m.dosage || "—",
        m.route || "—",
        m.frequency || "—",
        m.quantity ?? "—",
        formatCurrency(m.total_amount || 0),
        m.is_active ? "Active" : "Discontinued",
      ]),
      "No medication orders.",
      { 5: { halign: "right" } }
    );

    renderTableSection(
      "8. Lab Requests",
      ["Test", "Price", "Status", "Ordered", "Result"],
      (admissionData.lab_orders || []).map((o) => [
        o.test_name || "—",
        formatCurrency(o.amount ?? o.test_price ?? 0),
        o.status || "—",
        formatDateTime(o.ordered_at),
        o.result?.result_text || (o.result ? "See file" : "Pending"),
      ]),
      "No lab requests for this admission.",
      { 1: { halign: "right" } }
    );

    renderTableSection(
      "9. Radiology Requests",
      ["Test", "Price", "Status", "Ordered"],
      (admissionData.radiology_orders || []).map((o) => [
        o.test_name || "—",
        formatCurrency(o.amount ?? o.test_price ?? 0),
        o.status || "—",
        formatDateTime(o.ordered_at),
      ]),
      "No radiology requests for this admission.",
      { 1: { halign: "right" } }
    );

    renderTableSection(
      "10. Procedures",
      ["Procedure", "Price", "Notes", "Status", "Ordered"],
      (admissionData.procedures || []).map((p) => [
        p.procedure_name || "—",
        formatCurrency(p.amount ?? p.procedure_price ?? 0),
        p.notes || "—",
        p.status || "—",
        formatDateTime(p.ordered_at),
      ]),
      "No procedures recorded for this admission.",
      { 1: { halign: "right" } }
    );

    renderTableSection(
      "11. Bed Transfer History",
      ["Date", "From", "To", "Reason"],
      (admissionData.bed_transfers || []).map((t) => [
        formatDateTime(t.transferred_at),
        t.from_bed_label || "N/A",
        t.to_bed_label || "—",
        t.reason || "—",
      ]),
      "No bed transfer history."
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
    doc.text("Official Clinic Stamp", marginX + stampW / 2, y + 5, {
      align: "center",
    });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6);
    doc.setTextColor(120, 120, 120);
    doc.text("(Stamp here)", marginX + stampW / 2, y + stampSize / 2 + 2, {
      align: "center",
    });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.5);
    doc.setTextColor(110, 110, 110);
    doc.text(
      "This report reflects the admission record as of the generation date above.",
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
    doc.text("Prepared By:", marginX, sigY);
    doc.line(marginX, sigY + 6, pageWidth / 2 - 3, sigY + 6);
    doc.text("Medical Records Officer:", pageWidth / 2 + 3, sigY);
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
      doc.text(
        `© ${year} ${CLINIC.footerName}. All rights reserved.`,
        marginX,
        footerLineY + 4
      );

      if (CLINIC.poweredBy) {
        doc.setFont("helvetica", "italic");
        doc.setFontSize(5.5);
        doc.setTextColor(90, 90, 90);
        doc.text(CLINIC.poweredBy, pageWidth - marginX, footerLineY + 4, {
          align: "right",
        });
      }

      doc.setFont("helvetica", "normal");
      doc.setFontSize(5.2);
      doc.setTextColor(90, 90, 90);
      doc.text(
        "This is an official medical record. Duplication is prohibited.",
        marginX,
        footerLineY + 7.5
      );

      if (totalPages > 1) {
        doc.text(
          `Page ${p} of ${totalPages}`,
          pageWidth - marginX,
          footerLineY + 7.5,
          { align: "right" }
        );
      }
    }

    doc.save(`Admission_Report_${admissionData.admission_number}.pdf`);
  };

  const handleDownloadAdmissionPdf = async () => {
    if (!admission) return;
    setGeneratingPdf(true);
    try {
      await generateAdmissionReportPdf(admission, billing);
    } catch (err) {
      setError(err.message);
    } finally {
      setGeneratingPdf(false);
    }
  };

  if (loading) {
    return (
      <div className="loading-screen">
        <div className="spinner spinner-lg"></div>
        <span className="loading-screen__label">Loading admission details...</span>
      </div>
    );
  }

  if (error && !admission) {
    return (
      <div className="card" style={{ padding: "var(--space-6)", textAlign: "center" }}>
        <div className="text-danger font-semibold">Error loading admission</div>
        <p className="text-sm text-muted" style={{ marginTop: "var(--space-2)" }}>
          {error}
        </p>
        <button
          className="btn btn-primary mt-4"
          onClick={() => navigate("/inpatient/admissions")}
        >
          <i className="bi bi-arrow-left me-1"></i> Back to Admissions
        </button>
      </div>
    );
  }

  if (!admission) return null;

  // isActive = patient is still on the ward. Only Give dose, Discharge and
  // Transfer Bed need this.
  const isActive = admission.status === "ADMITTED";
  // canEdit = records, orders, diagnoses, procedures and charges can be added or
  // corrected at any time, including after discharge.
  const canEdit = true;
  const hasOutstandingBalance = Number(billing?.balance || 0) > 0;

  const diagnosesList = admission.diagnoses || [];
  const diagnosesCount = diagnosesList.length;
  const roundsCount = (admission.ward_rounds || []).length;
  const nursingCount = (admission.nursing_notes || []).length;
  const vitalsCount = (admission.vitals || []).length;
  const medsCount = (admission.medication_orders || []).length;
  const labCount = (admission.lab_orders || []).length;
  const radCount = (admission.radiology_orders || []).length;
  const procCount = (admission.procedures || []).length;
  const transfersCount = (admission.bed_transfers || []).length;
  const clinicalCount =
    diagnosesCount + roundsCount + nursingCount + vitalsCount + labCount + radCount;

  // Finds the lab / radiology order or not-yet-done procedure an invoice
  // belongs to, so deleting the charge removes that order too. Anything else
  // (bed charges, medication, manual charges, completed procedures) is a plain
  // invoice that is cancelled with a reason.
  const deleteTargetFor = (bill) => {
    const same = (a) => a != null && String(a) === String(bill.id);
    const lab = (admission.lab_orders || []).find((o) => same(o.invoice));
    if (lab) return { kind: "lab", item: lab };
    const rad = (admission.radiology_orders || []).find((o) => same(o.invoice));
    if (rad) return { kind: "radiology", item: rad };
    const proc = (admission.procedures || []).find((p) => same(p.invoice) && p.status === "ORDERED");
    if (proc) return { kind: "procedure", item: proc };
    return { kind: "invoice", item: bill };
  };

  const deleteNeedsReason = !deleteModal.target || deleteModal.target.kind === "invoice";
  const deleteKindLabel = {
    lab: "lab order",
    radiology: "radiology order",
    procedure: "procedure",
  };

  const getStatusBadge = (status) => {
    const statusMap = {
      PAID: "badge-success",
      PARTIAL: "badge-warning",
      UNPAID: "badge-danger",
      CANCELLED: "badge-neutral",
      COMPLETED: "badge-success",
      REPORTED: "badge-success",
      ORDERED: "badge-warning",
      PENDING: "badge-warning",
      COLLECTED: "badge-info",
      PROCESSING: "badge-info",
      DONE: "badge-info",
    };
    return statusMap[status] || "badge-neutral";
  };

  // Main tabs — Medications and Procedures are their own top-level items.
  const mainTabs = [
    { key: "patient", label: "Patient Info", icon: "bi-person" },
    { key: "clinical", label: "Clinical", icon: "bi-clipboard-pulse" },
    { key: "medications", label: "Medications", icon: "bi-capsule" },
    { key: "procedures", label: "Procedures", icon: "bi-scissors" },
    { key: "billing", label: "Billing", icon: "bi-currency-dollar" },
    ...(isActive ? [{ key: "actions", label: "Actions", icon: "bi-door-open" }] : []),
  ];
  const currentTab = mainTabs.some((t) => t.key === activeTab) ? activeTab : "patient";

  return (
    <>
      <style>{`
        .adm-layout {
          display: grid;
          grid-template-columns: repeat(12, minmax(0, 1fr));
          gap: var(--space-6, 1.5rem);
          align-items: start;
        }
        .adm-side { grid-column: span 4; display: flex; flex-direction: column; gap: var(--space-4, 1rem); min-width: 0; }
        .adm-main { grid-column: span 8; min-width: 0; }
        .adm-tabs {
          display: flex;
          gap: 2px;
          overflow-x: auto;
          border-bottom: 1px solid var(--border, #e5e7eb);
          padding: 0 var(--space-3, 0.75rem);
        }
        .adm-tab {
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
        .adm-tab:hover { color: var(--text, #111827); }
        .adm-tab.is-active {
          color: var(--primary, #2563eb);
          border-bottom-color: var(--primary, #2563eb);
          font-weight: 600;
        }
        .adm-tab__count {
          min-width: 18px;
          padding: 0 6px;
          border-radius: 999px;
          background: var(--surface-muted, #f3f4f6);
          font-size: 0.7rem;
          line-height: 18px;
          text-align: center;
        }
        .adm-subtabs {
          display: flex;
          flex-wrap: wrap;
          gap: var(--space-2);
          margin-bottom: var(--space-3);
        }
        .adm-subtab {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 6px 12px;
          border-radius: 999px;
          background: var(--surface-muted, #f3f4f6);
          border: 1px solid transparent;
          color: var(--text-muted, #6b7280);
          font-size: 0.8125rem;
          font-weight: 500;
          cursor: pointer;
        }
        .adm-subtab:hover { color: var(--text, #111827); }
        .adm-subtab.is-active {
          color: var(--primary, #2563eb);
          background: var(--primary-soft, #eff6ff);
          border-color: var(--primary, #2563eb);
          font-weight: 600;
        }
        .adm-row {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: var(--space-3, 0.75rem);
          padding: 8px 0;
          border-bottom: 1px solid var(--border, #e5e7eb);
          font-size: 0.875rem;
        }
        .adm-row:last-child { border-bottom: none; }
        .adm-row__label { color: var(--text-muted, #6b7280); }
        .adm-row__value { font-weight: 600; text-align: right; }
        .adm-scroll { max-height: 360px; overflow-y: auto; }
        @media (max-width: 992px) {
          .adm-side, .adm-main { grid-column: span 12; }
        }
      `}</style>

      <div className="page-header">
        <div>
          <div className="page-eyebrow">Inpatient Management</div>
          <h1 className="page-title">{admission.admission_number}</h1>
          <p className="page-subtitle">
            {admission.patient_name} • {admission.ward_name} / Bed{" "}
            {admission.bed_number}
          </p>
        </div>
        <div className="page-header__actions">
          <button
            className="btn btn-secondary"
            onClick={() => navigate("/inpatient/admissions")}
          >
            <i className="bi bi-arrow-left me-1"></i> Back
          </button>
          <button
            className="btn btn-secondary"
            onClick={() => {
              loadAdmission();
              loadBilling();
            }}
          >
            <i className="bi bi-arrow-clockwise me-1"></i> Refresh
          </button>
          <button
            className="btn btn-secondary"
            onClick={handleDownloadAdmissionPdf}
            disabled={generatingPdf}
          >
            <i className="bi bi-download me-1"></i>{" "}
            {generatingPdf ? "Generating..." : "Download Report (PDF)"}
          </button>
        </div>
      </div>

      {error && (
        <div
          className="card"
          style={{
            marginBottom: "var(--space-4)",
            borderColor: "var(--danger)",
            background: "var(--danger-soft)",
          }}
        >
          <div className="card-body">
            <div className="text-danger">
              <i className="bi bi-exclamation-circle me-1"></i> {error}
            </div>
          </div>
        </div>
      )}

      {!isActive && (
        <div
          className="card"
          style={{
            marginBottom: "var(--space-4)",
            borderColor: "var(--warning)",
            background: "var(--warning-soft)",
          }}
        >
          <div className="card-body text-warning">
            <i className="bi bi-info-circle me-1"></i>
            This patient was discharged. You can still correct records, diagnoses, orders and billing.
          </div>
        </div>
      )}

      <div className="adm-layout">
        {/* Sidebar */}
        <aside className="adm-side">
          <div className="card">
            <div className="card-body">
              <div className="patient-header">
                <div className="avatar avatar-lg">
                  <i className="bi bi-person fs-2xl"></i>
                </div>
                <div className="patient-header__meta">
                  <div className="patient-header__name">{admission.patient_name}</div>
                  <div className="patient-header__sub">
                    <span className="patient-header__id">
                      <i className="bi bi-hash me-1"></i> {admission.hospital_number}
                    </span>
                  </div>
                </div>
              </div>

              <div style={{ marginTop: "var(--space-3)" }}>
                <div className="adm-row">
                  <span className="adm-row__label">Status</span>
                  <span className="adm-row__value">
                    <span className={`badge ${isActive ? "badge-primary" : "badge-success"}`}>
                      <span className="badge-dot"></span>
                      {admission.status}
                    </span>
                  </span>
                </div>
                <div className="adm-row">
                  <span className="adm-row__label">Ward</span>
                  <span className="adm-row__value">{admission.ward_name || "—"}</span>
                </div>
                <div className="adm-row">
                  <span className="adm-row__label">Bed</span>
                  <span className="adm-row__value">{admission.bed_number || "—"}</span>
                </div>
                <div className="adm-row">
                  <span className="adm-row__label">Type</span>
                  <span className="adm-row__value">
                    <span className="tag">{admission.admission_type}</span>
                  </span>
                </div>
                <div className="adm-row">
                  <span className="adm-row__label">Admitted</span>
                  <span className="adm-row__value">
                    {new Date(admission.admission_date).toLocaleString()}
                  </span>
                </div>
                <div className="adm-row">
                  <span className="adm-row__label">LOS</span>
                  <span className="adm-row__value">{admission.length_of_stay_days} days</span>
                </div>
                <div className="adm-row">
                  <span className="adm-row__label">Admitting Doctor</span>
                  <span className="adm-row__value">{admission.admitting_doctor_name || "—"}</span>
                </div>
                <div className="adm-row">
                  <span className="adm-row__label">Attending Doctor</span>
                  <span className="adm-row__value">{admission.attending_doctor_name || "—"}</span>
                </div>
                {!isActive && (
                  <>
                    <div className="adm-row">
                      <span className="adm-row__label">Discharge Type</span>
                      <span className="adm-row__value">{admission.discharge_type || "—"}</span>
                    </div>
                    <div className="adm-row">
                      <span className="adm-row__label">Discharged</span>
                      <span className="adm-row__value">
                        {admission.discharge_date
                          ? new Date(admission.discharge_date).toLocaleString()
                          : "—"}
                      </span>
                    </div>
                  </>
                )}
              </div>

              {(diagnosesList.length > 0 || admission.admission_diagnosis) && (
                <div style={{ marginTop: "var(--space-3)" }}>
                  <div className="text-sm text-muted">Diagnosis</div>
                  {diagnosesList.length > 0 ? (
                    diagnosesList.map((d) => (
                      <div key={d.id} className="diagnosis-chip">
                        <span className="diagnosis-chip__code">{d.code}</span>
                        {d.description}
                        {d.is_primary && (
                          <span className="badge badge-primary" style={{ marginLeft: 6 }}>
                            Primary
                          </span>
                        )}
                      </div>
                    ))
                  ) : (
                    <div className="diagnosis-chip">
                      <span className="diagnosis-chip__code">DX</span>
                      {admission.admission_diagnosis}
                    </div>
                  )}
                </div>
              )}

              {admission.discharge_summary && (
                <div style={{ marginTop: "var(--space-3)" }}>
                  <div className="text-sm text-muted">Discharge Summary</div>
                  <div className="text-sm">{admission.discharge_summary}</div>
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
              {billingLoading ? (
                <div className="text-sm text-muted">Loading billing...</div>
              ) : !billing?.has_visit ? (
                <div className="text-sm text-muted">
                  No charges yet. They will appear once bed charges or orders are generated.
                </div>
              ) : (
                <>
                  <div className="adm-row">
                    <span className="adm-row__label">Grand Total</span>
                    <span className="adm-row__value">{formatCurrency(billing.grand_total)}</span>
                  </div>
                  <div className="adm-row">
                    <span className="adm-row__label">Amount Paid</span>
                    <span className="adm-row__value">{formatCurrency(billing.amount_paid)}</span>
                  </div>
                  <div className="adm-row">
                    <span className="adm-row__label">Balance</span>
                    <span
                      className="adm-row__value"
                      style={{ color: hasOutstandingBalance ? "#b45309" : undefined }}
                    >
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

        {/* Main panel */}
        <section className="adm-main">
          <div className="card">
            <div className="adm-tabs" role="tablist">
              {mainTabs.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={currentTab === t.key}
                  className={`adm-tab ${currentTab === t.key ? "is-active" : ""}`}
                  onClick={() => setActiveTab(t.key)}
                >
                  <i className={`bi ${t.icon}`}></i>
                  {t.label}
                  {t.key === "clinical" && clinicalCount > 0 && (
                    <span className="adm-tab__count">{clinicalCount}</span>
                  )}
                  {t.key === "medications" && medsCount > 0 && (
                    <span className="adm-tab__count">{medsCount}</span>
                  )}
                  {t.key === "procedures" && procCount > 0 && (
                    <span className="adm-tab__count">{procCount}</span>
                  )}
                  {t.key === "billing" && hasOutstandingBalance && (
                    <span className="adm-tab__count" title="Unpaid balance">!</span>
                  )}
                </button>
              ))}
            </div>

            <div className="card-body">
              {/* ---------------- PATIENT INFO (info + transfers) ---------------- */}
              {currentTab === "patient" && (
                <>
                  <div className="adm-subtabs" role="tablist">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={patientSub === "info"}
                      className={`adm-subtab ${patientSub === "info" ? "is-active" : ""}`}
                      onClick={() => setPatientSub("info")}
                    >
                      <i className="bi bi-info-circle"></i> Details
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={patientSub === "transfers"}
                      className={`adm-subtab ${patientSub === "transfers" ? "is-active" : ""}`}
                      onClick={() => setPatientSub("transfers")}
                    >
                      <i className="bi bi-arrow-left-right"></i> Bed Transfers
                      {transfersCount > 0 && (
                        <span className="adm-tab__count" style={{ marginLeft: 4 }}>
                          {transfersCount}
                        </span>
                      )}
                    </button>
                  </div>

                  {patientSub === "info" && (
                    <div className="info-grid">
                      <div className="info-item">
                        <div className="info-item__label">Admission Number</div>
                        <div className="info-item__value font-mono">
                          {admission.admission_number}
                        </div>
                      </div>
                      <div className="info-item">
                        <div className="info-item__label">Status</div>
                        <div className="info-item__value">
                          <span
                            className={`badge ${isActive ? "badge-primary" : "badge-success"}`}
                          >
                            <span className="badge-dot"></span>
                            {admission.status}
                          </span>
                        </div>
                      </div>
                      {!isActive && (
                        <>
                          <div className="info-item">
                            <div className="info-item__label">Discharge Type</div>
                            <div className="info-item__value">
                              {admission.discharge_type || "—"}
                            </div>
                          </div>
                          <div className="info-item">
                            <div className="info-item__label">Discharge Date</div>
                            <div className="info-item__value">
                              {admission.discharge_date
                                ? new Date(admission.discharge_date).toLocaleString()
                                : "—"}
                            </div>
                          </div>
                        </>
                      )}
                    </div>
                  )}

                  {patientSub === "transfers" && (
                    <>
                      {transfersCount === 0 ? (
                        <div
                          className="text-sm text-muted text-center"
                          style={{ padding: "var(--space-6)" }}
                        >
                          No bed transfer history
                        </div>
                      ) : (
                        <div className="timeline adm-scroll">
                          {(admission.bed_transfers || []).map((t) => (
                            <div key={t.id} className="timeline-item">
                              <div className="timeline-item__title">
                                <i className="bi bi-arrow-right me-1"></i>{" "}
                                {t.from_bed_label || "N/A"} → {t.to_bed_label}
                              </div>
                              <div className="timeline-item__time">
                                {new Date(t.transferred_at).toLocaleString()}
                                {t.reason && (
                                  <div className="text-sm text-muted mt-1">
                                    Reason: {t.reason}
                                  </div>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </>
              )}

              {/* ---------------- CLINICAL (diagnosis / rounds / nursing / vitals / lab / radiology) ---------------- */}
              {currentTab === "clinical" && (
                <>
                  <div className="adm-subtabs" role="tablist">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={clinicalSub === "diagnosis"}
                      className={`adm-subtab ${clinicalSub === "diagnosis" ? "is-active" : ""}`}
                      onClick={() => setClinicalSub("diagnosis")}
                    >
                      <i className="bi bi-clipboard2-pulse"></i> Diagnosis
                      {diagnosesCount > 0 && (
                        <span className="adm-tab__count" style={{ marginLeft: 4 }}>
                          {diagnosesCount}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={clinicalSub === "rounds"}
                      className={`adm-subtab ${clinicalSub === "rounds" ? "is-active" : ""}`}
                      onClick={() => setClinicalSub("rounds")}
                    >
                      <i className="bi bi-clipboard"></i> Ward Rounds
                      {roundsCount > 0 && (
                        <span className="adm-tab__count" style={{ marginLeft: 4 }}>
                          {roundsCount}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={clinicalSub === "nursing"}
                      className={`adm-subtab ${clinicalSub === "nursing" ? "is-active" : ""}`}
                      onClick={() => setClinicalSub("nursing")}
                    >
                      <i className="bi bi-file-text"></i> Nursing Notes
                      {nursingCount > 0 && (
                        <span className="adm-tab__count" style={{ marginLeft: 4 }}>
                          {nursingCount}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={clinicalSub === "vitals"}
                      className={`adm-subtab ${clinicalSub === "vitals" ? "is-active" : ""}`}
                      onClick={() => setClinicalSub("vitals")}
                    >
                      <i className="bi bi-heart-pulse"></i> Vitals
                      {vitalsCount > 0 && (
                        <span className="adm-tab__count" style={{ marginLeft: 4 }}>
                          {vitalsCount}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={clinicalSub === "lab"}
                      className={`adm-subtab ${clinicalSub === "lab" ? "is-active" : ""}`}
                      onClick={() => setClinicalSub("lab")}
                    >
                      <i className="bi bi-droplet-half"></i> Lab
                      {labCount > 0 && (
                        <span className="adm-tab__count" style={{ marginLeft: 4 }}>
                          {labCount}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={clinicalSub === "radiology"}
                      className={`adm-subtab ${clinicalSub === "radiology" ? "is-active" : ""}`}
                      onClick={() => setClinicalSub("radiology")}
                    >
                      <i className="bi bi-camera"></i> Radiology
                      {radCount > 0 && (
                        <span className="adm-tab__count" style={{ marginLeft: 4 }}>
                          {radCount}
                        </span>
                      )}
                    </button>
                  </div>

                  {clinicalSub === "diagnosis" && (
                    <>
                      {canEdit && (
                        <form onSubmit={handleAddDiagnosis} style={{ marginBottom: "var(--space-4)" }}>
                          {/* Click to browse every ICD-10 code, type to search, or add a missing one */}
                          <DiagnosisSearch
                            key={diagKey}
                            id={`admission-diag-${id}`}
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
                            <button
                              type="submit"
                              className="btn btn-primary"
                              disabled={orderSubmitting || !selectedDiagnosis}
                            >
                              <i className="bi bi-plus-circle me-1"></i> Add
                            </button>
                          </div>
                        </form>
                      )}

                      {diagnosesCount === 0 ? (
                        <div
                          className="text-sm text-muted text-center"
                          style={{ padding: "var(--space-6)" }}
                        >
                          No diagnoses recorded
                        </div>
                      ) : (
                        <div className="rx-list adm-scroll">
                          {diagnosesList.map((d) => (
                            <div key={d.id} className="rx-item">
                              <div style={{ minWidth: 0 }}>
                                <div className="rx-item__name">
                                  {d.code} — {d.description}{" "}
                                  {d.is_primary && <span className="badge badge-primary">Primary</span>}
                                </div>
                                <div className="rx-item__detail">
                                  {d.notes || "—"} • {d.diagnosed_by_name} •{" "}
                                  {new Date(d.diagnosed_at).toLocaleString()}
                                </div>
                              </div>
                              {canEdit && (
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

                  {clinicalSub === "rounds" && (
                    <>
                      {canEdit && (
                        <form onSubmit={handleAddWardRound} style={{ marginBottom: "var(--space-4)" }}>
                          <div className="field">
                            <label className="field-label">Notes</label>
                            <textarea
                              className="textarea"
                              placeholder="Enter ward round notes"
                              value={roundNotes}
                              onChange={(e) => setRoundNotes(e.target.value)}
                              required
                            />
                          </div>
                          <div className="field">
                            <label className="field-label">Plan</label>
                            <textarea
                              className="textarea"
                              placeholder="Enter treatment plan"
                              value={roundPlan}
                              onChange={(e) => setRoundPlan(e.target.value)}
                            />
                          </div>
                          <button
                            type="submit"
                            className="btn btn-primary"
                            style={{ marginTop: "var(--space-3)" }}
                          >
                            <i className="bi bi-plus-circle me-1"></i> Add Ward Round
                          </button>
                        </form>
                      )}
                      {roundsCount === 0 ? (
                        <div
                          className="text-sm text-muted text-center"
                          style={{ padding: "var(--space-6)" }}
                        >
                          No ward rounds recorded
                        </div>
                      ) : (
                        <div className="timeline adm-scroll">
                          {(admission.ward_rounds || []).map((r) => (
                            <div key={r.id} className="timeline-item">
                              <div className="timeline-item__title">{r.notes}</div>
                              <div className="timeline-item__time">
                                {r.doctor_name} • {new Date(r.round_date).toLocaleString()}
                                {r.plan && (
                                  <div className="text-sm text-muted mt-1">
                                    Plan: {r.plan}
                                  </div>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}

                  {clinicalSub === "nursing" && (
                    <>
                      {canEdit && (
                        <form onSubmit={handleAddNursingNote} style={{ marginBottom: "var(--space-4)" }}>
                          <div className="field-row">
                            <div className="field">
                              <label className="field-label">Shift</label>
                              <select
                                className="select"
                                value={nnShift}
                                onChange={(e) => setNnShift(e.target.value)}
                              >
                                <option value="MORNING">Morning</option>
                                <option value="AFTERNOON">Afternoon</option>
                                <option value="NIGHT">Night</option>
                              </select>
                            </div>
                            <div className="field" style={{ flex: 2 }}>
                              <label className="field-label">Note</label>
                              <textarea
                                className="textarea"
                                placeholder="Enter nursing note"
                                value={nnNote}
                                onChange={(e) => setNnNote(e.target.value)}
                                required
                              />
                            </div>
                          </div>
                          <button
                            type="submit"
                            className="btn btn-primary"
                            style={{ marginTop: "var(--space-3)" }}
                          >
                            <i className="bi bi-plus-circle me-1"></i> Add Nursing Note
                          </button>
                        </form>
                      )}
                      {nursingCount === 0 ? (
                        <div
                          className="text-sm text-muted text-center"
                          style={{ padding: "var(--space-6)" }}
                        >
                          No nursing notes recorded
                        </div>
                      ) : (
                        <div className="timeline adm-scroll">
                          {(admission.nursing_notes || []).map((n) => (
                            <div key={n.id} className="timeline-item">
                              <div className="timeline-item__title">{n.note}</div>
                              <div className="timeline-item__time">
                                {n.nurse_name} • {n.shift} shift
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}

                  {clinicalSub === "vitals" && (
                    <>
                      {canEdit && (
                        <form onSubmit={handleSaveVitals} style={{ marginBottom: "var(--space-4)" }}>
                          <div className="field">
                            <label className="field-label">Shift</label>
                            <select
                              className="select"
                              value={vitals.shift}
                              onChange={handleVitalsChange("shift")}
                            >
                              <option value="MORNING">Morning</option>
                              <option value="AFTERNOON">Afternoon</option>
                              <option value="NIGHT">Night</option>
                            </select>
                          </div>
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
                              <label className="field-label">Height (cm)</label>
                              <input
                                type="number"
                                className="input"
                                placeholder="Height"
                                value={vitals.height_cm}
                                onChange={handleVitalsChange("height_cm")}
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
                              <label className="field-label">Respiratory Rate</label>
                              <input
                                type="number"
                                className="input"
                                placeholder="Respiratory rate"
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
                          </div>
                          <button
                            type="submit"
                            className="btn btn-primary"
                            style={{ marginTop: "var(--space-3)" }}
                          >
                            <i className="bi bi-floppy me-1"></i> Save Vitals
                          </button>
                        </form>
                      )}
                      {vitalsCount === 0 ? (
                        <div
                          className="text-sm text-muted text-center"
                          style={{ padding: "var(--space-6)" }}
                        >
                          No vitals recorded
                        </div>
                      ) : (
                        <div className="table-scroll adm-scroll">
                          <table className="data-table">
                            <thead>
                              <tr>
                                <th>Date/Time</th>
                                <th>Shift</th>
                                <th className="cell-numeric">BP</th>
                                <th className="cell-numeric">Temp</th>
                                <th className="cell-numeric">Pulse</th>
                                <th className="cell-numeric">SpO2</th>
                                <th className="cell-numeric">BMI</th>
                              </tr>
                            </thead>
                            <tbody>
                              {(admission.vitals || []).map((v) => (
                                <tr key={v.id}>
                                  <td>{new Date(v.recorded_at).toLocaleString()}</td>
                                  <td>{v.shift}</td>
                                  <td className="cell-numeric">
                                    {v.bp_systolic}/{v.bp_diastolic}
                                  </td>
                                  <td className="cell-numeric">{v.temperature_c}°C</td>
                                  <td className="cell-numeric">{v.pulse_bpm}</td>
                                  <td className="cell-numeric">{v.oxygen_saturation}%</td>
                                  <td className="cell-numeric">{v.bmi || "—"}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </>
                  )}

                  {clinicalSub === "lab" && (
                    <>
                      {canEdit && (
                        <form onSubmit={handleOrderLab} style={{ marginBottom: "var(--space-4)" }}>
                          <div
                            className="field-row"
                            style={{
                              display: "flex",
                              gap: "var(--space-2)",
                              alignItems: "flex-end",
                            }}
                          >
                            {/* Browse all lab tests, search, or add a missing one */}
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <LabTestSearch
                                key={labKey}
                                id={`admission-lab-${id}`}
                                required
                                onSelect={(t) => setSelectedLabTest(t.id)}
                                onClear={() => setSelectedLabTest("")}
                              />
                            </div>
                            <div className="field" style={{ marginBottom: 0 }}>
                              <button
                                type="submit"
                                className="btn btn-primary"
                                disabled={orderSubmitting || !selectedLabTest}
                              >
                                <i className="bi bi-plus-circle me-1"></i> Order Lab Test
                              </button>
                            </div>
                          </div>
                        </form>
                      )}
                      {labCount === 0 ? (
                        <div
                          className="text-sm text-muted text-center"
                          style={{ padding: "var(--space-6)" }}
                        >
                          No lab requests for this admission
                        </div>
                      ) : (
                        <div className="table-scroll adm-scroll">
                          <table className="data-table">
                            <thead>
                              <tr>
                                <th>Test</th>
                                <th className="cell-numeric">Price</th>
                                <th>Status</th>
                                <th>Ordered</th>
                                <th>Result</th>
                                <th className="cell-actions"></th>
                              </tr>
                            </thead>
                            <tbody>
                              {(admission.lab_orders || []).map((o) => (
                                <tr key={o.id}>
                                  <td className="cell-primary">{o.test_name}</td>
                                  <td className="cell-numeric">{formatCurrency(o.amount ?? o.test_price)}</td>
                                  <td>
                                    <span className={`badge ${getStatusBadge(o.status)}`}>
                                      <span className="badge-dot"></span>
                                      {o.status}
                                    </span>
                                  </td>
                                  <td>{new Date(o.ordered_at).toLocaleString()}</td>
                                  <td>
                                    {o.result ? (
                                      <div>
                                        {o.result.result_text && (
                                          <div className="text-sm">{o.result.result_text}</div>
                                        )}
                                        {o.result.result_file && (
                                          <a
                                            href={o.result.result_file}
                                            target="_blank"
                                            rel="noreferrer"
                                          >
                                            <i className="bi bi-file-earmark-medical me-1"></i> View File
                                          </a>
                                        )}
                                      </div>
                                    ) : (
                                      <span className="text-sm text-muted">Pending</span>
                                    )}
                                  </td>
                                  <td className="cell-actions">
                                    {o.invoice && o.status !== "CANCELLED" && (
                                      <button
                                        type="button"
                                        className="btn btn-secondary btn-sm"
                                        title="Edit billed amount"
                                        onClick={() => openAmountEdit("lab", o)}
                                      >
                                        <i className="bi bi-cash-coin"></i>
                                      </button>
                                    )}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </>
                  )}

                  {clinicalSub === "radiology" && (
                    <>
                      {canEdit && (
                        <form onSubmit={handleOrderRadiology} style={{ marginBottom: "var(--space-4)" }}>
                          <div className="field-row">
                            <div className="field" style={{ flex: 1 }}>
                              <label className="field-label">Radiology Test</label>
                              <select
                                className="select"
                                value={selectedRadiologyTest}
                                onChange={(e) => setSelectedRadiologyTest(e.target.value)}
                                required
                              >
                                <option value="">Select radiology test</option>
                                {radiologyTests.map((t) => (
                                  <option key={t.id} value={t.id}>
                                    {t.name} (KES {t.price})
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div className="field" style={{ display: "flex", alignItems: "flex-end" }}>
                              <button
                                type="submit"
                                className="btn btn-primary"
                                disabled={orderSubmitting}
                              >
                                <i className="bi bi-plus-circle me-1"></i> Order Radiology
                              </button>
                            </div>
                          </div>
                        </form>
                      )}
                      {radCount === 0 ? (
                        <div
                          className="text-sm text-muted text-center"
                          style={{ padding: "var(--space-6)" }}
                        >
                          No radiology requests for this admission
                        </div>
                      ) : (
                        <div className="table-scroll adm-scroll">
                          <table className="data-table">
                            <thead>
                              <tr>
                                <th>Test</th>
                                <th className="cell-numeric">Price</th>
                                <th>Status</th>
                                <th>Ordered</th>
                                <th className="cell-actions"></th>
                              </tr>
                            </thead>
                            <tbody>
                              {(admission.radiology_orders || []).map((o) => (
                                <tr key={o.id}>
                                  <td className="cell-primary">{o.test_name}</td>
                                  <td className="cell-numeric">{formatCurrency(o.amount ?? o.test_price)}</td>
                                  <td>
                                    <span className={`badge ${getStatusBadge(o.status)}`}>
                                      <span className="badge-dot"></span>
                                      {o.status}
                                    </span>
                                  </td>
                                  <td>{new Date(o.ordered_at).toLocaleString()}</td>
                                  <td className="cell-actions">
                                    {o.invoice && o.status !== "CANCELLED" && (
                                      <button
                                        type="button"
                                        className="btn btn-secondary btn-sm"
                                        title="Edit billed amount"
                                        onClick={() => openAmountEdit("radiology", o)}
                                      >
                                        <i className="bi bi-cash-coin"></i>
                                      </button>
                                    )}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </>
                  )}
                </>
              )}

              {/* ---------------- MEDICATIONS (main tab) ---------------- */}
              {currentTab === "medications" && (
                <>
                  {canEdit && (
                    <div style={{ marginBottom: "var(--space-4)" }}>
                      <button type="button" className="btn btn-primary" onClick={openNewMedOrder}>
                        <i className="bi bi-plus-circle me-1"></i> Add Medication Order
                      </button>
                    </div>
                  )}
                  {medsCount === 0 ? (
                    <div
                      className="text-sm text-muted text-center"
                      style={{ padding: "var(--space-6)" }}
                    >
                      No medication orders
                    </div>
                  ) : (
                    <div className="rx-list adm-scroll">
                      {(admission.medication_orders || []).map((m) => (
                        <div key={m.id} className="rx-item">
                          <div>
                            <div className="rx-item__name">{m.medicine_name}</div>
                            <div className="rx-item__detail">
                              {m.dosage} • {m.route} • {m.frequency} • Qty: {m.quantity}
                              {m.line_amount != null ? (
                                <> • custom price</>
                              ) : (
                                m.unit_price != null && <> • {formatCurrency(m.unit_price)} each</>
                              )}
                            </div>
                          </div>
                          <div className="flex gap-2 align-items-center">
                            <strong title="Per dose - billed each time a dose is given">
                              {formatCurrency(m.total_amount || 0)}
                            </strong>
                            {m.line_amount != null && <span className="badge badge-warning">Custom</span>}
                            <span
                              className={`badge ${m.is_active ? "badge-success" : "badge-neutral"}`}
                            >
                              <span className="badge-dot"></span>
                              {m.is_active ? "Active" : "Discontinued"}
                            </span>
                            {canEdit && m.is_active && (
                              <>
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  title="Edit amount"
                                  onClick={() => openAmountEdit("med", m)}
                                >
                                  <i className="bi bi-cash-coin"></i>
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  title="Edit order"
                                  onClick={() => openEditMedOrder(m)}
                                >
                                  <i className="bi bi-pencil"></i>
                                </button>
                              </>
                            )}
                            {isActive && m.is_active && (
                              <button
                                className="btn btn-success btn-sm"
                                onClick={() => handleAdministerMed(m.id)}
                              >
                                <i className="bi bi-check me-1"></i> Give
                              </button>
                            )}
                            {canEdit && m.is_active && (
                              <button
                                className="btn btn-danger-outline btn-sm"
                                onClick={() => handleDiscontinueMed(m.id)}
                              >
                                <i className="bi bi-x me-1"></i> DC
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}

              {/* ---------------- PROCEDURES (main tab) ---------------- */}
              {currentTab === "procedures" && (
                <>
                  {canEdit && (
                    <form onSubmit={handleOrderProcedure} style={{ marginBottom: "var(--space-4)" }}>
                      <div
                        className="field-row"
                        style={{
                          display: "flex",
                          gap: "var(--space-2)",
                          alignItems: "flex-end",
                        }}
                      >
                        {/* Browse all procedures, search, or add a missing one */}
                        <div style={{ flex: 2, minWidth: 0 }}>
                          <InpatientProcedureSearch
                            key={procKey}
                            id={`admission-proc-${id}`}
                            required
                            onSelect={(p) => setSelectedProcedure(p.id)}
                            onClear={() => setSelectedProcedure("")}
                          />
                        </div>
                        <div className="field" style={{ marginBottom: 0, flex: 1 }}>
                          <label className="field-label">Notes</label>
                          <input
                            type="text"
                            className="input"
                            placeholder="Optional notes"
                            value={procedureNotes}
                            onChange={(e) => setProcedureNotes(e.target.value)}
                          />
                        </div>
                        <div className="field" style={{ marginBottom: 0 }}>
                          <button
                            type="submit"
                            className="btn btn-primary"
                            disabled={orderSubmitting || !selectedProcedure}
                          >
                            <i className="bi bi-plus-circle me-1"></i> Order Procedure
                          </button>
                        </div>
                      </div>
                    </form>
                  )}
                  {procCount === 0 ? (
                    <div
                      className="text-sm text-muted text-center"
                      style={{ padding: "var(--space-6)" }}
                    >
                      No procedures recorded for this admission
                    </div>
                  ) : (
                    <div className="table-scroll adm-scroll">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Procedure</th>
                            <th className="cell-numeric">Price</th>
                            <th>Notes</th>
                            <th>Status</th>
                            <th>Ordered</th>
                            <th className="cell-actions"></th>
                          </tr>
                        </thead>
                        <tbody>
                          {(admission.procedures || []).map((p) => (
                            <tr key={p.id}>
                              <td className="cell-primary">{p.procedure_name}</td>
                              <td className="cell-numeric">{formatCurrency(p.amount ?? p.procedure_price)}</td>
                              <td>{p.notes || "—"}</td>
                              <td>
                                <span className={`badge ${getStatusBadge(p.status)}`}>
                                  <span className="badge-dot"></span>
                                  {p.status}
                                </span>
                              </td>
                              <td>{new Date(p.ordered_at).toLocaleString()}</td>
                              <td className="cell-actions">
                                <div className="flex gap-1 justify-end">
                                  {p.invoice && p.status !== "CANCELLED" && p.invoice_status !== "CANCELLED" && (
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-sm"
                                      title="Edit billed amount"
                                      onClick={() => openAmountEdit("procedure", p)}
                                    >
                                      <i className="bi bi-cash-coin"></i>
                                    </button>
                                  )}
                                  {canEdit && p.status === "ORDERED" && (
                                    <button
                                      className="btn btn-success btn-sm"
                                      onClick={() => handleCompleteProcedure(p.id)}
                                    >
                                      <i className="bi bi-check me-1"></i> Complete
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}

              {/* ---------------- BILLING ---------------- */}
              {currentTab === "billing" && (
                <div>
                  {billingLoading ? (
                    <div className="loading-screen" style={{ padding: "var(--space-6)" }}>
                      <div className="spinner"></div>
                      <span className="loading-screen__label">Loading billing summary...</span>
                    </div>
                  ) : !billing?.has_visit ? (
                    <div
                      className="text-sm text-muted text-center"
                      style={{ padding: "var(--space-6)" }}
                    >
                      <i className="bi bi-info-circle me-1"></i> No billing data yet. Charges will
                      appear once bed charges or orders are generated.
                    </div>
                  ) : (
                    <div>
                      <div className="stat-grid" style={{ marginBottom: "var(--space-4)" }}>
                        <div className="stat-card">
                          <div className="stat-card__top">
                            <span className="stat-card__label">Grand Total</span>
                            <div className="stat-card__icon tone-info">
                              <i className="bi bi-receipt"></i>
                            </div>
                          </div>
                          <div className="stat-card__value">KES {billing.grand_total}</div>
                        </div>
                        <div className="stat-card">
                          <div className="stat-card__top">
                            <span className="stat-card__label">Amount Paid</span>
                            <div className="stat-card__icon tone-success">
                              <i className="bi bi-check-circle"></i>
                            </div>
                          </div>
                          <div className="stat-card__value">KES {billing.amount_paid}</div>
                        </div>
                        <div className="stat-card">
                          <div className="stat-card__top">
                            <span className="stat-card__label">Balance</span>
                            <div className="stat-card__icon tone-warning">
                              <i className="bi bi-currency-dollar"></i>
                            </div>
                          </div>
                          <div className="stat-card__value">KES {billing.balance}</div>
                        </div>
                      </div>

                      <div className="table-scroll adm-scroll" style={{ marginBottom: "var(--space-4)" }}>
                        <table className="data-table">
                          <thead>
                            <tr>
                              <th>Category</th>
                              <th className="cell-numeric">Items</th>
                              <th className="cell-numeric">Total</th>
                              <th className="cell-numeric">Paid</th>
                            </tr>
                          </thead>
                          <tbody>
                            {Object.entries(billing.breakdown).map(([sourceType, row]) => (
                              <tr key={sourceType}>
                                <td>{sourceType}</td>
                                <td className="cell-numeric">{row.count}</td>
                                <td className="cell-numeric">KES {row.total}</td>
                                <td className="cell-numeric">KES {row.paid}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      <h6
                        className="text-sm font-semibold"
                        style={{ marginBottom: "var(--space-3)" }}
                      >
                        Invoice Detail
                      </h6>
                      <div className="table-scroll adm-scroll">
                        <table className="data-table">
                          <thead>
                            <tr>
                              <th>Invoice #</th>
                              <th>Type</th>
                              <th>Description</th>
                              <th className="cell-numeric">Amount</th>
                              <th className="cell-numeric">Paid</th>
                              <th className="cell-numeric">Balance</th>
                              <th>Status</th>
                              <th className="cell-actions"></th>
                            </tr>
                          </thead>
                          <tbody>
                            {billing.invoices.map((inv) => (
                              <tr key={inv.id}>
                                <td className="cell-mono">{inv.invoice_number}</td>
                                <td>{inv.source_type}</td>
                                <td>{inv.description}</td>
                                <td className="cell-numeric">KES {inv.amount}</td>
                                <td className="cell-numeric">KES {inv.amount_paid}</td>
                                <td className="cell-numeric">KES {inv.balance}</td>
                                <td>
                                  <span className={`badge ${getStatusBadge(inv.status)}`}>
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

                      <div className="form-actions" style={{ marginTop: "var(--space-4)" }}>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={() => setChargeModal({ ...EMPTY_CHARGE, open: true })}
                        >
                          <i className="bi bi-plus-lg me-1"></i> Add Charge
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={goToBillingPayment}
                          disabled={Number(billing.balance) <= 0}
                        >
                          <i className="bi bi-credit-card me-1"></i> Go to Billing / Take Payment
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* ---------------- ACTIONS (discharge / transfer) ---------------- */}
              {currentTab === "actions" && isActive && (
                <>
                  <div className="adm-subtabs" role="tablist">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={actionsSub === "discharge"}
                      className={`adm-subtab ${actionsSub === "discharge" ? "is-active" : ""}`}
                      onClick={() => setActionsSub("discharge")}
                    >
                      <i className="bi bi-door-open"></i> Discharge
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={actionsSub === "transfer"}
                      className={`adm-subtab ${actionsSub === "transfer" ? "is-active" : ""}`}
                      onClick={() => setActionsSub("transfer")}
                    >
                      <i className="bi bi-arrows-move"></i> Transfer Bed
                    </button>
                  </div>

                  {actionsSub === "discharge" && (
                    <>
                      {hasOutstandingBalance && (
                        <div
                          className="card"
                          style={{
                            marginBottom: "var(--space-4)",
                            borderColor: "var(--warning)",
                            background: "var(--warning-soft)",
                          }}
                        >
                          <div className="card-body text-warning">
                            <i className="bi bi-info-circle me-1"></i>
                            This admission has an outstanding balance of{" "}
                            <strong>KES {billing?.balance}</strong>. The patient can still be
                            discharged — the balance stays on their account and can be collected
                            later from Billing.
                          </div>
                        </div>
                      )}

                      <form onSubmit={handleDischarge}>
                        <div className="field">
                          <label className="field-label">Discharge Type</label>
                          <select
                            className="select"
                            value={dischargeType}
                            onChange={(e) => setDischargeType(e.target.value)}
                          >
                            <option value="NORMAL">Normal Discharge</option>
                            <option value="DAMA">Discharge Against Medical Advice</option>
                            <option value="REFERRED">Referred Out</option>
                            <option value="DECEASED">Deceased</option>
                            <option value="ABSCONDED">Absconded</option>
                          </select>
                        </div>
                        <div className="field">
                          <label className="field-label">Discharge Summary</label>
                          <textarea
                            className="textarea"
                            placeholder="Enter discharge summary"
                            value={dischargeSummary}
                            onChange={(e) => setDischargeSummary(e.target.value)}
                            required
                          />
                        </div>
                        <button
                          type="submit"
                          className="btn btn-danger"
                          disabled={discharging}
                        >
                          <i className="bi bi-door-open me-1"></i>
                          {discharging ? "Discharging..." : "Discharge Patient"}
                        </button>
                      </form>
                    </>
                  )}

                  {actionsSub === "transfer" && (
                    <form onSubmit={handleTransferBed}>
                      <div className="field-row">
                        <div className="field">
                          <label className="field-label">Ward</label>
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
                        <div className="field">
                          <label className="field-label">Bed</label>
                          <select
                            className="select"
                            value={transferBedId}
                            onChange={(e) => setTransferBedId(e.target.value)}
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
                        <div className="field">
                          <label className="field-label">Reason</label>
                          <input
                            type="text"
                            className="input"
                            placeholder="Reason for transfer"
                            value={transferReason}
                            onChange={(e) => setTransferReason(e.target.value)}
                          />
                        </div>
                      </div>
                      <button
                        type="submit"
                        className="btn btn-primary"
                        style={{ marginTop: "var(--space-3)" }}
                      >
                        <i className="bi bi-arrows-move me-1"></i> Transfer Bed
                      </button>
                    </form>
                  )}
                </>
              )}
            </div>
          </div>
        </section>
      </div>

      <PrescriptionModal
        mode="inpatient"
        show={medModal.open}
        admissionId={id}
        prescription={medModal.order}
        onClose={closeMedModal}
        onSaved={() => {
          loadAdmission();
          loadBilling();
        }}
      />

      {/* Edit amount modal (medication / lab / radiology / procedure / any invoice) */}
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
            <label className="field-label" htmlFor="adm_edit_desc">
              Description
            </label>
            <input
              id="adm_edit_desc"
              type="text"
              className="input"
              value={amountEdit.description}
              onChange={(e) => setAmountEdit((p) => ({ ...p, description: e.target.value }))}
            />
          </div>
        )}

        <div className={`field${amountEdit.kind === "med" ? " mb-0" : ""}`}>
          <label className="field-label" htmlFor="adm_edit_amount">
            {amountEdit.kind === "med" ? "Total per dose for this medication line (KES)" : "Amount (KES)"}
          </label>
          <input
            id="adm_edit_amount"
            type="number"
            min="0.01"
            step="0.01"
            className="input"
            value={amountEdit.amount}
            onChange={(e) => setAmountEdit((p) => ({ ...p, amount: e.target.value }))}
          />
          {amountEdit.kind === "med" && (
            <span className="field-hint">
              Total for the whole line (e.g. 6 tablets sold for 100), not per tablet. It is billed each time a
              dose is given.
            </span>
          )}
        </div>

        {amountEdit.kind !== "med" && (
          <div className="field mb-0">
            <label className="field-label" htmlFor="adm_edit_reason">
              Reason {REASON_REQUIRED.includes(amountEdit.kind) ? <span className="required">*</span> : "(optional)"}
            </label>
            <input
              id="adm_edit_reason"
              type="text"
              className="input"
              placeholder="e.g. Negotiated price"
              value={amountEdit.reason}
              onChange={(e) => setAmountEdit((p) => ({ ...p, reason: e.target.value }))}
            />
          </div>
        )}
      </Modal>

      {/* Add charge modal — any invoice, on this admission */}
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
          <label className="field-label" htmlFor="adm_charge_desc">
            Description <span className="required">*</span>
          </label>
          <input
            id="adm_charge_desc"
            type="text"
            className="input"
            placeholder="e.g., Dressing materials, Oxygen, Nursing care"
            value={chargeModal.description}
            onChange={(e) => setChargeModal((p) => ({ ...p, description: e.target.value }))}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="adm_charge_type">
            Charge type
          </label>
          <select
            id="adm_charge_type"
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
          <label className="field-label" htmlFor="adm_charge_amount">
            Amount (KES) <span className="required">*</span>
          </label>
          <input
            id="adm_charge_amount"
            type="number"
            min="0.01"
            step="0.01"
            className="input"
            value={chargeModal.amount}
            onChange={(e) => setChargeModal((p) => ({ ...p, amount: e.target.value }))}
          />
        </div>
        <div className="field mb-0">
          <label className="field-label" htmlFor="adm_charge_reason">
            Reason <span className="required">*</span>
          </label>
          <input
            id="adm_charge_reason"
            type="text"
            className="input"
            placeholder="Why is this charge being added?"
            value={chargeModal.reason}
            onChange={(e) => setChargeModal((p) => ({ ...p, reason: e.target.value }))}
          />
          <span className="field-hint">
            The charge is added to this admission's bill and recorded in the audit trail.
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
              disabled={saving || (deleteNeedsReason && !deleteModal.reason.trim())}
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
            {!deleteNeedsReason ? (
              <p className="text-sm text-muted">
                This also removes the {deleteKindLabel[deleteModal.target.kind]} it belongs to, so nothing is left
                behind.
              </p>
            ) : (
              <div className="field mb-0">
                <label className="field-label" htmlFor="adm_delete_reason">
                  Reason <span className="required">*</span>
                </label>
                <input
                  id="adm_delete_reason"
                  type="text"
                  className="input"
                  placeholder="Why is this charge being deleted?"
                  value={deleteModal.reason}
                  onChange={(e) => setDeleteModal((p) => ({ ...p, reason: e.target.value }))}
                />
              </div>
            )}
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