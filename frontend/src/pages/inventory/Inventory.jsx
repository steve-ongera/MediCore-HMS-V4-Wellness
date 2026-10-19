import { useEffect, useRef, useState } from "react";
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
  searchMedicines,
} from "../../services/api";
import DataTable from "../../components/DataTable";
import SearchBar from "../../components/SearchBar";
import StatusBadge from "../../components/StatusBadge";
import Modal from "../../components/Modal";
import LoadingSpinner from "../../components/LoadingSpinner";
import StatCard from "../../components/StatCard";
import Pagination from "../../components/Pagination";
import { formatCurrency, formatDate } from "../../utils/formatters";

const PAGE_SIZE = 20;
const MIN_SEARCH_CHARS = 2;

/* ---------------------------------------------------------------------------
 * MedicineSearchInput
 * Search-as-you-type medicine picker. Suggestions appear after 2 characters.
 *   value    -> selected medicine object (or null)
 *   onChange -> called with the medicine object, or null when cleared
 * ------------------------------------------------------------------------- */
function MedicineSearchInput({ id, value, onChange, placeholder = "Type at least 2 letters to search..." }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(-1);
  const wrapRef = useRef(null);
  const requestToken = useRef(0);

  // Close the list when clicking outside
  useEffect(() => {
    const handler = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  // Debounced search, only once 2+ characters are typed
  useEffect(() => {
    const q = query.trim();
    if (value || q.length < MIN_SEARCH_CHARS) {
      setResults([]);
      setLoading(false);
      return;
    }

    const token = ++requestToken.current;
    setLoading(true);

    const timer = setTimeout(async () => {
      try {
        const data = await searchMedicines(q);
        if (token !== requestToken.current) return; // stale response, ignore
        setResults(Array.isArray(data) ? data : data?.results || []);
        setActive(-1);
        setOpen(true);
      } catch {
        if (token === requestToken.current) setResults([]);
      } finally {
        if (token === requestToken.current) setLoading(false);
      }
    }, 300);

    return () => clearTimeout(timer);
  }, [query, value]);

  const select = (medicine) => {
    onChange(medicine);
    setQuery("");
    setResults([]);
    setOpen(false);
  };

  const clear = () => {
    onChange(null);
    setQuery("");
  };

  const onKeyDown = (e) => {
    if (!open || results.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (i + 1) % results.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (i <= 0 ? results.length - 1 : i - 1));
    } else if (e.key === "Enter" && active >= 0) {
      e.preventDefault();
      select(results[active]);
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  };

  // Selected state: show the chosen medicine with a "Change" button
  if (value) {
    return (
      <div
        className="input"
        style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}
      >
        <span>
          <strong>{value.name}</strong>
          {value.generic_name ? <span className="text-muted"> · {value.generic_name}</span> : null}
        </span>
        <button type="button" className="btn btn-secondary btn-sm" onClick={clear}>
          Change
        </button>
      </div>
    );
  }

  const trimmed = query.trim();
  const showHint = trimmed.length > 0 && trimmed.length < MIN_SEARCH_CHARS;
  const showEmpty = open && !loading && trimmed.length >= MIN_SEARCH_CHARS && results.length === 0;

  return (
    <div ref={wrapRef} style={{ position: "relative" }}>
      <input
        id={id}
        type="text"
        className="input"
        autoComplete="off"
        placeholder={placeholder}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onFocus={() => results.length > 0 && setOpen(true)}
        onKeyDown={onKeyDown}
      />

      {showHint && <div className="text-xs text-muted mt-1">Type at least {MIN_SEARCH_CHARS} characters…</div>}
      {loading && <div className="text-xs text-muted mt-1">Searching…</div>}

      {open && (results.length > 0 || showEmpty) && (
        <ul
          style={{
            position: "absolute",
            top: "100%",
            left: 0,
            right: 0,
            zIndex: 1055,
            maxHeight: 260,
            overflowY: "auto",
            margin: "4px 0 0",
            padding: 0,
            listStyle: "none",
            background: "var(--surface, #fff)",
            border: "1px solid var(--border, #d9d9d9)",
            borderRadius: 8,
            boxShadow: "0 6px 18px rgba(0,0,0,.12)",
          }}
        >
          {showEmpty && (
            <li style={{ padding: "10px 12px" }} className="text-muted">
              No medicines match “{trimmed}”
            </li>
          )}
          {results.map((m, i) => (
            <li
              key={m.id}
              // onMouseDown fires before the input loses focus, so the click always registers
              onMouseDown={(e) => {
                e.preventDefault();
                select(m);
              }}
              onMouseEnter={() => setActive(i)}
              style={{
                padding: "8px 12px",
                cursor: "pointer",
                background: i === active ? "var(--hover, rgba(0,0,0,.06))" : "transparent",
                display: "flex",
                justifyContent: "space-between",
                gap: 12,
              }}
            >
              <span>
                <div className="fw-semibold">{m.name}</div>
                <div className="text-xs text-muted">
                  {[m.generic_name, m.category].filter(Boolean).join(" · ") || "—"}
                </div>
              </span>
              <span className="text-xs text-muted" style={{ whiteSpace: "nowrap" }}>
                {m.current_stock || 0} in stock
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------------
 * Inventory page
 * ------------------------------------------------------------------------- */
export default function Inventory() {
  const [medicines, setMedicines] = useState([]);
  const [medPage, setMedPage] = useState(1);
  const [medTotal, setMedTotal] = useState(0);

  const [batches, setBatches] = useState([]);
  const [batchPage, setBatchPage] = useState(1);
  const [batchTotal, setBatchTotal] = useState(0);

  const [medSearch, setMedSearch] = useState("");
  const [batchSearch, setBatchSearch] = useState("");

  const [suppliers, setSuppliers] = useState([]);
  const [supPage, setSupPage] = useState(1);
  const [supTotal, setSupTotal] = useState(0);

  const [counts, setCounts] = useState({ medicines: 0, suppliers: 0, batches: 0, activeBatches: 0, lowStock: 0 });

  const [loading, setLoading] = useState(true);
  const [tableLoading, setTableLoading] = useState(false);
  const [activeTab, setActiveTab] = useState("medicines");

  const [showMedicineModal, setShowMedicineModal] = useState(false);
  const [showSupplierModal, setShowSupplierModal] = useState(false);
  const [showBatchModal, setShowBatchModal] = useState(false);
  const [showEditMedicineModal, setShowEditMedicineModal] = useState(false);
  const [showEditBatchModal, setShowEditBatchModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [medicineForm, setMedicineForm] = useState({
    name: "",
    generic_name: "",
    category: "",
    unit: "tablet",
    unit_price: "",
    reorder_level: 20,
  });

  const [supplierForm, setSupplierForm] = useState({
    name: "",
    phone: "",
    email: "",
    address: "",
  });

  const [batchForm, setBatchForm] = useState({
    medicine: "",
    supplier: "",
    batch_number: "",
    quantity_received: "",
    expiry_date: "",
  });
  // The medicine object chosen via search in the Add Batch modal
  const [selectedBatchMedicine, setSelectedBatchMedicine] = useState(null);

  const [editingMedicineId, setEditingMedicineId] = useState(null);
  const [editMedicineForm, setEditMedicineForm] = useState({
    name: "",
    generic_name: "",
    category: "",
    unit: "tablet",
    unit_price: "",
    reorder_level: 20,
  });

  const [editingBatchId, setEditingBatchId] = useState(null);
  const [editBatchForm, setEditBatchForm] = useState({
    medicine_name: "",
    batch_number: "",
    quantity_remaining: "",
    expiry_date: "",
  });

  const resetBatchForm = () => {
    setBatchForm({ medicine: "", supplier: "", batch_number: "", quantity_received: "", expiry_date: "" });
    setSelectedBatchMedicine(null);
  };

  useEffect(() => {
    (async () => {
      setLoading(true);
      try {
        await Promise.all([loadCounts(), loadMedicines(1), loadBatches(1), loadSuppliers(1)]);
      } catch (err) {
        toast.error(err.message || "Failed to load inventory");
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  useEffect(() => { if (!loading) loadMedicines(medPage); }, [medPage]);
  useEffect(() => { if (!loading) loadBatches(batchPage); }, [batchPage]);
  useEffect(() => { if (!loading) loadSuppliers(supPage); }, [supPage]);

  useEffect(() => {
    if (loading) return;
    setMedPage(1);
    loadMedicines(1);
  }, [medSearch]);

  useEffect(() => {
    if (loading) return;
    setBatchPage(1);
    loadBatches(1);
  }, [batchSearch]);

  const loadCounts = async () => {
    const [medCountRes, supCountRes, batchSample, low] = await Promise.all([
      getMedicines({ page: 1, page_size: 1 }),
      getSuppliers({ page: 1, page_size: 1 }),
      getMedicineBatches({ page: 1, page_size: 200 }),
      getLowStockMedicines(),
    ]);
    const batchResults = batchSample.results || [];
    setCounts({
      medicines: medCountRes.count ?? 0,
      suppliers: supCountRes.count ?? 0,
      batches: batchSample.count ?? batchResults.length,
      activeBatches: batchResults.filter((b) => b.quantity_remaining > 0).length,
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

  const loadBatches = async (page = batchPage) => {
    setTableLoading(true);
    try {
      const params = { page, page_size: PAGE_SIZE };
      if (batchSearch) params.search = batchSearch;
      const data = await getMedicineBatches(params);
      setBatches(data.results || []);
      setBatchTotal(data.count ?? (data.results || []).length);
    } finally {
      setTableLoading(false);
    }
  };

  const loadSuppliers = async (page = supPage) => {
    setTableLoading(true);
    try {
      const data = await getSuppliers({ page, page_size: PAGE_SIZE });
      setSuppliers(data.results || []);
      setSupTotal(data.count ?? (data.results || []).length);
    } finally {
      setTableLoading(false);
    }
  };

  const handleCreateMedicine = async (e) => {
    e.preventDefault();
    if (!medicineForm.name || !medicineForm.unit_price) {
      toast.error("Name and price are required");
      return;
    }

    setSubmitting(true);
    try {
      await createMedicine({
        ...medicineForm,
        unit_price: parseFloat(medicineForm.unit_price),
        reorder_level: parseInt(medicineForm.reorder_level) || 20,
      });
      toast.success("Medicine added successfully");
      setShowMedicineModal(false);
      setMedicineForm({ name: "", generic_name: "", category: "", unit: "tablet", unit_price: "", reorder_level: 20 });
      setMedPage(1);
      await loadMedicines(1);
      await loadCounts();
    } catch (err) {
      toast.error(err.message || "Failed to add medicine");
    } finally {
      setSubmitting(false);
    }
  };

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
      setShowEditMedicineModal(false);
      setEditingMedicineId(null);
      await loadMedicines(medPage);
      await loadCounts();
    } catch (err) {
      toast.error(err.message || "Failed to update medicine");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateSupplier = async (e) => {
    e.preventDefault();
    if (!supplierForm.name) {
      toast.error("Supplier name is required");
      return;
    }

    setSubmitting(true);
    try {
      await createSupplier(supplierForm);
      toast.success("Supplier added successfully");
      setShowSupplierModal(false);
      setSupplierForm({ name: "", phone: "", email: "", address: "" });
      setSupPage(1);
      await loadSuppliers(1);
      await loadCounts();
    } catch (err) {
      toast.error(err.message || "Failed to add supplier");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateBatch = async (e) => {
    e.preventDefault();
    if (!batchForm.medicine || !batchForm.batch_number || !batchForm.quantity_received || !batchForm.expiry_date) {
      toast.error("All fields are required");
      return;
    }

    setSubmitting(true);
    try {
      await createMedicineBatch({
        ...batchForm,
        quantity_received: parseInt(batchForm.quantity_received),
      });
      toast.success("Batch added successfully");
      setShowBatchModal(false);
      resetBatchForm();
      setBatchPage(1);
      await loadBatches(1);
      await loadCounts();
    } catch (err) {
      toast.error(err.message || "Failed to add batch");
    } finally {
      setSubmitting(false);
    }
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
      setShowEditBatchModal(false);
      setEditingBatchId(null);
      await loadBatches(batchPage);
      await loadCounts();
    } catch (err) {
      toast.error(err.message || "Failed to update stock");
    } finally {
      setSubmitting(false);
    }
  };

  const medicineColumns = [
    {
      key: "name",
      label: "Medicine",
      render: (row) => (
        <div>
          <div className="fw-semibold">{row.name}</div>
          <div className="text-xs text-muted">{row.generic_name || row.category}</div>
        </div>
      ),
    },
    {
      key: "unit_price",
      label: "Price",
      render: (row) => formatCurrency(row.unit_price),
    },
    {
      key: "current_stock",
      label: "Stock",
      render: (row) => (
        <div>
          <div>{row.current_stock || 0}</div>
          <div className="stock-meter mt-1">
            <div
              className={`stock-meter__fill ${row.current_stock <= row.reorder_level ? "is-critical" : ""}`}
              style={{
                width: `${Math.min((row.current_stock / (row.reorder_level * 3)) * 100, 100)}%`,
              }}
            />
          </div>
          <div className="text-xs text-muted">Reorder: {row.reorder_level}</div>
        </div>
      ),
    },
    {
      key: "is_low_stock",
      label: "Status",
      render: (row) => (
        row.is_low_stock ? (
          <StatusBadge status="LOW_STOCK" />
        ) : (
          <StatusBadge status="IN_STOCK" />
        )
      ),
    },
    {
      key: "unit",
      label: "Unit",
      render: (row) => row.unit || "—",
    },
    {
      key: "actions",
      label: "",
      render: (row) => (
        <div className="flex gap-1 justify-end">
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => openEditMedicine(row)}>
            <i className="bi bi-pencil me-1"></i> Edit
          </button>
        </div>
      ),
    },
  ];

  const batchColumns = [
    {
      key: "medicine_name",
      label: "Medicine",
      render: (row) => row.medicine_name || "—",
    },
    {
      key: "branch_name",
      label: "Branch",
      render: (row) => row.branch_name || "—",
    },
    {
      key: "batch_number",
      label: "Batch #",
      render: (row) => <span className="cell-mono">{row.batch_number}</span>,
    },
    {
      key: "supplier_name",
      label: "Supplier",
      render: (row) => row.supplier_name || "—",
    },
    {
      key: "quantity_received",
      label: "Received",
      render: (row) => row.quantity_received || 0,
    },
    {
      key: "quantity_remaining",
      label: "Remaining",
      render: (row) => row.quantity_remaining || 0,
    },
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

  const supplierColumns = [
    {
      key: "name",
      label: "Name",
      render: (row) => row.name,
    },
    {
      key: "phone",
      label: "Phone",
      render: (row) => row.phone || "—",
    },
    {
      key: "email",
      label: "Email",
      render: (row) => row.email || "—",
    },
    {
      key: "address",
      label: "Address",
      render: (row) => row.address || "—",
    },
  ];

  if (loading) return <LoadingSpinner />;

  const activeData =
    activeTab === "medicines" ? medicines : activeTab === "batches" ? batches : suppliers;
  const activeColumns =
    activeTab === "medicines" ? medicineColumns : activeTab === "batches" ? batchColumns : supplierColumns;

  return (
    <>
      <div className="page-header">
        <div>
          <div className="page-eyebrow">Pharmacy</div>
          <h1 className="page-title">Inventory</h1>
          <p className="page-subtitle">Manage medicines, suppliers, and stock</p>
        </div>
        <div className="page-header__actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              loadCounts();
              loadMedicines(medPage);
              loadBatches(batchPage);
              loadSuppliers(supPage);
            }}
          >
            <i className="bi bi-arrow-clockwise  me-1"></i>
            Refresh
          </button>
        </div>
      </div>

      {/* Stats */}
      <div className="stat-grid mb-4">
        <StatCard
          label="Total Medicines"
          value={counts.medicines}
          icon="bi-capsule"
          variant="primary"
        />
        <StatCard
          label="Low Stock Items"
          value={counts.lowStock}
          icon="bi-exclamation-triangle"
          variant="danger"
        />
        <StatCard
          label="Suppliers"
          value={counts.suppliers}
          icon="bi-truck"
          variant="info"
        />
        <StatCard
          label="Active Batches"
          value={counts.activeBatches}
          icon="bi-boxes"
          variant="success"
        />
      </div>

      {/* Tabs */}
      <div className="tabs mb-3">
        <button
          type="button"
          className={`tabs__item ${activeTab === "medicines" ? "is-active" : ""}`}
          onClick={() => setActiveTab("medicines")}
        >
          Medicines ({counts.medicines})
        </button>
        <button
          type="button"
          className={`tabs__item ${activeTab === "batches" ? "is-active" : ""}`}
          onClick={() => setActiveTab("batches")}
        >
          Batches ({counts.batches})
        </button>
        <button
          type="button"
          className={`tabs__item ${activeTab === "suppliers" ? "is-active" : ""}`}
          onClick={() => setActiveTab("suppliers")}
        >
          Suppliers ({counts.suppliers})
        </button>
      </div>

      <div className="card">
        <div className="card-header">
          <div className="flex items-center gap-3 flex-wrap">
            <h5 className="card-title">
              {activeTab === "medicines" && "Medicine Catalog"}
              {activeTab === "batches" && "Stock Batches"}
              {activeTab === "suppliers" && "Suppliers"}
            </h5>
            {activeTab === "medicines" && (
              <SearchBar
                placeholder="Search medicines by name, generic name, category..."
                onSearch={setMedSearch}
                delay={400}
              />
            )}
            {activeTab === "batches" && (
              <SearchBar
                placeholder="Search batches by medicine or batch #..."
                onSearch={setBatchSearch}
                delay={400}
              />
            )}
          </div>
          {activeTab === "medicines" && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => setShowMedicineModal(true)}
            >
              <i className="bi bi-plus-lg  me-1"></i>
              Add Medicine
            </button>
          )}
          {activeTab === "batches" && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => setShowBatchModal(true)}
            >
              <i className="bi bi-plus-lg  me-1"></i>
              Add Batch
            </button>
          )}
          {activeTab === "suppliers" && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => setShowSupplierModal(true)}
            >
              <i className="bi bi-plus-lg  me-1"></i>
              Add Supplier
            </button>
          )}
        </div>
        <div className="card-body p-0">
          <DataTable
            columns={activeColumns}
            data={activeData}
            loading={tableLoading}
            emptyMessage={`No ${activeTab} found`}
          />

          {activeTab === "medicines" && (
            <Pagination page={medPage} count={medTotal} pageSize={PAGE_SIZE} onPageChange={setMedPage} />
          )}
          {activeTab === "batches" && (
            <Pagination page={batchPage} count={batchTotal} pageSize={PAGE_SIZE} onPageChange={setBatchPage} />
          )}
          {activeTab === "suppliers" && (
            <Pagination page={supPage} count={supTotal} pageSize={PAGE_SIZE} onPageChange={setSupPage} />
          )}
        </div>
      </div>

      {/* Add Medicine Modal */}
      <Modal
        show={showMedicineModal}
        onClose={() => {
          setShowMedicineModal(false);
          setMedicineForm({ name: "", generic_name: "", category: "", unit: "tablet", unit_price: "", reorder_level: 20 });
        }}
        title="Add Medicine"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowMedicineModal(false)}
              disabled={submitting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleCreateMedicine}
              disabled={submitting}
            >
              {submitting ? <span className="spinner-border spinner-border-sm" /> : "Add Medicine"}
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
            onChange={(e) => setMedicineForm((prev) => ({ ...prev, name: e.target.value }))}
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
            onChange={(e) => setMedicineForm((prev) => ({ ...prev, generic_name: e.target.value }))}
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
                onChange={(e) => setMedicineForm((prev) => ({ ...prev, category: e.target.value }))}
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
                onChange={(e) => setMedicineForm((prev) => ({ ...prev, unit: e.target.value }))}
              >
                <option value="tablet">Tablet</option>
                <option value="capsule">Capsule</option>
                <option value="syrup">Syrup</option>
                <option value="injection">Injection</option>
                <option value="cream">Cream</option>
                <option value="drops">Drops</option>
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
                onChange={(e) => setMedicineForm((prev) => ({ ...prev, unit_price: e.target.value }))}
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
                onChange={(e) => setMedicineForm((prev) => ({ ...prev, reorder_level: parseInt(e.target.value) || 20 }))}
              />
            </div>
          </div>
        </div>
      </Modal>

      {/* Edit Medicine Modal */}
      <Modal
        show={showEditMedicineModal}
        onClose={() => {
          setShowEditMedicineModal(false);
          setEditingMedicineId(null);
        }}
        title="Edit Medicine"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowEditMedicineModal(false)}
              disabled={submitting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleUpdateMedicine}
              disabled={submitting}
            >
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
            onChange={(e) => setEditMedicineForm((prev) => ({ ...prev, name: e.target.value }))}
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
            onChange={(e) => setEditMedicineForm((prev) => ({ ...prev, generic_name: e.target.value }))}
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
                onChange={(e) => setEditMedicineForm((prev) => ({ ...prev, category: e.target.value }))}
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
                onChange={(e) => setEditMedicineForm((prev) => ({ ...prev, unit: e.target.value }))}
              >
                <option value="tablet">Tablet</option>
                <option value="capsule">Capsule</option>
                <option value="syrup">Syrup</option>
                <option value="injection">Injection</option>
                <option value="cream">Cream</option>
                <option value="drops">Drops</option>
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
                onChange={(e) => setEditMedicineForm((prev) => ({ ...prev, unit_price: e.target.value }))}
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
                onChange={(e) => setEditMedicineForm((prev) => ({ ...prev, reorder_level: parseInt(e.target.value) || 20 }))}
              />
            </div>
          </div>
        </div>
      </Modal>

      {/* Add Supplier Modal */}
      <Modal
        show={showSupplierModal}
        onClose={() => {
          setShowSupplierModal(false);
          setSupplierForm({ name: "", phone: "", email: "", address: "" });
        }}
        title="Add Supplier"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowSupplierModal(false)}
              disabled={submitting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleCreateSupplier}
              disabled={submitting}
            >
              {submitting ? <span className="spinner-border spinner-border-sm" /> : "Add Supplier"}
            </button>
          </>
        }
      >
        <div className="field">
          <label className="field-label" htmlFor="sup_name">
            Name <span className="required">*</span>
          </label>
          <input
            id="sup_name"
            type="text"
            className="input"
            placeholder="Supplier name"
            value={supplierForm.name}
            onChange={(e) => setSupplierForm((prev) => ({ ...prev, name: e.target.value }))}
          />
        </div>
        <div className="row">
          <div className="col-md-6">
            <div className="field">
              <label className="field-label" htmlFor="sup_phone">
                Phone
              </label>
              <input
                id="sup_phone"
                type="tel"
                className="input"
                placeholder="Phone number"
                value={supplierForm.phone}
                onChange={(e) => setSupplierForm((prev) => ({ ...prev, phone: e.target.value }))}
              />
            </div>
          </div>
          <div className="col-md-6">
            <div className="field">
              <label className="field-label" htmlFor="sup_email">
                Email
              </label>
              <input
                id="sup_email"
                type="email"
                className="input"
                placeholder="Email address"
                value={supplierForm.email}
                onChange={(e) => setSupplierForm((prev) => ({ ...prev, email: e.target.value }))}
              />
            </div>
          </div>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="sup_address">
            Address
          </label>
          <input
            id="sup_address"
            type="text"
            className="input"
            placeholder="Physical address"
            value={supplierForm.address}
            onChange={(e) => setSupplierForm((prev) => ({ ...prev, address: e.target.value }))}
          />
        </div>
      </Modal>

      {/* Add Batch Modal */}
      <Modal
        show={showBatchModal}
        onClose={() => {
          setShowBatchModal(false);
          resetBatchForm();
        }}
        title="Add Stock Batch"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowBatchModal(false)}
              disabled={submitting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleCreateBatch}
              disabled={submitting}
            >
              {submitting ? <span className="spinner-border spinner-border-sm" /> : "Add Batch"}
            </button>
          </>
        }
      >
        <div className="field">
          <label className="field-label" htmlFor="batch_medicine">
            Medicine <span className="required">*</span>
          </label>
          <MedicineSearchInput
            id="batch_medicine"
            value={selectedBatchMedicine}
            onChange={(med) => {
              setSelectedBatchMedicine(med);
              setBatchForm((prev) => ({ ...prev, medicine: med ? med.id : "" }));
            }}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="batch_supplier">
            Supplier
          </label>
          <select
            id="batch_supplier"
            className="select"
            value={batchForm.supplier}
            onChange={(e) => setBatchForm((prev) => ({ ...prev, supplier: e.target.value }))}
          >
            <option value="">Select supplier</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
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
            onChange={(e) => setBatchForm((prev) => ({ ...prev, batch_number: e.target.value }))}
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
                className="input"
                placeholder="0"
                value={batchForm.quantity_received}
                onChange={(e) => setBatchForm((prev) => ({ ...prev, quantity_received: e.target.value }))}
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
                onChange={(e) => setBatchForm((prev) => ({ ...prev, expiry_date: e.target.value }))}
              />
            </div>
          </div>
        </div>
      </Modal>

      {/* Edit / Adjust Stock Modal */}
      <Modal
        show={showEditBatchModal}
        onClose={() => {
          setShowEditBatchModal(false);
          setEditingBatchId(null);
        }}
        title="Update Stock"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowEditBatchModal(false)}
              disabled={submitting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleUpdateBatch}
              disabled={submitting}
            >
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
            onChange={(e) => setEditBatchForm((prev) => ({ ...prev, batch_number: e.target.value }))}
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
                onChange={(e) => setEditBatchForm((prev) => ({ ...prev, quantity_remaining: e.target.value }))}
              />
              <div className="text-xs text-muted mt-1">
                Changing this logs a stock adjustment for audit purposes.
              </div>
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
                onChange={(e) => setEditBatchForm((prev) => ({ ...prev, expiry_date: e.target.value }))}
              />
            </div>
          </div>
        </div>
      </Modal>
    </>
  );
}