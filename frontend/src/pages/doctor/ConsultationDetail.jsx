import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useParams, useNavigate, useSearchParams, Link } from "react-router-dom";
import { toast } from "../../context/ToastContext";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import QRCode from "qrcode"; // npm i qrcode
import {
  getConsultation,
  saveConsultation,
  deleteConsultation,
  addDiagnosis,
  removeConsultationDiagnosis,
  setPrimaryDiagnosis,
  addConsultationProcedure,
  updateConsultationProcedure,
  deleteConsultationProcedure,
  deletePrescription,
  createLabOrder,
  deleteLabOrder,
  createRadiologyOrder,
  deleteRadiologyOrder,
  getRadiologyTestCatalog,
  getVisit,
  getPatient,
  getPatientBilling,
} from "../../services/api";
import LoadingSpinner from "../../components/LoadingSpinner";
import StatusBadge from "../../components/StatusBadge";
import ConfirmDialog from "../../components/ConfirmDialog";
import Modal from "../../components/Modal";
import PrescriptionModal from "../../components/PrescriptionModal";
import LabTestSearch from "../../components/LabTestSearch";
import DiagnosisSearch from "../../components/DiagnosisSearch";
import { formatCurrency, formatDate, formatDateTime, initials } from "../../utils/formatters";
import medicoreLogo from "../../assets/logo.png";
// To use a different image on the right, import it here, e.g.:
// import clinicLogo from "../../assets/clinic-logo.png";

// ---------------------------------------------------------------------------
// PDF — EDIT THESE: clinic details shown on the PDF header/footer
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
const PDF_LOGOS = {
  left: medicoreLogo,
  right: medicoreLogo, // e.g. clinicLogo
};

const PDF_NAVY = [31, 56, 100];
const PDF_GREY = [242, 242, 242];
const PDF_BORDER = [166, 166, 166];
const PDF_BLACK = [0, 0, 0];

// ---------------------------------------------------------------------------
// LAYOUT — same responsive layout as the Consultation form:
//   desktop: 4/8 column grid (patient sidebar + tabbed content)
//   tablet / phone (<= 992px): single column, the page scrolls naturally
// Tabs scroll sideways with a soft fade where more tabs are hidden.
// ---------------------------------------------------------------------------
const LAYOUT_CSS = `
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

/* Soft fade where more tabs are hidden */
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

/* Detail rows (sidebar) */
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
.ed-row__label { color: var(--text-muted, #6b7280); flex-shrink: 0; }
.ed-row__value { font-weight: 600; text-align: right; min-width: 0; overflow-wrap: anywhere; }

/* Billing rows */
.ed-scroll { max-height: 360px; overflow-y: auto; }
.ed-scroll.table-scroll { max-height: min(60vh, 520px); overflow: auto; }
.ed-bill { padding: 10px 0; border-bottom: 1px solid var(--border, #e5e7eb); font-size: 0.8125rem; }
.ed-bill:last-child { border-bottom: none; }
.ed-bill__top { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.ed-bill__sub { color: var(--text-muted, #6b7280); font-size: 0.75rem; margin-top: 2px; }

/* Clinical notes shown in read-only mode keep their bullet line breaks */
.ed-note { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }

.ed-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2, 0.5rem);
  flex-wrap: wrap;
  margin-bottom: var(--space-3, 0.75rem);
}

.ed-edit-banner {
  margin-bottom: var(--space-3, 12px);
  padding: 10px 14px;
  border-radius: var(--radius-md, 8px);
  background: var(--warning-soft, #fef3c7);
  border: 1px solid var(--warning, #f59e0b);
  font-size: 0.8125rem;
}

.ed-chip-btn {
  border: none;
  background: none;
  padding: 0 4px;
  cursor: pointer;
  color: inherit;
  opacity: 0.7;
}
.ed-chip-btn:hover { opacity: 1; }

@media (max-width: 992px) {
  .ed-side, .ed-main { grid-column: span 12; }
}

@media (max-width: 640px) {
  .ed-layout { gap: var(--space-4, 1rem); }
  .ed-tab { padding: 10px 12px; font-size: 0.8125rem; }
  .ed-row { font-size: 0.8125rem; }
  .ed-scroll.table-scroll { max-height: none; }
}
`;

// Clinical note fields. `bullet` fields behave like a bullet list in edit mode.
const NOTE_FIELDS = [
  { key: "chief_complaint", label: "Chief Complaint", rows: 2, placeholder: "Patient's main reason for visit..." },
  {
    key: "history_of_present_illness",
    label: "History of Present Illness",
    rows: 3,
    placeholder: "Detailed history of the current condition...",
  },
  {
    key: "physical_examination",
    label: "Physical Examination",
    rows: 4,
    bullet: true,
    placeholder: "Physical exam findings, one point per bullet...",
  },
  {
    key: "treatment_plan",
    label: "Treatment Plan",
    rows: 4,
    bullet: true,
    placeholder: "Treatment plan and recommendations, one point per bullet...",
  },
  { key: "clinical_notes", label: "Clinical Notes", rows: 2, placeholder: "Additional clinical notes..." },
];

const fieldsFrom = (cons) =>
  NOTE_FIELDS.reduce((acc, { key }) => {
    acc[key] = cons?.[key] || "";
    return acc;
  }, {});

const humanize = (value) => (value ? value.replace(/_/g, " ") : "—");

// ---------------------------------------------------------------------------
// BulletTextarea
// A textarea that works like a bullet list:
//   • starts with "• " when you click into an empty field
//   • Enter adds a new "• " line (Enter on an empty bullet ends the list)
//   • Backspace on an empty bullet removes it
//   • pasting several lines turns each line into a bullet
// The value stays plain text ("• item\n• item"), so saving keeps working
// with no backend changes.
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

// ---------------------------------------------------------------------------
// Patient detail helpers (used by the sidebar card and the PDF)
// ---------------------------------------------------------------------------
const GENDER_LABELS = { MALE: "Male", FEMALE: "Female", OTHER: "Other" };

const genderLabel = (g) => (g ? GENDER_LABELS[String(g).toUpperCase()] || humanize(String(g).toLowerCase()) : "");

// "34 yrs · Female" (either part may be missing)
const ageGenderText = (p) => {
  if (!p) return "—";
  const parts = [];
  if (p.age !== null && p.age !== undefined && p.age !== "") parts.push(`${p.age} yrs`);
  const g = genderLabel(p.gender);
  if (g) parts.push(g);
  return parts.length ? parts.join(" · ") : "—";
};

// "Jane Doe (Sister) · 0712 345 678"
const contactText = (name, relationship, phone) => {
  if (!name && !phone) return "";
  const who = [name, relationship ? `(${relationship})` : ""].filter(Boolean).join(" ");
  return [who, phone].filter(Boolean).join(" · ");
};

// "Penicillin (Severe), Latex (Mild)"
const allergiesText = (p) => {
  const list = p?.allergies || [];
  if (!list.length) return "None recorded";
  return list
    .map((a) => (a.severity ? `${a.substance} (${humanize(a.severity.toLowerCase())})` : a.substance))
    .join(", ");
};

// A prescription counts as "already billed" once pharmacy has dispensed it
// (or the API tells us it has an invoice). Anything else is prescribed but
// not yet billed, so billing shows it as a pending medicine charge.
const isRxBilled = (rx) => !!(rx.is_dispensed || rx.is_billed || rx.invoice);

// A medicine is "pending" only if no invoice on this visit already covers it.
// Matching order: (1) prescription flags, (2) an invoice that references the
// prescription id or names the medicine, (3) amount cover as a safety net, so
// a medicine invoice can never be counted twice.
const MEDICINE_TYPE = /medic|pharm|prescri|drug/i;
const sameId = (a, b) => a != null && b != null && String(a) === String(b);

