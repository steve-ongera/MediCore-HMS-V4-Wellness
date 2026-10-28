import { useEffect, useState } from "react";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import * as XLSX from "xlsx";
import { toast } from "../../context/ToastContext";
import {
  getMedicines,
  getSuppliers,
  getMedicineBatches,
  createMedicine,
  updateMedicine,
  createSupplier,
  createMedicineBatch,
  updateMedicineBatch,
  getLowStockMedicines,
} from "../../services/api";
import DataTable from "../../components/DataTable";
import SearchBar from "../../components/SearchBar";
import StatusBadge from "../../components/StatusBadge";
import Modal from "../../components/Modal";
import LoadingSpinner from "../../components/LoadingSpinner";
import Pagination from "../../components/Pagination";
import { formatCurrency, formatDate, formatDateTime } from "../../utils/formatters";
import medicoreLogo from "../../assets/logo.png";

const PAGE_SIZE = 20;

const UNITS = ["tablet", "capsule", "syrup", "injection", "cream", "drops"];

// Add Medicine form. Stock fields (add_stock, supplier, batch_number, quantity,
// expiry_date) are UI-only: the medicine payload is built explicitly on submit.
const EMPTY_MEDICINE_FORM = {
  name: "",
  generic_name: "",
  category: "",
  unit: "tablet",
  unit_price: "",
  reorder_level: 20,
  add_stock: true,
  supplier: "",
  batch_number: "",
  quantity: "",
  expiry_date: "",
};

const EMPTY_BATCH_FORM = {
  supplier: "",
  batch_number: "",
  quantity_received: "",
  expiry_date: "",
};

const EMPTY_EDIT_MEDICINE = {
  name: "",
  generic_name: "",
  category: "",
  unit: "tablet",
  unit_price: "",
  reorder_level: 20,
};

/* ---------------------------------------------------------------------------
 * Export config (PDF format matches the Emergency Visit report)
 * ------------------------------------------------------------------------- */
const CLINIC = {
  name: "WELLNESS MEDICAL CLINIC",
  addressLine1: "P.O BOX 80700, MOMBASA",
  addressLine2: "Tel:+254 712 109 615  |  Email: gordon21owens@yahoo.com",
  motto: "YOUR HEALTH, OUR PRIORITY",
  footerName: "Wellness Medical Clinic",
  poweredBy: "Powered by Medicore (www.medicore.com)",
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

const stockOf = (m) => Number(m.current_stock) || 0;

// Fetch every medicine in the system (loops through all pages).
const fetchAllMedicines = async () => {
  const pageSize = 200;
  let page = 1;
  let all = [];
  while (true) {
    const data = await getMedicines({ page, page_size: pageSize });
    const results = data.results || data || [];
    all = all.concat(results);
    const total = data.count ?? results.length;
    if (all.length >= total || results.length === 0) break;
    page += 1;
  }
  return all.sort((a, b) => (a.name || "").localeCompare(b.name || ""));
};

const exportMedicinesExcel = (medicines) => {
  const rows = medicines.map((m, i) => ({
    "#": i + 1,
    "Medicine Name": m.name || "",
    "Generic Name": m.generic_name || "",
    Category: m.category || "",
    Unit: m.unit || "",
    "Stock Available": stockOf(m),
    "Reorder Level": m.reorder_level ?? "",
    "Unit Price (KES)": Number(m.unit_price) || 0,
    Status: m.is_low_stock ? "Low Stock" : "In Stock",
  }));

  const ws = XLSX.utils.json_to_sheet(rows);
  ws["!cols"] = [
    { wch: 5 },
    { wch: 32 },
    { wch: 28 },
    { wch: 20 },
    { wch: 12 },
    { wch: 16 },
    { wch: 14 },
    { wch: 16 },
    { wch: 12 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Medicines");
  XLSX.writeFile(wb, `Medicine_Inventory_${new Date().toISOString().slice(0, 10)}.xlsx`);
};

const exportMedicinesPdf = async (medicines) => {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 12;
  const year = new Date().getFullYear();
  const footerLineY = pageHeight - 15;

  const base64Logo = await getImageBase64(medicoreLogo);

  const drawHeader = () => {
    if (base64Logo) {
      try {
        const props = doc.getImageProperties(base64Logo);
        const ratio = props.width / props.height || 1;
        const maxH = 14;
        const maxW = 30;
        let drawW = maxH * ratio;
        let drawH = maxH;
        if (drawW > maxW) {
          drawW = maxW;
          drawH = drawW / ratio;
        }
        doc.addImage(base64Logo, "PNG", marginX, 6 + (maxH - drawH) / 2, drawW, drawH);
      } catch (e) {
        console.warn("Could not render logo in PDF:", e);
      }
    }

    doc.setFont("helvetica", "bold");
    doc.setFontSize(15);
    doc.setTextColor(...RC_NAVY);
    doc.text(CLINIC.name, pageWidth / 2, 12, { align: "center" });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    doc.setTextColor(...RC_BLACK);
    doc.text(CLINIC.addressLine1, pageWidth / 2, 16.5, { align: "center" });
    doc.text(CLINIC.addressLine2, pageWidth / 2, 19.5, { align: "center" });

    doc.setFont("helvetica", "italic");
    doc.setFontSize(7);
    doc.setTextColor(110, 110, 110);
    doc.text(CLINIC.motto, pageWidth / 2, 22.8, { align: "center" });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(6);
    doc.text(`Generated ${formatDateTime(new Date())}`, pageWidth - marginX, 8.5, { align: "right" });

    doc.setDrawColor(...RC_NAVY);
    doc.setLineWidth(0.6);
    doc.line(marginX, 25.5, pageWidth - marginX, 25.5);
  };

  drawHeader();

  doc.setFont("helvetica", "bold");
  doc.setFontSize(10.5);
  doc.setTextColor(...RC_NAVY);
  doc.text("MEDICINE INVENTORY REPORT", pageWidth / 2, 31, { align: "center" });

  const lowCount = medicines.filter((m) => m.is_low_stock).length;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(...RC_BLACK);
  doc.text(`Total Medicines: ${medicines.length}`, marginX, 36.5);
  doc.text(`Low Stock: ${lowCount}`, pageWidth - marginX, 36.5, { align: "right" });

  autoTable(doc, {
    startY: 40,
    margin: { top: 30, left: marginX, right: marginX, bottom: 24 },
    head: [["#", "Medicine", "Category", "Unit", "Stock", "Price (KES)"]],
    body: medicines.map((m, i) => [
      i + 1,
      m.generic_name ? `${m.name}\n${m.generic_name}` : m.name || "-",
      m.category || "—",
      m.unit ? m.unit.charAt(0).toUpperCase() + m.unit.slice(1) : "—",
      stockOf(m),
      formatCurrency(m.unit_price),
    ]),
    theme: "grid",
    styles: {
      font: "helvetica",
      fontSize: 7.5,
      cellPadding: 1.3,
      lineColor: RC_BORDER,
      lineWidth: 0.2,
      textColor: RC_BLACK,
      overflow: "linebreak",
      valign: "middle",
    },
    headStyles: { fillColor: RC_NAVY, textColor: [255, 255, 255], fontStyle: "bold", lineColor: RC_NAVY },
    alternateRowStyles: { fillColor: RC_GREY },
    columnStyles: {
      0: { cellWidth: 10, halign: "center" },
      4: { halign: "right", fontStyle: "bold" },
      5: { halign: "right" },
    },
    didParseCell: (data) => {
      if (data.section === "body" && data.column.index === 4) {
        const m = medicines[data.row.index];
        if (m?.is_low_stock) data.cell.styles.textColor = [185, 28, 28];
      }
    },
    didDrawPage: (data) => {
      if (data.pageNumber > 1) drawHeader();
    },
  });

  let y = doc.lastAutoTable.finalY + 8;
  const blockHeight = 42;
  if (y + blockHeight > footerLineY - 2) {
    doc.addPage();
    drawHeader();
    y = 34;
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

  doc.setFontSize(6.5);
  doc.setTextColor(110, 110, 110);
  doc.text("This report reflects pharmacy stock at the time of generation.", pageWidth - marginX, y + 4, {
    align: "right",
  });

  const sigY = y + stampSize + 6;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7);
  doc.setTextColor(...RC_BLACK);
  doc.text("Pharmacist Signature:", marginX, sigY);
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

    doc.setFont("helvetica", "italic");
    doc.setFontSize(5.5);
    doc.setTextColor(90, 90, 90);
    doc.text(CLINIC.poweredBy, pageWidth - marginX, footerLineY + 4, { align: "right" });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(5.2);
    doc.text("This is an official medical record. Duplication is prohibited.", marginX, footerLineY + 7.5);
    if (totalPages > 1) {
      doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, footerLineY + 7.5, { align: "right" });
    }
  }

  doc.save(`Medicine_Inventory_${new Date().toISOString().slice(0, 10)}.pdf`);
};

/* ---------------------------------------------------------------------------
 * Small inline form to add a supplier without leaving the current modal
 * ------------------------------------------------------------------------- */
function SupplierQuickAdd({ onCreated }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (!name.trim()) {
      toast.error("Supplier name is required");
      return;
    }
    setSaving(true);
    try {
      const created = await createSupplier({ name: name.trim(), phone: phone.trim(), email: "", address: "" });
      toast.success("Supplier added");
      setName("");
      setPhone("");
      setOpen(false);
      await onCreated(created);
    } catch (err) {
      toast.error(err.message || "Failed to add supplier");
    } finally {
      setSaving(false);
    }
  };

  if (!open) {
    return (
      <button type="button" className="btn btn-link btn-sm p-0 mb-3" onClick={() => setOpen(true)}>
        <i className="bi bi-plus-lg me-1"></i> New supplier
      </button>
    );
  }

  return (
    <div className="row mb-3">
      <div className="col-md-5">
        <input
          type="text"
          className="input"
          placeholder="Supplier name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="col-md-4">
        <input
          type="tel"
          className="input"
          placeholder="Phone (optional)"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
        />
      </div>
      <div className="col-md-3 d-flex gap-1">
        <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={saving}>
          {saving ? <span className="spinner-border spinner-border-sm" /> : "Save"}
        </button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpen(false)} disabled={saving}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------------
 * Inventory page: one medicine list, with stock/batches handled per medicine
 * ------------------------------------------------------------------------- */
export default function Inventory() {
  const [medicines, setMedicines] = useState([]);
  const [medPage, setMedPage] = useState(1);
  const [medTotal, setMedTotal] = useState(0);
  const [medSearch, setMedSearch] = useState("");

  const [suppliers, setSuppliers] = useState([]);
  const [counts, setCounts] = useState({ medicines: 0, lowStock: 0, suppliers: 0 });

  const [loading, setLoading] = useState(true);
  const [tableLoading, setTableLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [exporting, setExporting] = useState(""); // "", "pdf" or "excel"

  // Add medicine (+ optional first batch)
  const [showMedicineModal, setShowMedicineModal] = useState(false);
  const [medicineForm, setMedicineForm] = useState(EMPTY_MEDICINE_FORM);

  // Edit medicine
  const [showEditMedicineModal, setShowEditMedicineModal] = useState(false);
  const [editingMedicineId, setEditingMedicineId] = useState(null);
  const [editMedicineForm, setEditMedicineForm] = useState(EMPTY_EDIT_MEDICINE);

  // Add batch to an existing medicine
  const [batchMedicine, setBatchMedicine] = useState(null); // {id, name}
  const [batchForm, setBatchForm] = useState(EMPTY_BATCH_FORM);

  // View a medicine's batches
  const [batchesMedicine, setBatchesMedicine] = useState(null); // {id, name}
  const [medBatches, setMedBatches] = useState([]);
  const [medBatchesLoading, setMedBatchesLoading] = useState(false);

  // Update stock on one batch
  const [showEditBatchModal, setShowEditBatchModal] = useState(false);
  const [editingBatchId, setEditingBatchId] = useState(null);
  const [editBatchForm, setEditBatchForm] = useState({
    medicine_name: "",
    batch_number: "",
    quantity_remaining: "",
    expiry_date: "",
  });

  /* ------------------------------ loaders ------------------------------ */
  const loadCounts = async () => {
    const [medCountRes, supCountRes, low] = await Promise.all([
      getMedicines({ page: 1, page_size: 1 }),
      getSuppliers({ page: 1, page_size: 1 }),
      getLowStockMedicines(),
    ]);
    setCounts({
      medicines: medCountRes.count ?? 0,
      suppliers: supCountRes.count ?? 0,
      lowStock: (low || []).length,
    });
  };

  const loadMedicines = async (page = medPage) => {
    setTableLoading(true);
    try {
      const params = { page, page_size: PAGE_SIZE };
      if (medSearch) params.search = medSearch;
      const data = await getMedicines(params);
      setMedicines(data.results || []);
      setMedTotal(data.count ?? (data.results || []).length);
    } finally {
      setTableLoading(false);
    }
  };

  const loadSuppliers = async () => {
    const data = await getSuppliers({ page: 1, page_size: 500 });
    setSuppliers(data.results || data || []);
  };

  const loadMedBatches = async (med) => {
    setMedBatchesLoading(true);
    try {
      const data = await getMedicineBatches({ search: med.name, page: 1, page_size: 200 });
      const all = data.results || [];
      setMedBatches(all.filter((b) => b.medicine === med.id));
    } catch (err) {
      toast.error(err.message || "Failed to load batches");
    } finally {
      setMedBatchesLoading(false);
    }
  };

  const refreshAll = async () => {
    await Promise.all([loadMedicines(medPage), loadCounts()]);
  };

  useEffect(() => {
    (async () => {
      setLoading(true);
      try {
        await Promise.all([loadCounts(), loadMedicines(1), loadSuppliers()]);
      } catch (err) {
        toast.error(err.message || "Failed to load inventory");
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  useEffect(() => {
    if (!loading) loadMedicines(medPage);
  }, [medPage, medSearch]);

  const handleSearch = (value) => {
    setMedPage(1);
    setMedSearch(value);
  };

  /* ------------------------------ export ------------------------------ */
  // Downloads ALL medicines in the system (not just the current page).
  const handleExport = async (type) => {
    setExporting(type);
    try {
      const all = await fetchAllMedicines();
      if (all.length === 0) {
        toast.error("No medicines to export");
        return;
      }
      if (type === "pdf") await exportMedicinesPdf(all);
      else exportMedicinesExcel(all);
      toast.success(`${type === "pdf" ? "PDF" : "Excel"} downloaded`);
    } catch (err) {
      toast.error(err.message || "Export failed");
    } finally {
      setExporting("");
    }
  };

  /* ------------------------- add medicine (+ batch) ------------------------- */
  const closeMedicineModal = () => {
    setShowMedicineModal(false);
    setMedicineForm(EMPTY_MEDICINE_FORM);
  };

  // Same two endpoints the page always used (POST /medicines/ then
  // POST /medicine-batches/), so backend permissions and logging are unchanged.
  const handleCreateMedicine = async (e) => {
    e.preventDefault();
    const f = medicineForm;
    if (!f.name || !f.unit_price) {
      toast.error("Name and price are required");
      return;
    }
    if (f.add_stock && (!f.batch_number || !f.quantity || !f.expiry_date)) {
      toast.error("Batch number, quantity and expiry date are required when receiving stock");
      return;
    }

    setSubmitting(true);
    let created = null;
    try {
      created = await createMedicine({
        name: f.name,
        generic_name: f.generic_name,
        category: f.category,
        unit: f.unit,
        unit_price: parseFloat(f.unit_price),
        reorder_level: parseInt(f.reorder_level) || 20,
      });

      if (f.add_stock) {
        await createMedicineBatch({
          medicine: created.id,
          supplier: f.supplier || null,
          batch_number: f.batch_number,
          quantity_received: parseInt(f.quantity),
          expiry_date: f.expiry_date,
        });
        toast.success("Medicine and stock added successfully");
      } else {
        toast.success("Medicine added successfully");
      }

      closeMedicineModal();
      setMedPage(1);
      await Promise.all([loadMedicines(1), loadCounts()]);
    } catch (err) {
      if (created) {
        toast.error(`Medicine was added, but the batch failed: ${err.message}. Use "Add Batch" on its row.`);
        closeMedicineModal();
        setMedPage(1);
        await Promise.all([loadMedicines(1), loadCounts()]);
      } else {
        toast.error(err.message || "Failed to add medicine");
      }
    } finally {
      setSubmitting(false);
    }
  };

  /* ------------------------------ edit medicine ------------------------------ */
  const openEditMedicine = (row) => {
    setEditingMedicineId(row.id);
    setEditMedicineForm({
      name: row.name || "",
      generic_name: row.generic_name || "",
      category: row.category || "",
      unit: row.unit || "tablet",
      unit_price: row.unit_price ?? "",
      reorder_level: row.reorder_level ?? 20,
    });
    setShowEditMedicineModal(true);
  };

  const closeEditMedicine = () => {
    setShowEditMedicineModal(false);
    setEditingMedicineId(null);
  };

  const handleUpdateMedicine = async (e) => {
    e.preventDefault();
    if (!editMedicineForm.name || !editMedicineForm.unit_price) {
      toast.error("Name and price are required");
      return;
    }

    setSubmitting(true);
    try {
      await updateMedicine(editingMedicineId, {
        ...editMedicineForm,
        unit_price: parseFloat(editMedicineForm.unit_price),
        reorder_level: parseInt(editMedicineForm.reorder_level) || 20,
      });
      toast.success("Medicine updated successfully");
      closeEditMedicine();
      await refreshAll();
    } catch (err) {
      toast.error(err.message || "Failed to update medicine");
    } finally {
      setSubmitting(false);
    }
  };

  /* ------------------------------ add batch ------------------------------ */
  const openAddBatch = (row) => {
    setBatchMedicine({ id: row.id, name: row.name });
    setBatchForm(EMPTY_BATCH_FORM);
  };

  const closeAddBatch = () => {
    setBatchMedicine(null);
    setBatchForm(EMPTY_BATCH_FORM);
  };

  const handleCreateBatch = async (e) => {
    e.preventDefault();
    if (!batchForm.batch_number || !batchForm.quantity_received || !batchForm.expiry_date) {
      toast.error("Batch number, quantity and expiry date are required");
      return;
    }

    setSubmitting(true);
    try {
      await createMedicineBatch({
        medicine: batchMedicine.id,
        supplier: batchForm.supplier || null,
        batch_number: batchForm.batch_number,
        quantity_received: parseInt(batchForm.quantity_received),
        expiry_date: batchForm.expiry_date,
      });
      toast.success("Batch added successfully");
      closeAddBatch();
      await refreshAll();
    } catch (err) {
      toast.error(err.message || "Failed to add batch");
    } finally {
      setSubmitting(false);
    }
  };

  /* ------------------------ view batches / update stock ------------------------ */
  const openBatches = (row) => {
    const med = { id: row.id, name: row.name };
    setBatchesMedicine(med);
    setMedBatches([]);
    loadMedBatches(med);
  };

  const closeBatches = () => {
    setBatchesMedicine(null);
    setMedBatches([]);
  };

  const openEditBatch = (row) => {
    setEditingBatchId(row.id);
    setEditBatchForm({
      medicine_name: row.medicine_name || "",
      batch_number: row.batch_number || "",
      quantity_remaining: row.quantity_remaining ?? "",
      expiry_date: row.expiry_date || "",
    });
    setShowEditBatchModal(true);
  };

  const closeEditBatch = () => {
    setShowEditBatchModal(false);
    setEditingBatchId(null);
  };

  const handleUpdateBatch = async (e) => {
    e.preventDefault();
    if (!editBatchForm.batch_number || editBatchForm.quantity_remaining === "" || !editBatchForm.expiry_date) {
      toast.error("Batch number, stock quantity, and expiry date are required");
      return;
    }

    setSubmitting(true);
    try {
      await updateMedicineBatch(editingBatchId, {
        batch_number: editBatchForm.batch_number,
        quantity_remaining: parseInt(editBatchForm.quantity_remaining),
        expiry_date: editBatchForm.expiry_date,
      });
      toast.success("Stock updated successfully");
      closeEditBatch();
      await Promise.all([refreshAll(), batchesMedicine ? loadMedBatches(batchesMedicine) : null]);
    } catch (err) {
      toast.error(err.message || "Failed to update stock");
    } finally {
      setSubmitting(false);
    }
  };

  /* -------------------------------- columns -------------------------------- */
  const summaryColumns = [
    { key: "medicines", label: "Total Medicines", render: (r) => r.medicines },
    {
      key: "lowStock",
      label: "Low Stock",
      render: (r) => <span className={r.lowStock > 0 ? "text-danger fw-semibold" : ""}>{r.lowStock}</span>,
    },
    { key: "suppliers", label: "Suppliers", render: (r) => r.suppliers },
  ];

  const medicineColumns = [
    {
      key: "name",
      label: "Medicine",
      render: (row) => (
        <div>
          <div className="fw-semibold">{row.name}</div>
          <div className="text-xs text-muted">{row.generic_name || row.category || "—"}</div>
        </div>
      ),
    },
    { key: "unit", label: "Unit", render: (row) => row.unit || "—" },
    { key: "unit_price", label: "Price", render: (row) => formatCurrency(row.unit_price) },
    {
      key: "current_stock",
      label: "Stock",
      render: (row) => (
        <div>
          <div>{row.current_stock || 0}</div>
        </div>
      ),
    },
    {
      key: "is_low_stock",
      label: "Status",
      render: (row) => <StatusBadge status={row.is_low_stock ? "LOW_STOCK" : "IN_STOCK"} />,
    },
    {
      key: "actions",
      label: "",
      render: (row) => (
        <div className="flex gap-1 justify-end">
          <button type="button" className="btn btn-primary btn-sm" onClick={() => openAddBatch(row)}>
            <i className="bi bi-plus-lg me-1"></i> Add Batch
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => openBatches(row)}>
            <i className="bi bi-boxes me-1"></i> Batches
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => openEditMedicine(row)}>
            <i className="bi bi-pencil me-1"></i> Edit
          </button>
        </div>
      ),
    },
  ];

  const batchColumns = [
    {
      key: "batch_number",
      label: "Batch #",
      render: (row) => <span className="cell-mono">{row.batch_number}</span>,
    },
    { key: "supplier_name", label: "Supplier", render: (row) => row.supplier_name || "—" },
    { key: "quantity_received", label: "Received", render: (row) => row.quantity_received || 0 },
    { key: "quantity_remaining", label: "Remaining", render: (row) => row.quantity_remaining || 0 },
    {
      key: "expiry_date",
      label: "Expiry",
      render: (row) => {
        const isExpired = new Date(row.expiry_date) < new Date();
        return (
          <span className={isExpired ? "text-danger" : ""}>
            {formatDate(row.expiry_date)}
            {isExpired && <i className="bi bi-exclamation-triangle ms-1" />}
          </span>
        );
      },
    },
    {
      key: "actions",
      label: "",
      render: (row) => (
        <div className="flex gap-1 justify-end">
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => openEditBatch(row)}>
            <i className="bi bi-pencil me-1"></i> Update Stock
          </button>
        </div>
      ),
    },
  ];

  if (loading) return <LoadingSpinner />;

  const supplierSelect = (id, value, onChange) => (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        Supplier
      </label>
      <select id={id} className="select" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Select supplier</option>
        {suppliers.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>
    </div>
  );

  return (
    <>
      <div className="page-header">
        <div>
          <div className="page-eyebrow">Pharmacy</div>
          <h1 className="page-title">Inventory</h1>
          <p className="page-subtitle">Manage medicines and their stock</p>
        </div>
      </div>

      {/* Counts */}
      <div className="card mb-3">
        <div className="card-body p-0">
          <DataTable
            columns={summaryColumns}
            data={[{ id: "summary", ...counts }]}
            emptyMessage="No data"
          />
        </div>
      </div>

      {/* Medicine list */}
      <div className="card">
        <div className="card-header">
          <div className="flex items-center gap-3 flex-wrap">
            <h5 className="card-title">Medicines</h5>
            <SearchBar
              placeholder="Search medicines by name, generic name, category..."
              onSearch={handleSearch}
              delay={400}
            />
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={() => handleExport("pdf")}
              disabled={!!exporting}
            >
              <i className="bi bi-file-earmark-pdf me-1"></i>
              {exporting === "pdf" ? "Generating..." : "PDF"}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={() => handleExport("excel")}
              disabled={!!exporting}
            >
              <i className="bi bi-file-earmark-excel me-1"></i>
              {exporting === "excel" ? "Generating..." : "Excel"}
            </button>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => setShowMedicineModal(true)}>
              <i className="bi bi-plus-lg me-1"></i>
              Add Medicine
            </button>
          </div>
        </div>
        <div className="card-body p-0">
          <DataTable
            columns={medicineColumns}
            data={medicines}
            loading={tableLoading}
            emptyMessage="No medicines found"
          />
          <Pagination page={medPage} count={medTotal} pageSize={PAGE_SIZE} onPageChange={setMedPage} />
        </div>
      </div>

      {/* ------------------------- Add Medicine (+ first batch) ------------------------- */}
      <Modal
        show={showMedicineModal}
        onClose={closeMedicineModal}
        title="Add Medicine"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={closeMedicineModal} disabled={submitting}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={handleCreateMedicine} disabled={submitting}>
              {submitting ? (
                <span className="spinner-border spinner-border-sm" />
              ) : medicineForm.add_stock ? (
                "Add Medicine & Stock"
              ) : (
                "Add Medicine"
              )}
            </button>
          </>
        }
      >
        <div className="field">
          <label className="field-label" htmlFor="med_name">
            Name <span className="required">*</span>
          </label>
          <input
            id="med_name"
            type="text"
            className="input"
            placeholder="Medicine name"
            value={medicineForm.name}
            onChange={(e) => setMedicineForm((p) => ({ ...p, name: e.target.value }))}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="med_generic">
            Generic Name
          </label>
          <input
            id="med_generic"
            type="text"
            className="input"
            placeholder="Generic name"
            value={medicineForm.generic_name}
            onChange={(e) => setMedicineForm((p) => ({ ...p, generic_name: e.target.value }))}
          />
        </div>
        <div className="row">
          <div className="col-md-6">
            <div className="field">
              <label className="field-label" htmlFor="med_category">
                Category
              </label>
              <input
                id="med_category"
                type="text"
                className="input"
                placeholder="e.g., Antibiotic"
                value={medicineForm.category}
                onChange={(e) => setMedicineForm((p) => ({ ...p, category: e.target.value }))}
              />
            </div>
          </div>
          <div className="col-md-6">
            <div className="field">
              <label className="field-label" htmlFor="med_unit">
                Unit
              </label>
              <select
                id="med_unit"
                className="select"
                value={medicineForm.unit}
                onChange={(e) => setMedicineForm((p) => ({ ...p, unit: e.target.value }))}
              >
                {UNITS.map((u) => (
                  <option key={u} value={u}>
                    {u.charAt(0).toUpperCase() + u.slice(1)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
        <div className="row">
          <div className="col-md-6">
            <div className="field">
              <label className="field-label" htmlFor="med_price">
                Unit Price (KES) <span className="required">*</span>
              </label>
              <input
                id="med_price"
                type="number"
                step="0.01"
                className="input"
                placeholder="0.00"
                value={medicineForm.unit_price}
                onChange={(e) => setMedicineForm((p) => ({ ...p, unit_price: e.target.value }))}
              />
            </div>
          </div>
          <div className="col-md-6">
            <div className="field">
              <label className="field-label" htmlFor="med_reorder">
                Reorder Level
              </label>
              <input
                id="med_reorder"
                type="number"
                className="input"
                placeholder="20"
                value={medicineForm.reorder_level}
                onChange={(e) => setMedicineForm((p) => ({ ...p, reorder_level: parseInt(e.target.value) || 20 }))}
              />
            </div>
          </div>
        </div>

        <hr />

        <div className="field">
          <label className="d-flex align-items-center gap-2" style={{ cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={medicineForm.add_stock}
              onChange={(e) => setMedicineForm((p) => ({ ...p, add_stock: e.target.checked }))}
            />
            <span className="fw-semibold">Receive stock now (add first batch)</span>
          </label>
        </div>

        {medicineForm.add_stock && (
          <>
            {supplierSelect("med_supplier", medicineForm.supplier, (v) =>
              setMedicineForm((p) => ({ ...p, supplier: v }))
            )}
            <SupplierQuickAdd
              onCreated={async (created) => {
                await Promise.all([loadSuppliers(), loadCounts()]);
                if (created?.id) setMedicineForm((p) => ({ ...p, supplier: created.id }));
              }}
            />
            <div className="row">
              <div className="col-md-6">
                <div className="field">
                  <label className="field-label" htmlFor="med_batch_no">
                    Batch Number <span className="required">*</span>
                  </label>
                  <input
                    id="med_batch_no"
                    type="text"
                    className="input"
                    placeholder="Batch number"
                    value={medicineForm.batch_number}
                    onChange={(e) => setMedicineForm((p) => ({ ...p, batch_number: e.target.value }))}
                  />
                </div>
              </div>
              <div className="col-md-6">
                <div className="field">
                  <label className="field-label" htmlFor="med_qty">
                    Quantity Received <span className="required">*</span>
                  </label>
                  <input
                    id="med_qty"
                    type="number"
                    min="1"
                    className="input"
                    placeholder="0"
                    value={medicineForm.quantity}
                    onChange={(e) => setMedicineForm((p) => ({ ...p, quantity: e.target.value }))}
                  />
                </div>
              </div>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="med_expiry">
                Expiry Date <span className="required">*</span>
              </label>
              <input
                id="med_expiry"
                type="date"
                className="input"
                value={medicineForm.expiry_date}
                onChange={(e) => setMedicineForm((p) => ({ ...p, expiry_date: e.target.value }))}
              />
            </div>
          </>
        )}
      </Modal>

      {/* ------------------------------ Edit Medicine ------------------------------ */}
      <Modal
        show={showEditMedicineModal}
        onClose={closeEditMedicine}
        title="Edit Medicine"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={closeEditMedicine} disabled={submitting}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={handleUpdateMedicine} disabled={submitting}>
              {submitting ? <span className="spinner-border spinner-border-sm" /> : "Save Changes"}
            </button>
          </>
        }
      >
        <div className="field">
          <label className="field-label" htmlFor="edit_med_name">
            Name <span className="required">*</span>
          </label>
          <input
            id="edit_med_name"
            type="text"
            className="input"
            placeholder="Medicine name"
            value={editMedicineForm.name}
            onChange={(e) => setEditMedicineForm((p) => ({ ...p, name: e.target.value }))}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="edit_med_generic">
            Generic Name
          </label>
          <input
            id="edit_med_generic"
            type="text"
            className="input"
            placeholder="Generic name"
            value={editMedicineForm.generic_name}
            onChange={(e) => setEditMedicineForm((p) => ({ ...p, generic_name: e.target.value }))}
          />
        </div>
        <div className="row">
          <div className="col-md-6">
            <div className="field">
              <label className="field-label" htmlFor="edit_med_category">
                Category
              </label>
              <input
                id="edit_med_category"
                type="text"
                className="input"
                placeholder="e.g., Antibiotic"
                value={editMedicineForm.category}
                onChange={(e) => setEditMedicineForm((p) => ({ ...p, category: e.target.value }))}
              />
            </div>
          </div>
          <div className="col-md-6">
            <div className="field">
              <label className="field-label" htmlFor="edit_med_unit">
                Unit
              </label>
              <select
                id="edit_med_unit"
                className="select"
                value={editMedicineForm.unit}
                onChange={(e) => setEditMedicineForm((p) => ({ ...p, unit: e.target.value }))}
              >
                {UNITS.map((u) => (
                  <option key={u} value={u}>
                    {u.charAt(0).toUpperCase() + u.slice(1)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
        <div className="row">
          <div className="col-md-6">
            <div className="field">
              <label className="field-label" htmlFor="edit_med_price">
                Unit Price (KES) <span className="required">*</span>
              </label>
              <input
                id="edit_med_price"
                type="number"
                step="0.01"
                className="input"
                placeholder="0.00"
                value={editMedicineForm.unit_price}
                onChange={(e) => setEditMedicineForm((p) => ({ ...p, unit_price: e.target.value }))}
              />
            </div>
          </div>
          <div className="col-md-6">
            <div className="field">
              <label className="field-label" htmlFor="edit_med_reorder">
                Reorder Level
              </label>
              <input
                id="edit_med_reorder"
                type="number"
                className="input"
                placeholder="20"
                value={editMedicineForm.reorder_level}
                onChange={(e) => setEditMedicineForm((p) => ({ ...p, reorder_level: parseInt(e.target.value) || 20 }))}
              />
            </div>
          </div>
        </div>
      </Modal>

      {/* ------------------------- Add Batch (existing medicine) ------------------------- */}
      <Modal
        show={!!batchMedicine}
        onClose={closeAddBatch}
        title={batchMedicine ? `Add Batch: ${batchMedicine.name}` : "Add Batch"}
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={closeAddBatch} disabled={submitting}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={handleCreateBatch} disabled={submitting}>
              {submitting ? <span className="spinner-border spinner-border-sm" /> : "Add Batch"}
            </button>
          </>
        }
      >
        {supplierSelect("batch_supplier", batchForm.supplier, (v) => setBatchForm((p) => ({ ...p, supplier: v })))}
        <SupplierQuickAdd
          onCreated={async (created) => {
            await Promise.all([loadSuppliers(), loadCounts()]);
            if (created?.id) setBatchForm((p) => ({ ...p, supplier: created.id }));
          }}
        />
        <div className="field">
          <label className="field-label" htmlFor="batch_number">
            Batch Number <span className="required">*</span>
          </label>
          <input
            id="batch_number"
            type="text"
            className="input"
            placeholder="Batch number"
            value={batchForm.batch_number}
            onChange={(e) => setBatchForm((p) => ({ ...p, batch_number: e.target.value }))}
          />
        </div>
        <div className="row">
          <div className="col-md-6">
            <div className="field">
              <label className="field-label" htmlFor="batch_qty">
                Quantity Received <span className="required">*</span>
              </label>
              <input
                id="batch_qty"
                type="number"
                min="1"
                className="input"
                placeholder="0"
                value={batchForm.quantity_received}
                onChange={(e) => setBatchForm((p) => ({ ...p, quantity_received: e.target.value }))}
              />
            </div>
          </div>
          <div className="col-md-6">
            <div className="field">
              <label className="field-label" htmlFor="batch_expiry">
                Expiry Date <span className="required">*</span>
              </label>
              <input
                id="batch_expiry"
                type="date"
                className="input"
                value={batchForm.expiry_date}
                onChange={(e) => setBatchForm((p) => ({ ...p, expiry_date: e.target.value }))}
              />
            </div>
          </div>
        </div>
      </Modal>

      {/* ------------------------- Batches of one medicine ------------------------- */}
      {/* Hidden while the Update Stock modal is open, shown again afterwards. */}
      <Modal
        show={!!batchesMedicine && !showEditBatchModal}
        onClose={closeBatches}
        title={batchesMedicine ? `Batches: ${batchesMedicine.name}` : "Batches"}
        footer={
          <button type="button" className="btn btn-secondary" onClick={closeBatches}>
            Close
          </button>
        }
      >
        <DataTable
          columns={batchColumns}
          data={medBatches}
          loading={medBatchesLoading}
          emptyMessage="No batches yet for this medicine"
        />
      </Modal>

      {/* ------------------------------ Update Stock ------------------------------ */}
      <Modal
        show={showEditBatchModal}
        onClose={closeEditBatch}
        title="Update Stock"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={closeEditBatch} disabled={submitting}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={handleUpdateBatch} disabled={submitting}>
              {submitting ? <span className="spinner-border spinner-border-sm" /> : "Save Changes"}
            </button>
          </>
        }
      >
        <div className="field">
          <label className="field-label">Medicine</label>
          <input type="text" className="input" value={editBatchForm.medicine_name} disabled />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="edit_batch_number">
            Batch Number <span className="required">*</span>
          </label>
          <input
            id="edit_batch_number"
            type="text"
            className="input"
            placeholder="Batch number"
            value={editBatchForm.batch_number}
            onChange={(e) => setEditBatchForm((p) => ({ ...p, batch_number: e.target.value }))}
          />
        </div>
        <div className="row">
          <div className="col-md-6">
            <div className="field">
              <label className="field-label" htmlFor="edit_batch_qty">
                Stock Remaining <span className="required">*</span>
              </label>
              <input
                id="edit_batch_qty"
                type="number"
                className="input"
                placeholder="0"
                value={editBatchForm.quantity_remaining}
                onChange={(e) => setEditBatchForm((p) => ({ ...p, quantity_remaining: e.target.value }))}
              />
              <div className="text-xs text-muted mt-1">Changing this logs a stock adjustment for audit purposes.</div>
            </div>
          </div>
          <div className="col-md-6">
            <div className="field">
              <label className="field-label" htmlFor="edit_batch_expiry">
                Expiry Date <span className="required">*</span>
              </label>
              <input
                id="edit_batch_expiry"
                type="date"
                className="input"
                value={editBatchForm.expiry_date}
                onChange={(e) => setEditBatchForm((p) => ({ ...p, expiry_date: e.target.value }))}
              />
            </div>
          </div>
        </div>
      </Modal>
    </>
  );
}