const getUnbilledRx = (prescriptions = [], invoices = [], visitId) => {
  const visitInvoices = invoices.filter((b) => String(b.visit) === String(visitId));
  const medInvoices = visitInvoices.filter((b) =>
    MEDICINE_TYPE.test(`${b.source_type || ""} ${b.source_type_display || ""}`)
  );
  const candidates = prescriptions.filter((rx) => !rx.is_unavailable);

  const referencedByInvoice = (rx) =>
    visitInvoices.some(
      (b) =>
        sameId(b.prescription, rx.id) ||
        sameId(b.prescription_id, rx.id) ||
        sameId(b.source_id, rx.id) ||
        sameId(b.source_object_id, rx.id) ||
        sameId(b.object_id, rx.id) ||
        (medInvoices.includes(b) &&
          b.description &&
          rx.medicine_name &&
          b.description.toLowerCase().includes(rx.medicine_name.toLowerCase()))
    );

  const billed = candidates.filter((rx) => isRxBilled(rx) || referencedByInvoice(rx));
  const rest = candidates.filter((rx) => !billed.includes(rx));

  // Safety net: medicine invoice money not yet explained by a matched prescription
  let uncovered =
    medInvoices.reduce((s, b) => s + Number(b.amount || 0), 0) -
    billed.reduce((s, rx) => s + Number(rx.total_amount || 0), 0);

  return rest.filter((rx) => {
    const t = Number(rx.total_amount || 0);
    if (t > 0 && uncovered >= t - 0.01) {
      uncovered -= t;
      return false; // already covered by an invoice
    }
    return true;
  });
};

// Loads a logo asset and returns it as a PNG data URL, plus its
// natural aspect ratio, so it can be embedded in the PDF without distortion.
const loadLogoDataUrl = (src) =>
  new Promise((resolve) => {
    if (!src) {
      resolve(null);
      return;
    }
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
    img.src = src;
  });

// Generates a REAL, scannable QR code (PNG data URL) using the `qrcode` package.
// Returns null if generation fails so the PDF simply falls back to a date line.
const generateQrCodeDataUrl = async (text) => {
  try {
    return await QRCode.toDataURL(text, {
      errorCorrectionLevel: "M",
      margin: 1,
      width: 240,
      color: { dark: "#111827", light: "#ffffff" },
    });
  } catch (e) {
    console.warn("Could not generate QR code:", e);
    return null;
  }
};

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

  // ---- full-edit state (diagnoses / prescriptions / procedures / orders) ----
  const [busy, setBusy] = useState(false);
  const [confirmItem, setConfirmItem] = useState(null); // { title, message, onConfirm }

  // Patient record (phone, age, allergies, ...) + billing (sidebar card + printed PDF)
  const [patientId, setPatientId] = useState(null);
  const [patient, setPatient] = useState(null);
  const [billing, setBilling] = useState([]);
  const [billingScope, setBillingScope] = useState("all"); // "all" | "visit"

  const [showDxModal, setShowDxModal] = useState(false);
  const [selectedDx, setSelectedDx] = useState(null);
  const [dxKey, setDxKey] = useState(0);

  const [rxModal, setRxModal] = useState({ open: false, prescription: null });

  const [procModal, setProcModal] = useState({ open: false, procedure: null });
  const [procForm, setProcForm] = useState({ description: "", amount: "" });

  const [showLabModal, setShowLabModal] = useState(false);
  const [labTest, setLabTest] = useState("");
  const [labKey, setLabKey] = useState(0);

  const [showRadModal, setShowRadModal] = useState(false);
  const [radTest, setRadTest] = useState("");
  const [radiologyTests, setRadiologyTests] = useState([]);
  const [catalogsLoading, setCatalogsLoading] = useState(false);

  const updateTabFade = () => {
    const el = tabsRef.current;
    if (!el) return;
    setTabFade((prev) => {
      const next = {
        left: el.scrollLeft > 4,
        right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4,
      };
      return prev.left === next.left && prev.right === next.right ? prev : next;
    });
  };

  useEffect(() => {
    updateTabFade();
    window.addEventListener("resize", updateTabFade);
    return () => window.removeEventListener("resize", updateTabFade);
  }, [loading, consultation]);

  // Slide the active tab to the middle of the strip when it changes
  useEffect(() => {
    const strip = tabsRef.current;
    const active = strip?.querySelector(".ed-tab.is-active");
    if (!strip || !active) return;
    const left = active.offsetLeft - (strip.clientWidth - active.offsetWidth) / 2;
    strip.scrollTo({ left: Math.max(0, left), behavior: "smooth" });
  }, [activeTab, loading]);

  useEffect(() => {
    loadConsultation();
  }, [id]);

  // Radiology catalog is only needed once the doctor is editing
  useEffect(() => {
    if (!isEditing || radiologyTests.length > 0) return;
    const load = async () => {
      setCatalogsLoading(true);
      try {
        const resp = await getRadiologyTestCatalog();
        setRadiologyTests(resp?.results || resp || []);
      } catch (err) {
        toast.error(err.message || "Failed to load radiology tests");
      } finally {
        setCatalogsLoading(false);
      }
    };
    load();
  }, [isEditing]);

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

  // Loads the patient's record (phone, age, gender, national ID, allergies...).
  // Own try/catch: a failure here only shows a toast, the page keeps working.
  const loadPatient = async (pid) => {
    try {
      const data = await getPatient(pid);
      setPatient(data);
    } catch (err) {
      toast.error(err.message || "Failed to load patient details");
    }
  };

  // The consultation only knows its visit id, so look the visit up to get the
  // patient, then load that patient's record and billing together.
  const initBilling = async (cons) => {
    try {
      const visit = await getVisit(cons.visit);
      setPatientId(visit.patient);
      await Promise.all([loadPatient(visit.patient), loadBilling(visit.patient)]);
    } catch (err) {
      toast.error(err.message || "Failed to load patient details");
    }
  };

  const loadConsultation = async () => {
    setLoading(true);
    try {
      const data = await getConsultation(id);
      setConsultation(data);
      setForm(fieldsFrom(data));
      initBilling(data);
    } catch (err) {
      toast.error(err.message || "Failed to load consultation");
      navigate("/doctor/consultations");
    } finally {
      setLoading(false);
    }
  };

  // Re-fetches the consultation WITHOUT touching the notes form or showing the
  // full-page spinner, so unsaved note edits are never lost when the doctor
  // adds / removes a diagnosis, prescription, procedure or order.
  const refresh = async () => {
    try {
      const data = await getConsultation(id);
      setConsultation(data);
      // Procedures / lab / radiology changes create or cancel invoices
      if (patientId) loadBilling(patientId);
    } catch (err) {
      toast.error(err.message || "Failed to refresh consultation");
    }
  };

  // Runs one API action, toasts the result, then refreshes the lists.
  const run = async (fn, okMessage) => {
    setBusy(true);
    try {
      await fn();
      if (okMessage) toast.success(okMessage);
      await refresh();
      return true;
    } catch (err) {
      toast.error(err.message || "Action failed");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const askConfirm = (title, message, onConfirm) => setConfirmItem({ title, message, onConfirm });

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
      await saveConsultation(id, form);
      await refresh();
      setForm(form);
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

  // ---------------------------------------------------------------------
  // Diagnoses
  // ---------------------------------------------------------------------
  const closeDxModal = () => {
    setShowDxModal(false);
    setSelectedDx(null);
    setDxKey((k) => k + 1);
  };

  const handleAddDiagnosis = async () => {
    if (!selectedDx) return;
    const ok = await run(
      () =>
        addDiagnosis(id, {
          icd10_code: selectedDx.code,
          is_primary: (consultation.diagnoses?.length || 0) === 0,
        }),
      "Diagnosis added"
    );
    if (ok) closeDxModal();
  };

  const handleRemoveDiagnosis = (d) =>
    askConfirm("Remove diagnosis", `Remove ${d.code} - ${d.description} from this consultation?`, () =>
      run(() => removeConsultationDiagnosis(id, d.id), "Diagnosis removed")
    );

  const handleSetPrimary = (d) => run(() => setPrimaryDiagnosis(id, d.id), "Primary diagnosis updated");

  // ---------------------------------------------------------------------
  // Prescriptions (create / edit is handled by the shared PrescriptionModal)
  // ---------------------------------------------------------------------
  const handleDeletePrescription = (rx) =>
    askConfirm("Delete prescription", `Delete the prescription for ${rx.medicine_name}?`, () =>
      run(() => deletePrescription(rx.id), "Prescription deleted")
    );

  // ---------------------------------------------------------------------
  // Procedures
  // ---------------------------------------------------------------------
  const openProcModal = (procedure = null) => {
    setProcForm(
      procedure
        ? { description: procedure.description, amount: String(procedure.amount) }
        : { description: "", amount: "" }
    );
    setProcModal({ open: true, procedure });
  };

  const closeProcModal = () => {
    setProcModal({ open: false, procedure: null });
    setProcForm({ description: "", amount: "" });
  };

  const handleSaveProcedure = async () => {
    if (!procForm.description.trim() || !procForm.amount) {
      toast.error("Please fill in all required fields");
      return;
    }
    const payload = { description: procForm.description.trim(), amount: parseFloat(procForm.amount) };
    const editing = procModal.procedure;
    const ok = await run(
      () => (editing ? updateConsultationProcedure(id, editing.id, payload) : addConsultationProcedure(id, payload)),
      editing ? "Procedure updated" : "Procedure added and billed"
    );
    if (ok) closeProcModal();
  };

  const handleDeleteProcedure = (p) =>
    askConfirm(
      "Delete procedure",
      `Delete "${p.description}"? Its invoice will be cancelled (not possible if the patient has already paid towards it).`,
      () => run(() => deleteConsultationProcedure(id, p.id), "Procedure deleted")
    );

  // ---------------------------------------------------------------------
  // Lab & radiology orders
  // ---------------------------------------------------------------------
  const closeLabModal = () => {
    setShowLabModal(false);
    setLabTest("");
    setLabKey((k) => k + 1);
  };

  const handleAddLab = async () => {
    if (!labTest) {
      toast.error("Please select a test");
      return;
    }
    const ok = await run(() => createLabOrder({ consultation: id, test: labTest }), "Lab order created");
    if (ok) closeLabModal();
  };

  const handleDeleteLab = (o) =>
    askConfirm(
      "Remove lab order",
      `Remove the lab order "${o.test_name}"? Its invoice will be cancelled (not possible if already paid or resulted).`,
      () => run(() => deleteLabOrder(o.id), "Lab order removed")
    );

  const closeRadModal = () => {
    setShowRadModal(false);
    setRadTest("");
  };

  const handleAddRadiology = async () => {
    if (!radTest) {
      toast.error("Please select a test");
      return;
    }
    const ok = await run(() => createRadiologyOrder({ consultation: id, test: radTest }), "Radiology order created");
    if (ok) closeRadModal();
  };

  const handleDeleteRadiology = (o) =>
    askConfirm(
      "Remove radiology order",
      `Remove the radiology order "${o.test_name}"? Its invoice will be cancelled (not possible if already paid or reported).`,
      () => run(() => deleteRadiologyOrder(o.id), "Radiology order removed")
    );

  // ---------------------------------------------------------------------
  // PDF  (auto-fit: if the report is N pages (N >= 2), shrink it to N-1)
  // ---------------------------------------------------------------------
  const handleDownloadPdf = async () => {
    if (!consultation) return;
    setDownloading(true);
    try {
      // ---------- 1. Gather everything async ONCE ----------
      const [logoLeft, logoRight] = await Promise.all([
        loadLogoDataUrl(PDF_LOGOS.left),
        loadLogoDataUrl(PDF_LOGOS.right),
      ]);

      const refCode = consultation.id ? String(consultation.id).slice(0, 8).toUpperCase() : "N/A";
      const signedAt = consultation.completed_at || new Date().toISOString();

      // What the QR code contains. Swap this for a verification URL if you add
      // a public verify page, e.g. `${window.location.origin}/verify/consultation/${consultation.id}`
      const qrPayload = [
        "CONSULTATION",
        `REF:${refCode}`,
        `ID:${consultation.id || "N/A"}`,
        `PATIENT:${consultation.patient_name || "N/A"}`,
        `DOCTOR:${consultation.doctor_name || "N/A"}`,
        `DATE:${formatDate(signedAt)}`,
        `CLINIC:${CLINIC.footerName}`,
      ].join("|");
      const qrDataUrl = await generateQrCodeDataUrl(qrPayload);

      // Make sure we have the patient record; fetch it now if the page load missed it.
      let pt = patient;
      if (!pt && patientId) {
        try {
          pt = await getPatient(patientId);
        } catch (e) {
          console.warn("Could not load patient for PDF:", e);
        }
      }

      // Re-fetch billing so the PDF shows the latest charges; fall back to the loaded state.
      let invoices = billing;
      try {
        if (patientId) {
          const fresh = await getPatientBilling(patientId);
          invoices = fresh.invoices || billing;
        }
      } catch (e) {
        console.warn("Could not refresh billing for PDF:", e);
      }

      const nextOfKin = contactText(pt?.next_of_kin_name, pt?.next_of_kin_relationship, pt?.next_of_kin_phone);
      const guardian = contactText(pt?.guardian_name, pt?.guardian_relationship, pt?.guardian_phone);

      const visitInvoices = invoices.filter((b) => String(b.visit) === String(consultation.visit));
      // Only medicines that no invoice covers yet (prevents counting a medicine twice)
      const unbilledRx = getUnbilledRx(consultation.prescriptions, invoices, consultation.visit);

      const year = new Date().getFullYear();

      // ---------- 2. Render function (pure drawing, sync) ----------
      // s = 1 is the normal size. Smaller s = tighter spacing + smaller text.
      const render = (s) => {
        const f = s >= 1 ? 1 : 0.55 + 0.45 * s; // font scale (shrinks slower than spacing)
        const hs = s >= 1 ? 1 : 0.6 + 0.4 * s; // header scale
        const F = (n) => n * f; // font size
        const G = (n) => n * s; // vertical gap
        const pad = Math.max(0.7, 1.8 * s); // table cell padding

        const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
        const pageWidth = doc.internal.pageSize.getWidth(); // 210
        const pageHeight = doc.internal.pageSize.getHeight(); // 297
        const M = s >= 1 ? 12 : 8 + 4 * s; // page margin shrinks a little too
        const cw = pageWidth - M * 2; // content width
        const footerLineY = pageHeight - 14;
        const bottomLimit = pageHeight - 22; // content never runs into the footer
        const contY = s >= 1 ? 18 : 12 + 6 * s; // y after a page break

        let y = 0;
        const ensureSpace = (needed) => {
          if (y + needed > bottomLimit) {
            doc.addPage();
            y = contY;
          }
        };

        // ---- Header: logo at the far LEFT, logo at the far RIGHT,
        //      clinic details centred between them ----
        const LOGO_TOP = 9 * hs;
        const LOGO_MAX_H = 21 * hs;
        const LOGO_MAX_W = 34 * hs;

        const drawLogo = (logo, side) => {
          if (!logo?.dataUrl) return;
          let h = LOGO_MAX_H;
          let w = h * logo.ratio;
          if (w > LOGO_MAX_W) {
            w = LOGO_MAX_W;
            h = w / logo.ratio;
          }
          const x = side === "left" ? M : pageWidth - M - w;
          const yPos = LOGO_TOP + (LOGO_MAX_H - h) / 2; // vertically centre each logo
          doc.addImage(logo.dataUrl, "PNG", x, yPos, w, h);
        };

        drawLogo(logoLeft, "left");
        drawLogo(logoRight, "right");

        doc.setFont("helvetica", "bold");
        doc.setFontSize(F(18));
        doc.setTextColor(...PDF_NAVY);
        doc.text(CLINIC.name, pageWidth / 2, 16 * hs, { align: "center" });

        if (CLINIC.subtitle) {
          doc.setFont("helvetica", "bold");
          doc.setFontSize(F(9.5));
          doc.setTextColor(...PDF_NAVY);
          doc.text(CLINIC.subtitle, pageWidth / 2, 21.5 * hs, { align: "center" });
        }

        // Address and contact on separate lines so they never run under the logos
        doc.setFont("helvetica", "normal");
        doc.setFontSize(F(8));
        doc.setTextColor(...PDF_BLACK);
        doc.text(CLINIC.addressLine1, pageWidth / 2, 26 * hs, { align: "center" });
        doc.text(CLINIC.addressLine2, pageWidth / 2, 29.5 * hs, { align: "center" });

        if (CLINIC.motto) {
          doc.setFont("helvetica", "italic");
          doc.setFontSize(F(7.5));
          doc.setTextColor(110, 110, 110);
          doc.text(CLINIC.motto, pageWidth / 2, 33 * hs, { align: "center" });
        }

        doc.setDrawColor(...PDF_NAVY);
        doc.setLineWidth(0.6);
        doc.line(M, 35.5 * hs, pageWidth - M, 35.5 * hs);

        // ---- Title (generated date sits on the right of the title row) ----
        doc.setFont("helvetica", "bold");
        doc.setFontSize(F(10.5));
        doc.setTextColor(...PDF_NAVY);
        doc.text("CONSULTATION REPORT", pageWidth / 2, 42 * hs, { align: "center" });

        doc.setFont("helvetica", "normal");
        doc.setFontSize(F(7));
        doc.setTextColor(110, 110, 110);
        doc.text(
          `Generated ${new Date().toLocaleDateString("en-KE", { year: "numeric", month: "long", day: "numeric" })}`,
          pageWidth - M,
          42 * hs,
          { align: "right" }
        );

        // ---- Patient summary: bordered table with grey label cells ----
        const summaryBody = [
          ["Patient", consultation.patient_name || "—", "Hospital No.", pt?.hospital_number || "—"],
          ["Age / Gender", ageGenderText(pt), "Phone", pt?.phone || "—"],
          ["National ID", pt?.national_id || "—", "Address", pt?.address || "—"],
        ];
        if (nextOfKin || guardian) {
          summaryBody.push(["Next of Kin", nextOfKin || "—", "Guardian", guardian || "—"]);
        }
        summaryBody.push(
          ["Attending Doctor", consultation.doctor_name || "—", "Status", humanize(consultation.status)],
          [
            "Visit Reference",
            consultation.visit || "—",
            "Started",
            consultation.started_at ? formatDate(consultation.started_at) : "—",
          ],
          [
            "Allergies",
            allergiesText(pt),
            "Completed",
            consultation.completed_at ? formatDate(consultation.completed_at) : "—",
          ]
        );

        const labelW = 32;
        const valW = (cw - labelW * 2) / 2;
        autoTable(doc, {
          startY: 46 * hs,
          margin: { left: M, right: M },
          theme: "grid",
          body: summaryBody,
          styles: {
            font: "helvetica",
            fontSize: F(8),
            cellPadding: pad,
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
        y = doc.lastAutoTable.finalY + G(8);

        // ---- Section heading: bold navy title + thin rule ----
        const sectionHeading = (title) => {
          doc.setFont("helvetica", "bold");
          doc.setFontSize(F(9.5));
          doc.setTextColor(...PDF_NAVY);
          doc.text(title.toUpperCase(), M, y);
          doc.setDrawColor(...PDF_BORDER);
          doc.setLineWidth(0.2);
          doc.line(M, y + G(1.8), pageWidth - M, y + G(1.8));
        };

        const addSection = (title, content) => {
          ensureSpace(G(16));
          sectionHeading(title);
          y += G(6.5);

          doc.setFont("helvetica", "normal");
          doc.setFontSize(F(8.5));
          doc.setTextColor(...PDF_BLACK);
          const text = content && content.trim() ? content : "None recorded";
          const lines = doc.splitTextToSize(text, cw);
          const lineH = 4.2 * f;
          // Write the lines one by one so long notes flow across pages cleanly
          lines.forEach((line) => {
            ensureSpace(lineH + 2);
            doc.text(line, M, y);
            y += lineH;
          });
          y += G(6);
        };

        const tableBase = {
          theme: "grid",
          styles: {
            font: "helvetica",
            fontSize: F(8),
            cellPadding: pad,
            lineColor: [191, 191, 191],
            lineWidth: 0.2,
            textColor: PDF_BLACK,
            overflow: "linebreak",
          },
          headStyles: { fillColor: PDF_NAVY, textColor: [255, 255, 255], fontStyle: "bold", lineColor: PDF_NAVY },
        };

        const addTableSection = (title, head, body) => {
          ensureSpace(G(24));
          sectionHeading(title);
          y += G(4);
          autoTable(doc, {
            ...tableBase,
            startY: y,
            margin: { top: 14, left: M, right: M, bottom: 22 },
            head: [head],
            body,
            alternateRowStyles: { fillColor: PDF_GREY },
          });
          y = doc.lastAutoTable.finalY + G(8);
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

        // ---- Billing for this visit ----
        if (visitInvoices.length || unbilledRx.length) {
          const unbilledTotal = unbilledRx.reduce((sum, rx) => sum + Number(rx.total_amount || 0), 0);
          const billedTotal = visitInvoices.reduce((sum, b) => sum + Number(b.amount || 0), 0);
          const paidTotal = visitInvoices.reduce((sum, b) => sum + Number(b.amount_paid || 0), 0);
          const grandTotal = billedTotal + unbilledTotal;
          const outstanding = grandTotal - paidTotal;

          const billingBody = [
            ...visitInvoices.map((b) => [
              b.invoice_number || "—",
              b.source_type_display || humanize(b.source_type),
              b.description || "—",
              formatCurrency(b.amount),
              formatCurrency(b.amount_paid || 0),
              humanize(b.status),
            ]),
            ...unbilledRx.map((rx) => [
              "—",
              "Medicine",
              `${rx.medicine_name} - ${rx.dosage} (Qty ${rx.quantity})`,
              formatCurrency(rx.total_amount),
              formatCurrency(0),
              "Not yet billed",
            ]),
          ];

          ensureSpace(G(30));
          sectionHeading("Billing");
          y += G(4);
          autoTable(doc, {
            ...tableBase,
            startY: y,
            margin: { top: 14, left: M, right: M, bottom: 22 },
            head: [["Invoice", "Type", "Description", "Amount", "Paid", "Status"]],
            body: billingBody,
            foot: [
              [
                { content: "Total", colSpan: 3, styles: { halign: "right" } },
                formatCurrency(grandTotal),
                formatCurrency(paidTotal),
                "",
              ],
              [
                { content: "Outstanding balance", colSpan: 3, styles: { halign: "right" } },
                { content: formatCurrency(outstanding), colSpan: 3 },
              ],
            ],
            showFoot: "lastPage",
            footStyles: { fillColor: PDF_GREY, textColor: PDF_BLACK, fontStyle: "bold", lineColor: PDF_BORDER },
            alternateRowStyles: { fillColor: [250, 250, 250] },
            columnStyles: { 3: { halign: "right" }, 4: { halign: "right" } },
          });
          y = doc.lastAutoTable.finalY + G(4);

          if (unbilledTotal > 0) {
            doc.setFont("helvetica", "italic");
            doc.setFontSize(F(7));
            doc.setTextColor(110, 110, 110);
            doc.text(
              "Medicines marked 'Not yet billed' are estimates (unit price x quantity); pharmacy bills them when dispensed.",
              M,
              y
            );
            y += G(6);
          }
          y += G(4);
        }

        // ---- Doctor's signature, official stamp and date signed (offsets scale with s) ----
        ensureSpace(G(52) + 6);
        y += G(2);
        sectionHeading("Doctor Signature & Authorization");
        y += G(8);

        const gap = 6;
        const colW = (cw - gap * 2) / 3;
        const col2X = M + colW + gap;
        const col3X = col2X + colW + gap;
        const boxH = G(24);

        // Column 1: attending doctor + signature line
        doc.setFont("helvetica", "bold");
        doc.setFontSize(F(7.5));
        doc.setTextColor(100, 100, 100);
        doc.text("ATTENDING DOCTOR", M, y);

        doc.setFontSize(F(9));
        doc.setTextColor(...PDF_BLACK);
        doc.text(consultation.doctor_name || "Dr. —", M, y + G(6));

        doc.setFont("helvetica", "normal");
        doc.setFontSize(F(7.5));
        doc.setTextColor(100, 100, 100);
        doc.text("Medical Practitioner", M, y + G(10.5));

        doc.setDrawColor(...PDF_BLACK);
        doc.setLineWidth(0.25);
        doc.line(M, y + G(24), M + colW, y + G(24));
        doc.setFont("helvetica", "bold");
        doc.setFontSize(F(7.5));
        doc.setTextColor(...PDF_BLACK);
        doc.text("Doctor's Signature", M, y + G(28));

        // Column 2: official stamp box
        doc.setFont("helvetica", "bold");
        doc.setFontSize(F(7.5));
        doc.setTextColor(100, 100, 100);
        doc.text("OFFICIAL CLINIC STAMP", col2X, y);
        doc.setDrawColor(...PDF_BLACK);
        doc.setLineWidth(0.25);
        doc.rect(col2X, y + 3, colW, boxH);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(F(6.5));
        doc.setTextColor(120, 120, 120);
        doc.text("(Stamp here)", col2X + colW / 2, y + 3 + boxH / 2, { align: "center" });

        // Column 3: date & time signed
        doc.setFont("helvetica", "bold");
        doc.setFontSize(F(7.5));
        doc.setTextColor(100, 100, 100);
        doc.text("DATE & TIME SIGNED", col3X, y);

        doc.setFont("helvetica", "normal");
        doc.setFontSize(F(9));
        doc.setTextColor(...PDF_BLACK);
        doc.text(formatDate(signedAt), col3X, y + G(6));

        if (qrDataUrl) {
          // Verification QR code
          const qrSize = Math.max(16, G(24));
          doc.addImage(qrDataUrl, "PNG", col3X, y + G(9), qrSize, qrSize);
          doc.setFont("helvetica", "bold");
          doc.setFontSize(F(6.5));
          doc.setTextColor(...PDF_BLACK);
          doc.text("SCAN TO VERIFY", col3X + qrSize + 3, y + G(9) + qrSize / 2 - 1);
          doc.setFont("helvetica", "normal");
          doc.setFontSize(F(6.5));
          doc.setTextColor(100, 100, 100);
          doc.text(`Ref: ${refCode}`, col3X + qrSize + 3, y + G(9) + qrSize / 2 + 3);
        } else {
          // QR generation failed: fall back to a plain date line
          doc.setDrawColor(...PDF_BLACK);
          doc.setLineWidth(0.25);
          doc.line(col3X, y + G(24), col3X + colW, y + G(24));
          doc.setFont("helvetica", "bold");
          doc.setFontSize(F(7.5));
          doc.setTextColor(...PDF_BLACK);
          doc.text("Date", col3X, y + G(28));
        }

        // ---- FOOTER on every page (fixed size) ----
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

        return doc;
      };

      // ---------- 3. Auto-fit: N pages -> N-1 pages (minimum 1) ----------
      let best = render(1);
      const naturalPages = best.internal.getNumberOfPages();
      const targetPages = naturalPages >= 2 ? naturalPages - 1 : 1;

      if (naturalPages > targetPages) {
        let bestPages = naturalPages;
        // Try progressively tighter scales; stop at the first that hits the target
        for (let s = 0.95; s >= 0.4; s -= 0.05) {
          const candidate = render(s);
          const pages = candidate.internal.getNumberOfPages();
          if (pages < bestPages) {
            best = candidate;
            bestPages = pages;
          }
          if (pages <= targetPages) break;
        }
      }

      const safeName = (consultation.patient_name || "patient").replace(/[^a-z0-9]+/gi, "_");
      const dateStr = new Date().toISOString().slice(0, 10);
      best.save(`consultation_${safeName}_${dateStr}.pdf`);
    } catch (err) {
      console.error("PDF generation failed:", err);
      toast.error("Failed to generate PDF");
    } finally {
      setDownloading(false);
    }
  };

  if (loading) return <LoadingSpinner />;
  if (!consultation) return null;

  // ---- Tabs (with live counts, like the Consultation form) ----
  const diagnosesCount = consultation.diagnoses?.length || 0;
  const prescriptionsCount = consultation.prescriptions?.length || 0;
  const proceduresCount = consultation.procedures?.length || 0;
  const labCount = consultation.lab_orders?.length || 0;
  const radCount = consultation.radiology_orders?.length || 0;

  const tabs = [
    { id: "clinical", label: "Clinical Notes", icon: "bi-file-text", count: 0 },
    { id: "diagnoses", label: "Diagnoses", icon: "bi-clipboard-check", count: diagnosesCount },
    { id: "prescriptions", label: "Prescriptions", icon: "bi-capsule", count: prescriptionsCount },
    { id: "procedures", label: "Procedures", icon: "bi-heart-pulse", count: proceduresCount },
    { id: "orders", label: "Lab & Radiology", icon: "bi-list-ul", count: labCount + radCount },
  ];

  // ---- Billing figures (same maths as the Consultation page) ----
  const visitId = consultation.visit;

  // Medicines prescribed but NOT yet covered by any invoice (pharmacy hasn't
  // dispensed / billed them). Medicines marked "not in stock" are never billed,
  // so they are left out. A medicine that already has an invoice is excluded
  // here, so it is never counted twice (once as an invoice, once as pending).
  const pendingRx = getUnbilledRx(consultation.prescriptions, billing, visitId);
  const pendingRxTotal = pendingRx.reduce((sum, rx) => sum + Number(rx.total_amount || 0), 0);

  // Total of everything prescribed (billed or not)
  const prescribedTotal = (consultation.prescriptions || []).reduce(
    (sum, rx) => sum + Number(rx.total_amount || 0),
    0
  );

  // Respects the All / This visit toggle
  const shownBills =
    billingScope === "visit"
      ? billing.filter((b) => String(b.visit) === String(visitId))
      : billing;
  const billedTotal = shownBills.reduce((s, b) => s + Number(b.amount || 0), 0);
  const billPaid = shownBills.reduce((s, b) => s + Number(b.amount_paid || 0), 0);
  // Grand total includes medicines not yet billed
  const billTotal = billedTotal + pendingRxTotal;
  const billOutstanding = billTotal - billPaid;

  // ---- Patient detail values for the sidebar ----
  const sidebarNextOfKin = contactText(
    patient?.next_of_kin_name,
    patient?.next_of_kin_relationship,
    patient?.next_of_kin_phone
  );
  const sidebarGuardian = contactText(
    patient?.guardian_name,
    patient?.guardian_relationship,
    patient?.guardian_phone
  );

  const renderAddButton = (onClick, label) => (
    <button type="button" className="btn btn-primary btn-sm" onClick={onClick} disabled={busy}>
      <i className="bi bi-plus-lg me-1"></i> {label}
    </button>
  );

  return (
    <>
      <style>{LAYOUT_CSS}</style>

      <div className="page-header">
        <div>
          <div className="page-eyebrow">Doctor</div>
          <h1 className="page-title">Consultation Details</h1>
          <p className="page-subtitle">
            {consultation.patient_name} · {formatDate(consultation.started_at)}
            {patient && (
              <>
                {" · "}
                {ageGenderText(patient)}
                {patient.phone ? ` · ${patient.phone}` : ""}
              </>
            )}
          </p>
        </div>
        <div className="page-header__actions">
          <StatusBadge status={consultation.status} />
          {consultation.is_follow_up && (
            <span className="badge badge-success">Follow-up visit — no consultation fee</span>
          )}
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
                <i className="bi bi-file-earmark-pdf me-1"></i> PDF
              </>
            )}
          </button>
          {!isEditing ? (
            <>
              <button type="button" className="btn btn-primary" onClick={() => setEditMode(true)}>
                <i className="bi bi-pencil me-1"></i> Edit
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => setShowConfirm(true)}
                disabled={deleting}
              >
                <i className="bi bi-trash me-1"></i> Delete
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-secondary" onClick={handleCancelEdit} disabled={saving}>
                Cancel
              </button>
              <button type="button" className="btn btn-success" onClick={handleSave} disabled={saving || busy}>
                {saving ? (
                  <span className="spinner-border spinner-border-sm" />
                ) : (
                  <>
                    <i className="bi bi-save me-1"></i> Save Changes
                  </>
                )}
              </button>
            </>
          )}
         
        </div>
      </div>

      <div className="ed-layout">
        {/* ------------------------------------------------------------ */}
        {/* Sidebar                                                       */}
        {/* ------------------------------------------------------------ */}
        <aside className="ed-side">
          <div className="card">
            <div className="card-body">
              <div className="patient-header">
                <div className="avatar avatar-lg">{initials(consultation.patient_name) || "?"}</div>
                <div className="patient-header__meta">
                  <div className="patient-header__name">{consultation.patient_name}</div>
                  <div className="patient-header__sub">
                    <span className="patient-header__id">
                      <i className="bi bi-hash me-1"></i> {patient?.hospital_number || "—"}
                    </span>
                  </div>
                </div>
              </div>

              <div style={{ marginTop: "var(--space-3)" }}>
                <div className="ed-row">
                  <span className="ed-row__label">Status</span>
                  <span className="ed-row__value">
                    <StatusBadge status={consultation.status} />
                  </span>
                </div>
                <div className="ed-row">
                  <span className="ed-row__label">Age</span>
                  <span className="ed-row__value">
                    {patient?.age !== null && patient?.age !== undefined && patient?.age !== ""
                      ? `${patient.age} yrs`
                      : "—"}
                  </span>
                </div>
                <div className="ed-row">
                  <span className="ed-row__label">Gender</span>
                  <span className="ed-row__value">{genderLabel(patient?.gender) || "—"}</span>
                </div>
                <div className="ed-row">
                  <span className="ed-row__label">Phone</span>
                  <span className="ed-row__value">
                    {patient?.phone ? <a href={`tel:${patient.phone}`}>{patient.phone}</a> : "—"}
                  </span>
                </div>
                <div className="ed-row">
                  <span className="ed-row__label">National ID</span>
                  <span className="ed-row__value">{patient?.national_id || "—"}</span>
                </div>
                <div className="ed-row">
                  <span className="ed-row__label">Address</span>
                  <span className="ed-row__value">{patient?.address || "—"}</span>
                </div>
                {sidebarNextOfKin && (
                  <div className="ed-row">
                    <span className="ed-row__label">Next of Kin</span>
                    <span className="ed-row__value">{sidebarNextOfKin}</span>
                  </div>
                )}
                {sidebarGuardian && (
                  <div className="ed-row">
                    <span className="ed-row__label">Guardian</span>
                    <span className="ed-row__value">{sidebarGuardian}</span>
                  </div>
                )}
                <div className="ed-row">
                  <span className="ed-row__label">Doctor</span>
                  <span className="ed-row__value">{consultation.doctor_name || "—"}</span>
                </div>
                <div className="ed-row">
                  <span className="ed-row__label">Started</span>
                  <span className="ed-row__value">
                    {consultation.started_at ? formatDate(consultation.started_at) : "—"}
                  </span>
                </div>
                <div className="ed-row">
                  <span className="ed-row__label">Completed</span>
                  <span className="ed-row__value">
                    {consultation.completed_at ? formatDate(consultation.completed_at) : "—"}
                  </span>
                </div>
                {consultation.is_follow_up && (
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

          {patient?.allergies?.length > 0 && (
            <div className="card">
              <div className="card-header">
                <h5 className="card-title">
                  <i className="bi bi-exclamation-triangle me-1"></i> Allergies
                </h5>
              </div>
              <div className="card-body">
                {patient.allergies.map((a) => (
                  <div key={a.id} className="ed-row" title={a.reaction || ""}>
                    <span className="ed-row__label">{a.substance}</span>
                    <span className="ed-row__value">
                      {a.severity ? <StatusBadge status={a.severity} /> : "—"}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {consultation.vitals && (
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
                    <div className="vital-tile__value">{consultation.vitals.temperature_c || "—"}°C</div>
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

          {/* Patient billing — every charge on the account, with paid status,
              plus medicines that are prescribed but not yet billed */}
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
                <span className="ed-row__value">{formatCurrency(billedTotal)}</span>
              </div>
              {pendingRxTotal > 0 && (
                <div className="ed-row">
                  <span className="ed-row__label">Medicines (not yet billed)</span>
                  <span className="ed-row__value">{formatCurrency(pendingRxTotal)}</span>
                </div>
              )}
              {pendingRxTotal > 0 && (
                <div className="ed-row">
                  <span className="ed-row__label">Total (incl. medicines)</span>
                  <span className="ed-row__value">{formatCurrency(billTotal)}</span>
                </div>
              )}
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

              {shownBills.length === 0 && pendingRx.length === 0 ? (
                <div className="text-sm text-muted" style={{ marginTop: "var(--space-3)" }}>
                  No charges recorded{billingScope === "visit" ? " for this visit" : ""} yet.
                </div>
              ) : (
                <div className="ed-scroll" style={{ marginTop: "var(--space-3)" }}>
                  {/* Medicines prescribed but not yet billed by pharmacy */}
                  {pendingRx.map((rx) => (
                    <div key={`rx-${rx.id}`} className="ed-bill">
                      <div className="ed-bill__top">
                        <span>
                          <span className="tag">Medicine</span>{" "}
                          <span className="badge badge-primary">This visit</span>
                        </span>
                        <span className="badge badge-warning">Not yet billed</span>
                      </div>
                      <div className="ed-bill__top" style={{ marginTop: 4 }}>
                        <span>{rx.medicine_name}</span>
                        <strong>{formatCurrency(rx.total_amount)}</strong>
                      </div>
                      <div className="ed-bill__sub">
                        {rx.dosage}
                        {rx.frequency ? ` · ${rx.frequency}` : ""}
                        {rx.line_amount != null
                          ? ` · Qty ${rx.quantity} · custom price`
                          : ` · Qty ${rx.quantity} × ${formatCurrency(rx.unit_price)}`}
                      </div>
                    </div>
                  ))}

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

              {pendingRxTotal > 0 && (
                <div className="text-xs text-muted" style={{ marginTop: "var(--space-2)" }}>
                  Medicines are billed by pharmacy when dispensed. Amounts shown are estimates
                  (unit price × quantity, or the custom amount if one was set).
                </div>
              )}
            </div>
          </div>
        </aside>

        {/* ------------------------------------------------------------ */}
        {/* Main                                                          */}
        {/* ------------------------------------------------------------ */}
        <section className="ed-main">
          {isEditing && (
            <div className="ed-edit-banner">
              <i className="bi bi-info-circle me-1"></i>
              <strong>Editing the whole consultation.</strong> You can change the clinical notes and add, change or
              remove diagnoses, prescriptions, procedures and lab / radiology orders. Notes are saved when you click{" "}
              <strong>Save Changes</strong>; everything else is saved straight away.
            </div>
          )}

          <div className="card">
            <div
              ref={tabsRef}
              onScroll={updateTabFade}
              className={`ed-tabs${tabFade.left ? " fade-left" : ""}${tabFade.right ? " fade-right" : ""}`}
              role="tablist"
            >
              {tabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab.id}
                  className={`ed-tab ${activeTab === tab.id ? "is-active" : ""}`}
                  onClick={() => setActiveTab(tab.id)}
                >
                  <i className={`bi ${tab.icon}`}></i>
                  {tab.label}
                  {tab.count > 0 && <span className="ed-tab__count">{tab.count}</span>}
                </button>
              ))}
            </div>

            <div className="card-body">
              {/* ---------------- Clinical Notes ---------------- */}
              {activeTab === "clinical" && (
                <>
                  <div className="ed-section-head">
                    <h6 className="text-sm font-semibold" style={{ margin: 0 }}>
                      Clinical Notes
                    </h6>
                    {isEditing && (
                      <span className="badge badge-warning">
                        <span className="badge-dot"></span>
                        Editing Mode
                      </span>
                    )}
                  </div>

                  {NOTE_FIELDS.map((field, idx) => {
                    const isLast = idx === NOTE_FIELDS.length - 1;
                    return (
                      <div className={`field${isLast ? " mb-0" : ""}`} key={field.key}>
                        <label className="field-label" htmlFor={`detail_${field.key}`}>
                          {field.label}
                        </label>
                        {isEditing ? (
                          <>
                            {field.bullet ? (
                              <BulletTextarea
                                id={`detail_${field.key}`}
                                name={field.key}
                                rows={field.rows}
                                placeholder={field.placeholder}
                                value={form[field.key] || ""}
                                onChange={handleChange}
                              />
                            ) : (
                              <textarea
                                id={`detail_${field.key}`}
                                name={field.key}
                                className="textarea"
                                rows={field.rows}
                                placeholder={field.placeholder}
                                value={form[field.key] || ""}
                                onChange={handleChange}
                              />
                            )}
                            {field.bullet && <span className="field-hint">Press Enter for a new bullet point.</span>}
                          </>
                        ) : (
                          <p className="ed-note">
                            {consultation[field.key] || <span className="text-tertiary">— none recorded —</span>}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </>
              )}

              {/* ---------------- Diagnoses ---------------- */}
              {activeTab === "diagnoses" && (
                <>
                  <div className="ed-section-head">
                    <h6 className="text-sm font-semibold" style={{ margin: 0 }}>
                      Diagnoses
                    </h6>
                    {isEditing && renderAddButton(() => setShowDxModal(true), "Add Diagnosis")}
                  </div>

                  {diagnosesCount === 0 ? (
                    <div className="empty-state">
                      <div className="empty-state__icon">
                        <i className="bi bi-clipboard2-pulse" style={{ fontSize: "1.5rem" }}></i>
                      </div>
                      <h3 className="empty-state__title">No diagnoses recorded</h3>
                      <p className="empty-state__desc">
                        {isEditing ? "Use Add Diagnosis to record one." : "Diagnoses will appear here once added."}
                      </p>
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {consultation.diagnoses.map((d) => (
                        <div key={d.id} className={`diagnosis-chip ${d.is_primary ? "is-primary" : ""}`}>
                          <span className="diagnosis-chip__code">{d.code}</span>
                          <span>{d.description}</span>
                          {d.is_primary && <span className="badge badge-primary">Primary</span>}
                          {isEditing && (
                            <>
                              {!d.is_primary && (
                                <button
                                  type="button"
                                  className="ed-chip-btn"
                                  title="Make primary diagnosis"
                                  onClick={() => handleSetPrimary(d)}
                                  disabled={busy}
                                >
                                  <i className="bi bi-star"></i>
                                </button>
                              )}
                              <button
                                type="button"
                                className="ed-chip-btn"
                                title="Remove diagnosis"
                                onClick={() => handleRemoveDiagnosis(d)}
                                disabled={busy}
                              >
                                <i className="bi bi-x-lg"></i>
                              </button>
                            </>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}

              {/* ---------------- Prescriptions ---------------- */}
              {activeTab === "prescriptions" && (
                <>
                  <div className="ed-section-head">
                    <h6 className="text-sm font-semibold" style={{ margin: 0 }}>
                      Prescriptions
                    </h6>
                    {isEditing &&
                      renderAddButton(() => setRxModal({ open: true, prescription: null }), "Prescribe")}
                  </div>

                  {prescriptionsCount === 0 ? (
                    <div className="empty-state">
                      <div className="empty-state__icon">
                        <i className="bi bi-capsule" style={{ fontSize: "1.5rem" }}></i>
                      </div>
                      <h3 className="empty-state__title">No prescriptions</h3>
                      <p className="empty-state__desc">
                        {isEditing ? "Use Prescribe to add one." : "Prescriptions will appear here once added."}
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
                            {isEditing && <th className="cell-actions"></th>}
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
                              <td>{formatCurrency(rx.unit_price)}</td>
                              <td>
                                <strong>{formatCurrency(rx.total_amount)}</strong>
                                {rx.line_amount != null && (
                                  <span className="badge badge-warning" style={{ marginLeft: 6 }}>
                                    Custom
                                  </span>
                                )}
                              </td>
                              <td>
                                <StatusBadge status={rx.is_dispensed ? "DISPENSED" : "PENDING"} />
                              </td>
                              {isEditing && (
                                <td className="cell-actions">
                                  <div className="flex gap-1 justify-end">
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-sm"
                                      onClick={() => setRxModal({ open: true, prescription: rx })}
                                      disabled={rx.is_locked || busy}
                                      title={
                                        rx.is_locked
                                          ? "Pharmacy has already processed this prescription"
                                          : "Edit prescription"
                                      }
                                    >
                                      <i className="bi bi-pencil"></i>
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-danger btn-sm"
                                      onClick={() => handleDeletePrescription(rx)}
                                      disabled={rx.is_locked || busy}
                                      title={
                                        rx.is_locked
                                          ? "Pharmacy has already processed this prescription"
                                          : "Delete prescription"
                                      }
                                    >
                                      <i className="bi bi-trash"></i>
                                    </button>
                                  </div>
                                </td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                        <tfoot>
                          <tr>
                            <td colSpan={6} style={{ textAlign: "right" }}>
                              <strong>Total prescribed</strong>
                            </td>
                            <td colSpan={isEditing ? 3 : 2}>
                              <strong>{formatCurrency(prescribedTotal)}</strong>
                            </td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  )}
                </>
              )}

              {/* ---------------- Procedures ---------------- */}
              {activeTab === "procedures" && (
                <>
                  <div className="ed-section-head">
                    <h6 className="text-sm font-semibold" style={{ margin: 0 }}>
                      Procedures Performed
                    </h6>
                    {isEditing && renderAddButton(() => openProcModal(), "Add Procedure")}
                  </div>

                  {proceduresCount === 0 ? (
                    <div className="empty-state">
                      <div className="empty-state__icon">
                        <i className="bi bi-heart-pulse" style={{ fontSize: "1.5rem" }}></i>
                      </div>
                      <h3 className="empty-state__title">No procedures recorded</h3>
                      <p className="empty-state__desc">
                        Procedures performed during this consultation will appear here.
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
                            {isEditing && <th className="cell-actions"></th>}
                          </tr>
                        </thead>
                        <tbody>
                          {consultation.procedures.map((p) => (
                            <tr key={p.id}>
                              <td className="cell-primary">{p.description}</td>
                              <td>KES {p.amount}</td>
                              <td>{p.performed_by_name || "—"}</td>
                              <td>{p.performed_at ? formatDateTime(p.performed_at) : "—"}</td>
                              {isEditing && (
                                <td className="cell-actions">
                                  <div className="flex gap-1 justify-end">
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-sm"
                                      onClick={() => openProcModal(p)}
                                      disabled={busy}
                                      title="Edit procedure"
                                    >
                                      <i className="bi bi-pencil"></i>
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-danger btn-sm"
                                      onClick={() => handleDeleteProcedure(p)}
                                      disabled={busy}
                                      title="Delete procedure"
                                    >
                                      <i className="bi bi-trash"></i>
                                    </button>
                                  </div>
                                </td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}

              {/* ---------------- Lab & Radiology ---------------- */}
              {activeTab === "orders" && (
                <div className="grid-2">
                  <div className="card" style={{ marginBottom: 0 }}>
                    <div className="card-header">
                      <h6 className="mb-0">Lab Orders</h6>
                      {isEditing && renderAddButton(() => setShowLabModal(true), "Order Lab")}
                    </div>
                    <div className="card-body p-0">
                      {labCount === 0 ? (
                        <div className="empty-state" style={{ padding: "var(--space-4)" }}>
                          <div className="empty-state__icon">
                            <i className="bi bi-list-ul"></i>
                          </div>
                          <h3 className="empty-state__title">No lab orders</h3>
                          <p className="empty-state__desc">Lab orders will appear here once added.</p>
                        </div>
                      ) : (
                        <div className="table-scroll ed-scroll">
                          <table className="data-table">
                            <thead>
                              <tr>
                                <th>Test</th>
                                <th>Amount</th>
                                <th>Status</th>
                                {isEditing && <th className="cell-actions"></th>}
                              </tr>
                            </thead>
                            <tbody>
                              {consultation.lab_orders.map((o) => (
                                <tr key={o.id}>
                                  <td className="cell-primary">{o.test_name}</td>
                                  <td>{formatCurrency(o.amount)}</td>
                                  <td>
                                    <StatusBadge status={o.status} />
                                  </td>
                                  {isEditing && (
                                    <td className="cell-actions">
                                      <button
                                        type="button"
                                        className="btn btn-danger btn-sm"
                                        onClick={() => handleDeleteLab(o)}
                                        disabled={busy || !!o.result}
                                        title={o.result ? "Already resulted — cannot be removed" : "Remove lab order"}
                                      >
                                        <i className="bi bi-trash"></i>
                                      </button>
                                    </td>
                                  )}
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
                      {isEditing && renderAddButton(() => setShowRadModal(true), "Order Radiology")}
                    </div>
                    <div className="card-body p-0">
                      {radCount === 0 ? (
                        <div className="empty-state" style={{ padding: "var(--space-4)" }}>
                          <div className="empty-state__icon">
                            <i className="bi bi-list-ul"></i>
                          </div>
                          <h3 className="empty-state__title">No radiology orders</h3>
                          <p className="empty-state__desc">Radiology orders will appear here once added.</p>
                        </div>
                      ) : (
                        <div className="table-scroll ed-scroll">
                          <table className="data-table">
                            <thead>
                              <tr>
                                <th>Test</th>
                                <th>Amount</th>
                                <th>Status</th>
                                {isEditing && <th className="cell-actions"></th>}
                              </tr>
                            </thead>
                            <tbody>
                              {consultation.radiology_orders.map((o) => (
                                <tr key={o.id}>
                                  <td className="cell-primary">{o.test_name}</td>
                                  <td>{formatCurrency(o.amount)}</td>
                                  <td>
                                    <StatusBadge status={o.status} />
                                  </td>
                                  {isEditing && (
                                    <td className="cell-actions">
                                      <button
                                        type="button"
                                        className="btn btn-danger btn-sm"
                                        onClick={() => handleDeleteRadiology(o)}
                                        disabled={busy || !!o.result}
                                        title={
                                          o.result ? "Already reported — cannot be removed" : "Remove radiology order"
                                        }
                                      >
                                        <i className="bi bi-trash"></i>
                                      </button>
                                    </td>
                                  )}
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
            </div>
          </div>
        </section>
      </div>

      {/* ------------------------------------------------------------------ */}
      {/* Modals (only reachable in edit mode)                                */}
      {/* ------------------------------------------------------------------ */}

      {/* Add diagnosis */}
      <Modal
        show={showDxModal}
        onClose={closeDxModal}
        title="Add Diagnosis"
        size="lg"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={closeDxModal}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleAddDiagnosis}
              disabled={!selectedDx || busy}
            >
              {busy ? <span className="spinner-border spinner-border-sm" /> : "Add Diagnosis"}
            </button>
          </>
        }
      >
        <div style={{ minHeight: 420 }}>
          <DiagnosisSearch
            key={dxKey}
            required
            id="detail_diagnosis_search"
            label="ICD-10 Diagnosis"
            excludeCodes={consultation.diagnoses?.map((d) => d.code)}
            onSelect={setSelectedDx}
            onClear={() => setSelectedDx(null)}
          />
        </div>
      </Modal>

      {/* Create / edit prescription — shared component */}
      <PrescriptionModal
        show={rxModal.open}
        consultationId={consultation.id}
        prescription={rxModal.prescription}
        onClose={() => setRxModal({ open: false, prescription: null })}
        onSaved={refresh}
      />

      {/* Add / edit procedure */}
      <Modal
        show={procModal.open}
        onClose={closeProcModal}
        title={procModal.procedure ? "Edit Procedure" : "Add & Bill Procedure"}
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={closeProcModal}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleSaveProcedure}
              disabled={busy || !procForm.description || !procForm.amount}
            >
              {busy ? (
                <span className="spinner-border spinner-border-sm" />
              ) : procModal.procedure ? (
                "Save Procedure"
              ) : (
                "Add & Bill Procedure"
              )}
            </button>
          </>
        }
      >
        <div className="field">
          <label className="field-label" htmlFor="detail_proc_description">
            Description <span className="required">*</span>
          </label>
          <input
            id="detail_proc_description"
            type="text"
            className="input"
            placeholder="e.g., Wound suturing, ECG, Nebulization"
            value={procForm.description}
            onChange={(e) => setProcForm((prev) => ({ ...prev, description: e.target.value }))}
          />
        </div>
        <div className="field mb-0">
          <label className="field-label" htmlFor="detail_proc_amount">
            Amount (KES) <span className="required">*</span>
          </label>
          <input
            id="detail_proc_amount"
            type="number"
            className="input"
            placeholder="e.g., 1500"
            value={procForm.amount}
            onChange={(e) => setProcForm((prev) => ({ ...prev, amount: e.target.value }))}
          />
          {procModal.procedure && (
            <span className="field-hint">
              Changing the amount updates the procedure's invoice. It can't go below what the patient has already paid.
            </span>
          )}
        </div>
      </Modal>

      {/* Order lab test */}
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
              onClick={handleAddLab}
              disabled={busy || !labTest}
            >
              {busy ? <span className="spinner-border spinner-border-sm" /> : "Order Lab Test"}
            </button>
          </>
        }
      >
        <div style={{ minHeight: 420 }}>
          <LabTestSearch
            key={labKey}
            required
            id="detail_lab_test_search"
            label="Lab Test"
            onSelect={(t) => setLabTest(t.id)}
            onClear={() => setLabTest("")}
          />
        </div>
      </Modal>

      {/* Order radiology test */}
      <Modal
        show={showRadModal}
        onClose={closeRadModal}
        title="Order Radiology Test"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={closeRadModal}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleAddRadiology}
              disabled={busy || !radTest}
            >
              {busy ? <span className="spinner-border spinner-border-sm" /> : "Order Radiology"}
            </button>
          </>
        }
      >
        <div className="field mb-0">
          <label className="field-label" htmlFor="detail_radiology_test">
            Select Radiology Test
          </label>
          <select
            id="detail_radiology_test"
            className="select"
            value={radTest}
            onChange={(e) => setRadTest(e.target.value)}
            disabled={catalogsLoading}
          >
            <option value="">{catalogsLoading ? "Loading tests..." : "Choose a test..."}</option>
            {radiologyTests.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
                {t.price != null ? ` — KES ${t.price}` : ""}
              </option>
            ))}
          </select>
        </div>
      </Modal>

      {/* Generic confirm for removing diagnoses / prescriptions / procedures / orders */}
      <ConfirmDialog
        show={!!confirmItem}
        onClose={() => setConfirmItem(null)}
        onConfirm={async () => {
          const item = confirmItem;
          setConfirmItem(null);
          if (item) await item.onConfirm();
        }}
        title={confirmItem?.title || ""}
        message={confirmItem?.message || ""}
        variant="danger"
      />

      <ConfirmDialog
        show={showConfirm}
        onClose={() => setShowConfirm(false)}
        onConfirm={confirmDelete}
        title="Delete Consultation"
        message={`Are you sure you want to delete the consultation record for ${consultation.patient_name}? This action cannot be undone.`}
        variant="danger"
      />
    </>
  );
}