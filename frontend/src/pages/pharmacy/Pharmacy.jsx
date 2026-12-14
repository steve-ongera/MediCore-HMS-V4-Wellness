// src/pages/pharmacy/Pharmacy.jsx
import { useEffect, useMemo, useState } from "react";
import {
  getPrescriptions, prepareDispense, getPendingCompletionDispenses, completeDispense, getDispenses,
  markPrescriptionUnavailable, restorePrescriptionAvailability, updateMedicine, setMedicineStock,
} from "../../services/api";
import LoadingSpinner from "../../components/LoadingSpinner";
import Modal from "../../components/Modal";
import PrescriptionModal from "../../components/PrescriptionModal";
import PatientConsultationHistory, { PatientHistoryButton } from "../../components/PatientConsultationHistory";
import { formatCurrency, formatDateTime } from "../../utils/formatters";

const TABS = [
  { key: "pending", label: "Pending Prescriptions", icon: "bi-capsule" },
  { key: "awaiting", label: "Awaiting Payment", icon: "bi-credit-card" },
  { key: "ready", label: "Ready to Complete", icon: "bi-check-circle" },
  { key: "history", label: "Dispense History", icon: "bi-clock-history" },
];

const CARDS = [
  { key: "pending", title: "Pending Prescriptions", sub: "Awaiting preparation", icon: "bi-clipboard2-pulse", tone: "blue" },
  { key: "awaiting", title: "Awaiting Payment", sub: "Requires payment", icon: "bi-credit-card-2-front", tone: "orange" },
  { key: "ready", title: "Ready to Complete", sub: "Prepared, awaiting dispensation", icon: "bi-check-circle", tone: "green" },
  { key: "history", title: "Dispense History", sub: "Last 7 days", icon: "bi-clock-history", tone: "purple" },
];

const GROUP_TONE = { Pending: "amber", "Not in stock": "red", Unpaid: "amber", "Partially paid": "blue", Paid: "green" };
const DISPENSE_LABEL = { PENDING_PAYMENT: "Prepared", COMPLETED: "Completed", CANCELLED: "Cancelled", PENDING: "Pending", READY: "Ready" };
const DISPENSE_TONE = { PENDING_PAYMENT: "blue", COMPLETED: "green", CANCELLED: "red", PENDING: "amber", READY: "blue" };
const AVATAR_TONES = ["blue", "green", "purple", "orange", "pink"];
const WEEK_MS = 7 * 24 * 3600 * 1000;

const asList = (r) => r?.results ?? r ?? [];
const initials = (n = "") => n.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("") || "?";
const sum = (items, f) => items.reduce((s, i) => s + Number(f(i) || 0), 0);

// A custom line amount (set by the doctor, e.g. 6 tabs for KES 100) covers the
// whole prescribed quantity, so it is scaled when fewer units are dispensed.
// Same rule the backend uses when it raises the pharmacy invoice.
const lineTotal = (it, q) => {
  const n = Number(q || 0);
  const raw =
    it.line_amount != null && Number(it.quantity)
      ? (Number(it.line_amount) * n) / Number(it.quantity)
      : Number(it.unit_price || 0) * n;
  return Math.round(raw * 100) / 100;
};
const effectiveUnitPrice = (it) =>
  it.line_amount != null && Number(it.quantity)
    ? Number(it.line_amount) / Number(it.quantity)
    : Number(it.unit_price || 0);

function Pill({ tone = "slate", children }) {
  return <span className={`ph-pill ph-pill--${tone}`}><span className="ph-pill__dot" />{children}</span>;
}

function Avatar({ name = "" }) {
  const tone = AVATAR_TONES[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % AVATAR_TONES.length];
  return <span className={`ph-avatar ph-avatar--${tone}`}>{initials(name)}</span>;
}

function StockBadge({ stock, qty }) {
  if (stock === undefined || stock === null) return null;
  if (stock <= 0) return <span className="ph-stock ph-stock--out">Out of stock</span>;
  if (qty > stock) return <span className="ph-stock ph-stock--low">Only {stock} in stock</span>;
  return <span className="ph-stock ph-stock--ok">{stock} in stock</span>;
}

// One row per patient (per branch) — all their medicines live inside.
function buildGroups(items) {
  const map = new Map();
  items.forEach((it) => {
    const key = `${it.patient}|${it.branch_name || ""}`;
    if (!map.has(key)) {
      map.set(key, {
        key, patient: it.patient, patient_name: it.patient_name,
        hospital_number: it.patient_hospital_number, branch_name: it.branch_name, items: [],
      });
    }
    map.get(key).items.push(it);
  });
  return [...map.values()];
}

function MedCell({ items }) {
  const first = items[0];
  return (
    <div>
      <div className="ph-strong">
        {first.medicine_name}
        {items.length > 1 && <span className="ph-more">+{items.length - 1} more</span>}
      </div>
      <div className="ph-muted">{first.medicine_category || "—"}</div>
    </div>
  );
}

export default function Pharmacy() {
  const [tab, setTab] = useState("pending");
  const [prescriptions, setPrescriptions] = useState([]);
  const [awaitingPayment, setAwaitingPayment] = useState([]);
  const [readyToComplete, setReadyToComplete] = useState([]);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  // list controls
  const [q, setQ] = useState("");
  const [branchF, setBranchF] = useState("");
  const [medF, setMedF] = useState("");
  const [statusF, setStatusF] = useState("");
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(10);
  const [menuKey, setMenuKey] = useState(null);

  // patient modal
  const [openKey, setOpenKey] = useState(null);
  const [selected, setSelected] = useState({});
  const [qty, setQty] = useState({});
  const [payMethod, setPayMethod] = useState("CASH");
  const [unavail, setUnavail] = useState(null); // { id, reason }
  const [busyId, setBusyId] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [modalError, setModalError] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const [editing, setEditing] = useState(null);

  useEffect(() => { loadAll(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setPage(1); }, [tab, q, branchF, medF, statusF, perPage]);
  useEffect(() => {
    if (!menuKey) return;
    const close = () => setMenuKey(null);
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [menuKey]);

  const loadAll = async (silent = false) => {
    silent ? setRefreshing(true) : setLoading(true);
    setError("");
    try {
      const [presData, dispData, historyData] = await Promise.all([
        getPrescriptions({ is_dispensed: false, page_size: 100 }),
        getPendingCompletionDispenses(),
        getDispenses({ page_size: 100 }),
      ]);
      const allHistory = asList(historyData);
      setHistory(allHistory);
      setReadyToComplete(asList(dispData));
      setAwaitingPayment(allHistory.filter((d) => d.status === "PENDING_PAYMENT" && d.invoice_status !== "PAID"));
      const prepared = new Set(allHistory.map((d) => d.prescription));
      setPrescriptions(asList(presData).filter((p) => !p.is_locked && !prepared.has(p.id)));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  // ---- grouped data per tab ----
  const pendingGroups = useMemo(() => buildGroups(prescriptions).map((g) => ({
    ...g, status: g.items.some((i) => !i.is_unavailable) ? "Pending" : "Not in stock",
  })), [prescriptions]);
  const awaitingGroups = useMemo(() => buildGroups(awaitingPayment).map((g) => ({
    ...g, balance: sum(g.items, (i) => i.invoice_balance),
    status: g.items.some((i) => i.invoice_status === "PARTIAL") ? "Partially paid" : "Unpaid",
  })), [awaitingPayment]);
  const readyGroups = useMemo(() => buildGroups(readyToComplete).map((g) => ({
    ...g, balance: sum(g.items, (i) => i.invoice_balance),
    status: g.items.every((i) => i.invoice_status === "PAID") ? "Paid" : "Unpaid",
  })), [readyToComplete]);
  const groupsByTab = { pending: pendingGroups, awaiting: awaitingGroups, ready: readyGroups };

  const pendingCount = prescriptions.filter((p) => !p.is_unavailable).length;
  const last7 = history.filter((d) => d.dispensed_at && Date.now() - new Date(d.dispensed_at) <= WEEK_MS).length;
  const counts = { pending: pendingCount, awaiting: awaitingPayment.length, ready: readyToComplete.length, history: history.length };
  const cardCounts = { ...counts, history: last7 };

  // ---- filtering ----
  const isHistory = tab === "history";
  const rows = useMemo(() => {
    const base = isHistory
      ? history.map((d) => ({
          ...d, key: d.id, items: [d], hospital_number: d.patient_hospital_number,
          status: DISPENSE_LABEL[d.status] || d.status,
        }))
      : groupsByTab[tab] || [];
    const needle = q.trim().toLowerCase();
    return base.filter((g) => {
      if (tab === "pending" && !statusF && g.status === "Not in stock") return false;
      if (branchF && g.branch_name !== branchF) return false;
      if (medF && !g.items.some((i) => i.medicine_name === medF)) return false;
      if (statusF && g.status !== statusF) return false;
      if (!needle) return true;
      return [g.patient_name, g.hospital_number, g.branch_name, ...g.items.map((i) => i.medicine_name)]
        .join(" ").toLowerCase().includes(needle);
    });
  }, [tab, q, branchF, medF, statusF, history, pendingGroups, awaitingGroups, readyGroups]); // eslint-disable-line react-hooks/exhaustive-deps

  const optionSource = useMemo(() => (isHistory ? history.map((d) => ({ ...d, items: [d], status: DISPENSE_LABEL[d.status] || d.status })) : groupsByTab[tab] || []),
    [tab, history, pendingGroups, awaitingGroups, readyGroups]); // eslint-disable-line react-hooks/exhaustive-deps
  const branchOptions = [...new Set(optionSource.map((g) => g.branch_name).filter(Boolean))].sort();
  const medOptions = [...new Set(optionSource.flatMap((g) => g.items.map((i) => i.medicine_name)).filter(Boolean))].sort();
  const statusOptions = [...new Set(optionSource.map((g) => g.status))];

  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / perPage));
  const cur = Math.min(page, pages);
  const start = (cur - 1) * perPage;
  const pageRows = rows.slice(start, start + perPage);
  const hasFilters = q || branchF || medF || statusF;
  const clearFilters = () => { setQ(""); setBranchF(""); setMedF(""); setStatusF(""); };
  const switchTab = (key) => { setTab(key); clearFilters(); };

  // ---- modal helpers ----
  const activeGroup = openKey ? (groupsByTab[tab] || []).find((g) => g.key === openKey) : null;
  const isActionable = (it) => !it.is_unavailable && it.branch_stock !== 0;
  const isSel = (it) => selected[it.id] ?? isActionable(it);
  const getQty = (it) => qty[it.id] ?? it.quantity;

  // Running total of the medicines currently ticked. Uses the doctor's custom
  // line amount when one was set, otherwise the normal unit price.
  const billTotal = activeGroup
    ? activeGroup.items
        .filter((it) => isActionable(it) && isSel(it))
        .reduce((s, it) => s + lineTotal(it, getQty(it)), 0)
    : 0;

  // Quick-edit a medicine's normal price from the prescription row.
  const savePrice = async (it, value) => {
    setBusyId(it.id); setModalError("");
    try {
      await updateMedicine(it.medicine, { unit_price: value });
      await loadAll(true);
    } catch (err) {
      setModalError(err.message);
      throw err; // keeps the inline editor open
    } finally { setBusyId(null); }
  };

  // Correct this branch's stock of a medicine to the quantity the pharmacist
  // actually counted (e.g. system says 9, shelf has 60). The backend records
  // the change in the stock ledger (who / when / old -> new).
  const saveStock = async (it, value) => {
    setBusyId(it.id); setModalError("");
    try {
      await setMedicineStock(it.medicine, {
        quantity: value,
        reason: "Stock count during dispensing",
        // Only used for Group Admins (branch-scoped users always use their own branch)
        ...(it.branch ? { branch: it.branch } : {}),
      });
      await loadAll(true);
    } catch (err) {
      setModalError(err.message);
      throw err; // keeps the inline editor open
    } finally { setBusyId(null); }
  };

  const closeModal = () => {
    if (submitting) return;
    setOpenKey(null); setSelected({}); setQty({}); setUnavail(null);
    setModalError(""); setShowHistory(false); setPayMethod("CASH");
  };

  const submitPrepare = async () => {
    const chosen = activeGroup.items.filter((it) => isActionable(it) && isSel(it));
    if (!chosen.length) return setModalError("Select at least one medicine to prepare.");
    setSubmitting(true); setModalError("");
    const failures = [];
    for (const it of chosen) {
      try {
        await prepareDispense({ prescription: it.id, quantity_dispensed: Number(getQty(it)), payment_method: payMethod });
      } catch (err) { failures.push(`${it.medicine_name}: ${err.message}`); }
    }
    setSubmitting(false);
    await loadAll(true);
    if (failures.length) setModalError(failures.join(" • "));
    else closeModal();
  };

  const completeItems = async (items) => {
    setSubmitting(true); setModalError("");
    const failures = [];
    for (const it of items) {
      try { await completeDispense(it.id); } catch (err) { failures.push(`${it.medicine_name}: ${err.message}`); }
    }
    setSubmitting(false);
    await loadAll(true);
    if (failures.length) setModalError(failures.join(" • "));
  };

  const confirmUnavailable = async () => {
    setBusyId(unavail.id); setModalError("");
    try {
      await markPrescriptionUnavailable(unavail.id, unavail.reason);
      setUnavail(null);
      await loadAll(true);
    } catch (err) { setModalError(err.message); } finally { setBusyId(null); }
  };

  const restore = async (id) => {
    setBusyId(id); setModalError("");
    try { await restorePrescriptionAvailability(id); await loadAll(true); }
    catch (err) { setModalError(err.message); } finally { setBusyId(null); }
  };

  if (loading) return <LoadingSpinner />;

  const cta = tab === "pending" ? "Prepare" : tab === "ready" ? "Complete" : "View";
  const colSpan = isHistory ? 10 : tab === "pending" ? 7 : 8;

  return (
    <div className="ph-page">
      <style>{`
        .ph-page{--ph-accent:var(--primary,#0e7c86);--ph-ink:#0f2a3d;--ph-muted:#64748b;--ph-line:#e5eaf0;color:var(--ph-ink)}
        .ph-shell{background:#fff;border:1px solid var(--ph-line);border-radius:20px;padding:22px;box-shadow:0 6px 24px rgba(15,42,61,.06)}
        .ph-btn{display:inline-flex;align-items:center;gap:6px;height:40px;padding:0 16px;border-radius:10px;border:1px solid #cfd8e1;background:#fff;color:var(--ph-ink);font-weight:600;font-size:.88rem;cursor:pointer;white-space:nowrap}
        .ph-btn:hover:not(:disabled){background:#f4f8fa}
        .ph-btn:disabled{opacity:.55;cursor:not-allowed}
        .ph-btn--sm{height:36px;padding:0 14px}
        .ph-btn--xs{height:30px;padding:0 10px;font-size:.78rem;border-radius:8px}
        .ph-btn--primary{background:var(--ph-accent);border-color:var(--ph-accent);color:#fff}
        .ph-btn--primary:hover:not(:disabled){background:var(--ph-accent);filter:brightness(.92)}
        .ph-btn--accent{color:var(--ph-accent);border-color:var(--ph-accent)}
        .ph-btn--danger{color:#b91c1c;border-color:#fca5a5}
        .ph-btn--danger:hover:not(:disabled){background:#fef2f2}
        .ph-spin{animation:ph-spin 1s linear infinite;display:inline-block}
        @keyframes ph-spin{to{transform:rotate(360deg)}}
        .ph-alert{background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;padding:10px 14px;border-radius:12px;margin-bottom:16px;font-size:.88rem}
        .ph-cards{display:grid;grid-template-columns:repeat(4,1fr);gap:16px;margin-bottom:22px}
        .ph-card{display:flex;align-items:center;gap:14px;padding:18px;border-radius:16px;border:1px solid;cursor:pointer;text-align:left;background:none;transition:transform .12s, box-shadow .12s}
        .ph-card:hover{transform:translateY(-2px);box-shadow:0 8px 20px rgba(15,42,61,.08)}
        .ph-card.is-active{box-shadow:0 0 0 2px var(--ph-accent)}
        .ph-card__icon{width:52px;height:52px;border-radius:14px;display:grid;place-items:center;font-size:1.4rem;flex:none}
        .ph-card__title{font-size:.88rem;font-weight:600}
        .ph-card__num{font-size:2rem;font-weight:700;line-height:1.15}
        .ph-card__sub{font-size:.78rem;color:var(--ph-muted);display:flex;align-items:center;gap:6px}
        .ph-card__dot{width:8px;height:8px;border-radius:50%}
        .ph-card__chev{margin-left:auto;color:#94a3b8}
        .ph-card--blue{background:#f1f7fd;border-color:#dbe8f5}.ph-card--blue .ph-card__icon{background:#dbeafe;color:#1d4ed8}.ph-card--blue .ph-card__num{color:#0f3d75}.ph-card--blue .ph-card__dot{background:#2563eb}
        .ph-card--orange{background:#fff8f1;border-color:#fde4cf}.ph-card--orange .ph-card__icon{background:#ffedd5;color:#c2410c}.ph-card--orange .ph-card__num{color:#b45309}.ph-card--orange .ph-card__dot{background:#f97316}
        .ph-card--green{background:#f1faf6;border-color:#cfeedd}.ph-card--green .ph-card__icon{background:#d1fae5;color:#047857}.ph-card--green .ph-card__num{color:#065f46}.ph-card--green .ph-card__dot{background:#10b981}
        .ph-card--purple{background:#f7f5fd;border-color:#e4defa}.ph-card--purple .ph-card__icon{background:#ede9fe;color:#5b21b6}.ph-card--purple .ph-card__num{color:#3b2a8a}.ph-card--purple .ph-card__dot{background:#7c3aed}
        .ph-panel{border:1px solid var(--ph-line);border-radius:16px}
        .ph-tabs{display:flex;gap:6px;overflow-x:auto;border-bottom:1px solid var(--ph-line);padding:0 14px}
        .ph-tab{display:inline-flex;align-items:center;gap:8px;padding:16px 18px;background:none;border:none;border-bottom:3px solid transparent;margin-bottom:-1px;color:var(--ph-muted);font-size:.92rem;font-weight:500;white-space:nowrap;cursor:pointer}
        .ph-tab:hover{color:var(--ph-ink)}
        .ph-tab.is-active{color:var(--ph-accent);border-bottom-color:var(--ph-accent);font-weight:700}
        .ph-tab__count{min-width:24px;padding:1px 8px;border-radius:999px;background:#eef2f6;color:#334155;font-size:.74rem;font-weight:600;text-align:center}
        .ph-tab.is-active .ph-tab__count{background:#d9eef0;color:var(--ph-accent)}
        .ph-body{padding:18px}
        .ph-toolbar{display:flex;flex-wrap:wrap;gap:12px;margin-bottom:16px;align-items:center}
        .ph-search{flex:1 1 280px;position:relative}
        .ph-search i{position:absolute;left:14px;top:50%;transform:translateY(-50%);color:#94a3b8}
        .ph-input,.ph-select{height:42px;border:1px solid #d7dee6;border-radius:10px;background:#fff;font-size:.88rem;color:var(--ph-ink)}
        .ph-input{width:100%;padding:0 14px 0 40px}
        .ph-select{padding:0 12px;min-width:140px}
        .ph-input:focus,.ph-select:focus{outline:2px solid rgba(14,124,134,.25);border-color:var(--ph-accent)}
        .ph-clear{background:none;border:none;color:var(--ph-ink);font-weight:600;font-size:.88rem;cursor:pointer;display:inline-flex;gap:6px;align-items:center;margin-left:auto}
        .ph-clear:disabled{opacity:.4;cursor:default}
        .ph-table-wrap{overflow-x:auto;border:1px solid var(--ph-line);border-radius:12px}
        .ph-table{width:100%;border-collapse:collapse;font-size:.88rem}
        .ph-table th{background:#f6f9fb;text-align:left;padding:14px 16px;font-weight:700;font-size:.82rem;white-space:nowrap}
        .ph-table td{padding:14px 16px;border-top:1px solid var(--ph-line);vertical-align:middle}
        .ph-table tbody tr:hover{background:#fafcfd}
        .ph-table--compact td,.ph-table--compact th{padding:10px 12px}
        .ph-num{color:var(--ph-muted);width:40px}
        .ph-patient{display:flex;align-items:center;gap:12px}
        .ph-avatar{width:42px;height:42px;border-radius:50%;display:grid;place-items:center;font-weight:700;font-size:.82rem;flex:none}
        .ph-avatar--blue{background:#dbeafe;color:#1d4ed8}.ph-avatar--green{background:#d1fae5;color:#047857}.ph-avatar--purple{background:#ede9fe;color:#6d28d9}.ph-avatar--orange{background:#ffedd5;color:#c2410c}.ph-avatar--pink{background:#fce7f3;color:#be185d}
        .ph-strong{font-weight:600}
        .ph-muted{color:var(--ph-muted);font-size:.78rem}
        .ph-more{margin-left:8px;font-size:.72rem;font-weight:600;color:var(--ph-accent);background:#e6f4f5;padding:1px 8px;border-radius:999px}
        .ph-pill{display:inline-flex;align-items:center;gap:6px;padding:4px 12px;border-radius:999px;font-size:.78rem;font-weight:600;white-space:nowrap}
        .ph-pill__dot{width:7px;height:7px;border-radius:50%;background:currentColor}
        .ph-pill--amber{background:#fff1d6;color:#b45309}.ph-pill--blue{background:#dbeafe;color:#1d4ed8}.ph-pill--green{background:#d1fae5;color:#047857}.ph-pill--red{background:#fee2e2;color:#b91c1c}.ph-pill--slate{background:#e2e8f0;color:#475569}
        .ph-actions{display:flex;align-items:center;gap:8px;justify-content:flex-end}
        .ph-actions .btn{height:36px;border-radius:10px;background:#fff;border:1px solid #cfd8e1;color:var(--ph-ink);font-weight:600}
        .ph-icon-btn{width:32px;height:32px;border:none;background:none;border-radius:8px;cursor:pointer;color:#475569}
        .ph-icon-btn:hover{background:#eef2f6}
        .ph-kebab{position:relative}
        .ph-menu{position:absolute;right:0;top:34px;z-index:20;background:#fff;border:1px solid var(--ph-line);border-radius:12px;box-shadow:0 10px 30px rgba(15,42,61,.14);min-width:190px;padding:6px}
        .ph-menu button{display:block;width:100%;text-align:left;padding:9px 12px;border:none;background:none;border-radius:8px;font-size:.85rem;cursor:pointer}
        .ph-menu button:hover{background:#f1f5f9}
        .ph-foot{display:flex;justify-content:space-between;align-items:center;margin-top:16px;gap:12px;flex-wrap:wrap}
        .ph-pager{display:flex;gap:8px;align-items:center}
        .ph-page-btn{min-width:38px;height:38px;border-radius:10px;border:1px solid #d7dee6;background:#fff;cursor:pointer;font-weight:600}
        .ph-page-btn.is-on{background:var(--ph-accent);border-color:var(--ph-accent);color:#fff}
        .ph-page-btn:disabled{opacity:.45;cursor:default}
        .ph-empty{text-align:center;padding:48px 16px;color:var(--ph-muted)}
        .ph-empty i{font-size:2rem;color:#94a3b8}
        .ph-empty h3{margin:10px 0 4px;color:var(--ph-ink);font-size:1.05rem}
        /* patient modal */
        .ph-rx-head{display:flex;align-items:center;gap:12px;margin-bottom:12px}
        .ph-hint{background:#f1f7fd;border:1px solid #dbe8f5;color:#1e3a5f;border-radius:10px;padding:10px 12px;font-size:.82rem;margin-bottom:12px}
        .ph-stock{font-size:.7rem;font-weight:600;padding:2px 8px;border-radius:999px;white-space:nowrap}
        .ph-stock--ok{background:#dcfce7;color:#166534}.ph-stock--low{background:#fef3c7;color:#92400e}.ph-stock--out{background:#fee2e2;color:#991b1b}
        .ph-qty{width:72px;height:34px;border:1px solid #d7dee6;border-radius:8px;padding:0 8px}
        .ph-row-off td{background:#fafafa;color:#94a3b8}
        .ph-reason{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
        .ph-reason input{flex:1 1 260px;height:34px;border:1px solid #d7dee6;border-radius:8px;padding:0 10px}
        .ph-pay{display:flex;align-items:center;gap:10px;margin-top:14px;flex-wrap:wrap}
        .ph-pay select{height:38px;border:1px solid #d7dee6;border-radius:10px;padding:0 12px}
        .modal-dialog.modal-xl{width:66.67vw;max-width:95vw;min-width:min(900px,95vw)}
        .ph-bill-total{margin-left:auto;font-size:1.05rem}
        .ph-price{display:flex;gap:6px;align-items:center}
        .ph-price-edit{display:flex;gap:4px;align-items:center}
        .ph-price-edit .ph-qty{width:88px}
        .ph-stock-cell{display:flex;gap:4px;align-items:center;flex-wrap:wrap}
        .ph-stock-edit{display:flex;flex-direction:column;gap:4px}
        .ph-stock-edit__row{display:flex;gap:4px;align-items:center}
        .ph-stock-edit .ph-qty{width:88px}
        @media (max-width:1100px){.ph-cards{grid-template-columns:repeat(2,1fr)}}
        @media (max-width:560px){.ph-cards{grid-template-columns:1fr}}
      `}</style>

      <div className="page-header">
        <div>
          <div className="page-eyebrow">Pharmacy</div>
          <h1 className="page-title">Prescriptions &amp; Dispensing</h1>
          <p className="page-subtitle">Manage prescriptions and dispensations</p>
        </div>
        <div className="page-header__actions">
          <button className="btn btn-secondary" onClick={() => loadAll(true)} disabled={refreshing}>
            <i className={`bi bi-arrow-clockwise me-1 ${refreshing ? "ph-spin" : ""}`} />
            Refresh
          </button>
        </div>
      </div>

      <div className="ph-shell">
        {error && <div className="ph-alert"><i className="bi bi-exclamation-circle me-1" /> {error}</div>}

        <div className="ph-cards">
          {CARDS.map((c) => (
            <button key={c.key} className={`ph-card ph-card--${c.tone} ${tab === c.key ? "is-active" : ""}`} onClick={() => switchTab(c.key)}>
              <span className="ph-card__icon"><i className={`bi ${c.icon}`} /></span>
              <span>
                <div className="ph-card__title">{c.title}</div>
                <div className="ph-card__num">{cardCounts[c.key]}</div>
                <div className="ph-card__sub"><span className="ph-card__dot" />{c.sub}</div>
              </span>
              <i className="bi bi-chevron-right ph-card__chev" />
            </button>
          ))}
        </div>

        <div className="ph-panel">
          <div className="ph-tabs" role="tablist">
            {TABS.map((t) => (
              <button key={t.key} type="button" role="tab" aria-selected={tab === t.key}
                className={`ph-tab ${tab === t.key ? "is-active" : ""}`} onClick={() => switchTab(t.key)}>
                <i className={`bi ${t.icon}`} /> {t.label}
                <span className="ph-tab__count">{counts[t.key]}</span>
              </button>
            ))}
          </div>

          <div className="ph-body">
            <div className="ph-toolbar">
              <div className="ph-search">
                <i className="bi bi-search" />
                <input className="ph-input" placeholder="Search by patient name, branch, medicine, or ID..."
                  value={q} onChange={(e) => setQ(e.target.value)} />
              </div>
              <select className="ph-select" value={branchF} onChange={(e) => setBranchF(e.target.value)}>
                <option value="">All Branches</option>
                {branchOptions.map((b) => <option key={b} value={b}>{b}</option>)}
              </select>
              <select className="ph-select" value={medF} onChange={(e) => setMedF(e.target.value)}>
                <option value="">All Medicines</option>
                {medOptions.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
              <select className="ph-select" value={statusF} onChange={(e) => setStatusF(e.target.value)}>
                <option value="">All Status</option>
                {statusOptions.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
              <button className="ph-clear" onClick={clearFilters} disabled={!hasFilters}>
                <i className="bi bi-sliders" /> Clear
              </button>
            </div>

            <div className="ph-table-wrap">
              <table className="ph-table">
                <thead>
                  <tr>
                    <th>#</th><th>Patient</th><th>Branch</th><th>Medicine</th>
                    {isHistory ? (<><th>Qty</th><th>Method</th><th>Status</th><th>Dispensed</th><th>Completed</th></>) : (
                      <>
                        <th>Items</th>
                        {tab !== "pending" && <th>Balance</th>}
                        <th>Status</th>
                      </>
                    )}
                    <th style={{ textAlign: "right" }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {pageRows.length === 0 && (
                    <tr><td colSpan={colSpan}>
                      <div className="ph-empty">
                        <i className={`bi ${TABS.find((t) => t.key === tab).icon}`} />
                        <h3>{hasFilters ? "No matches" : "Nothing here"}</h3>
                        <div>{hasFilters ? "Try changing or clearing the filters." : "All caught up."}</div>
                      </div>
                    </td></tr>
                  )}
                  {pageRows.map((g, i) => (
                    <tr key={g.key}>
                      <td className="ph-num">{start + i + 1}</td>
                      <td>
                        <div className="ph-patient">
                          <Avatar name={g.patient_name} />
                          <div>
                            <div className="ph-strong">{g.patient_name}</div>
                            <div className="ph-muted">{g.hospital_number || "—"}</div>
                          </div>
                        </div>
                      </td>
                      <td>{g.branch_name || "—"}</td>
                      <td><MedCell items={g.items} /></td>
                      {isHistory ? (
                        <>
                          <td>{g.quantity_dispensed}</td>
                          <td>{g.payment_method}</td>
                          <td><Pill tone={DISPENSE_TONE[g.items[0].status] || "slate"}>{g.status}</Pill></td>
                          <td>{g.dispensed_at ? formatDateTime(g.dispensed_at) : "—"}</td>
                          <td>{g.completed_at ? formatDateTime(g.completed_at) : "—"}</td>
                        </>
                      ) : (
                        <>
                          <td>{g.items.length}</td>
                          {tab !== "pending" && <td className="ph-strong">{formatCurrency(g.balance)}</td>}
                          <td><Pill tone={GROUP_TONE[g.status] || "slate"}>{g.status}</Pill></td>
                        </>
                      )}
                      <td>
                        <div className="ph-actions">
                          <PatientHistoryButton patientId={g.patient} patientName={g.patient_name} label="History" />
                          {!isHistory && (
                            <>
                              <button className="ph-btn ph-btn--primary ph-btn--sm" onClick={() => setOpenKey(g.key)}>
                                <i className={`bi ${tab === "pending" && g.status === "Pending" ? "bi-play-circle" : "bi-eye"}`} />
                                {tab === "pending" && g.status !== "Pending" ? "View" : cta}
                              </button>
                              <div className="ph-kebab" onClick={(e) => e.stopPropagation()}>
                                <button className="ph-icon-btn" aria-label="More" onClick={() => setMenuKey(menuKey === g.key ? null : g.key)}>
                                  <i className="bi bi-three-dots-vertical" />
                                </button>
                                {menuKey === g.key && (
                                  <div className="ph-menu">
                                    <button onClick={() => { setOpenKey(g.key); setMenuKey(null); }}>View all medicines</button>
                                    <button onClick={() => { navigator.clipboard?.writeText(g.hospital_number || ""); setMenuKey(null); }}>Copy patient number</button>
                                  </div>
                                )}
                              </div>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="ph-foot">
              <span className="ph-muted" style={{ fontSize: ".85rem" }}>
                {total === 0 ? "No results" : `Showing ${start + 1}–${Math.min(start + perPage, total)} of ${total} ${isHistory ? "dispenses" : "patients"}`}
              </span>
              <div className="ph-pager">
                <button className="ph-page-btn" disabled={cur <= 1} onClick={() => setPage(cur - 1)}><i className="bi bi-chevron-left" /></button>
                <span className="ph-page-btn is-on" style={{ display: "grid", placeItems: "center" }}>{cur}</span>
                <button className="ph-page-btn" disabled={cur >= pages} onClick={() => setPage(cur + 1)}><i className="bi bi-chevron-right" /></button>
                <select className="ph-select" style={{ minWidth: 110 }} value={perPage} onChange={(e) => setPerPage(Number(e.target.value))}>
                  {[10, 20, 50].map((n) => <option key={n} value={n}>{n} / page</option>)}
                </select>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ---------- Patient medicines modal (hidden while the edit dialog is open) ---------- */}
      <Modal
        show={!!activeGroup && !editing}
        onClose={closeModal}
        title={tab === "pending" ? "Prepare Dispense" : tab === "ready" ? "Complete Dispense" : "Awaiting Payment"}
        size="xl"
        footer={activeGroup && (
          <>
            <button type="button" className="btn btn-secondary" onClick={closeModal} disabled={submitting}>Close</button>
            {tab === "pending" && (
              <button type="button" className="btn btn-primary" onClick={submitPrepare} disabled={submitting}>
                {submitting ? "Preparing..." : `Prepare & bill (${activeGroup.items.filter((it) => isActionable(it) && isSel(it)).length})`}
              </button>
            )}
            {tab === "ready" && (
              <button type="button" className="btn btn-success" onClick={() => completeItems(activeGroup.items)} disabled={submitting}>
                {submitting ? "Completing..." : `Complete all (${activeGroup.items.length})`}
              </button>
            )}
          </>
        )}
      >
        {activeGroup && (
          <>
            <div className="ph-rx-head">
              <Avatar name={activeGroup.patient_name} />
              <div>
                <div className="ph-strong" style={{ fontSize: "1.05rem" }}>{activeGroup.patient_name}</div>
                <div className="ph-muted">{activeGroup.hospital_number || "—"} · {activeGroup.branch_name || "—"}</div>
              </div>
            </div>
            {modalError && <div className="ph-alert">{modalError}</div>}

            {tab === "pending" && (
              <div className="ph-hint">
                <i className="bi bi-info-circle me-1" />
                Check the <strong>unit price</strong> and <strong>total</strong> of each medicine. If the doctor agreed a
                <strong> custom price</strong> for a line, it is shown here and used for billing. Otherwise, if a price is wrong, click the
                pencil next to it to correct it before billing. If the <strong>stock</strong> shown is wrong (for example the system says 9 but you
                counted 60), click the pencil next to the stock badge and enter the quantity you counted. Tick the medicines you have and prepare
                them together — the invoice uses the price for the payment method chosen below. Stock is <strong>not</strong> deducted yet.
                Medicines you don't stock: use
                <strong> Not in stock</strong> — they are not billed, and the patient is advised to buy them at another pharmacy.
              </div>
            )}
            {tab === "awaiting" && (
              <div className="ph-hint"><i className="bi bi-info-circle me-1" />Prepared and invoiced but not paid in full — direct the patient to Billing.</div>
            )}
            {tab === "ready" && (
              <div className="ph-hint"><i className="bi bi-info-circle me-1" />Completing deducts stock via FEFO batch selection.</div>
            )}

            <div className="ph-table-wrap">
              {tab === "pending" ? (
                <table className="ph-table ph-table--compact">
                  <thead>
                    <tr>
                      <th /><th>Medicine</th><th>Dosage</th><th>Prescribed</th><th>Dispense</th>
                      <th>Unit price</th><th>Total</th><th>Stock</th><th style={{ textAlign: "right" }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeGroup.items.map((it) => (
                      <PendingRow key={it.id} it={it}
                        checked={isActionable(it) && isSel(it)} disabled={!isActionable(it)}
                        qty={getQty(it)} busy={busyId === it.id} unavail={unavail}
                        onCheck={(v) => setSelected((s) => ({ ...s, [it.id]: v }))}
                        onQty={(v) => setQty((s) => ({ ...s, [it.id]: v }))}
                        onSavePrice={(v) => savePrice(it, v)}
                        onSaveStock={(v) => saveStock(it, v)}
                        onEdit={() => setEditing(it)}
                        onUnavail={() => setUnavail({ id: it.id, reason: "Not in stock — please buy at another pharmacy." })}
                        onReason={(reason) => setUnavail((u) => ({ ...u, reason }))}
                        onCancelUnavail={() => setUnavail(null)}
                        onConfirmUnavail={confirmUnavailable}
                        onRestore={() => restore(it.id)}
                      />
                    ))}
                  </tbody>
                </table>
              ) : (
                <table className="ph-table ph-table--compact">
                  <thead>
                    <tr><th>Medicine</th><th>Qty</th><th>Method</th><th>Invoice</th><th>Balance</th>{tab === "ready" && <th />}</tr>
                  </thead>
                  <tbody>
                    {activeGroup.items.map((d) => (
                      <tr key={d.id}>
                        <td><div className="ph-strong">{d.medicine_name}</div><div className="ph-muted">{d.medicine_category || ""}</div></td>
                        <td>{d.quantity_dispensed}</td>
                        <td>{d.payment_method}</td>
                        <td><Pill tone={d.invoice_status === "PAID" ? "green" : d.invoice_status === "PARTIAL" ? "blue" : "amber"}>{d.invoice_status}</Pill></td>
                        <td>{formatCurrency(d.invoice_balance)}</td>
                        {tab === "ready" && (
                          <td style={{ textAlign: "right" }}>
                            <button className="ph-btn ph-btn--primary ph-btn--xs" disabled={submitting} onClick={() => completeItems([d])}>Complete</button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            {tab === "pending" && (
              <div className="ph-pay">
                <label className="ph-strong" htmlFor="ph-pay-method">Payment method</label>
                <select id="ph-pay-method" value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
                  <option value="CASH">Cash</option>
                  <option value="MPESA">M-Pesa</option>
                  <option value="CARD">Card</option>
                  <option value="INSURANCE">Insurance</option>
                </select>
                <span className="ph-strong ph-bill-total">Total to bill: {formatCurrency(billTotal)}</span>
              </div>
            )}

            <div style={{ marginTop: 14 }}>
              <button type="button" className="ph-btn ph-btn--sm" onClick={() => setShowHistory((v) => !v)}>
                <i className={`bi ${showHistory ? "bi-chevron-up" : "bi-clock-history"}`} />
                {showHistory ? "Hide previous consultations" : "View previous consultations"}
              </button>
              {showHistory && (
                <div style={{ marginTop: 12 }}>
                  <PatientConsultationHistory patientId={activeGroup.patient} title="Previous Consultations" />
                </div>
              )}
            </div>
          </>
        )}
      </Modal>

      <PrescriptionModal
        show={!!editing}
        prescription={editing}
        onClose={() => setEditing(null)}
        onSaved={(saved) => {
          const id = saved?.id ?? editing?.id;
          if (id) setQty((s) => { const n = { ...s }; delete n[id]; return n; });
          loadAll(true);
        }}
      />
    </div>
  );
}

function PendingRow({
  it, checked, disabled, qty, busy, unavail, onCheck, onQty, onSavePrice, onSaveStock, onEdit, onUnavail, onReason,
  onCancelUnavail, onConfirmUnavail, onRestore,
}) {
  const asking = unavail?.id === it.id;
  // If the doctor agreed a custom total for this line, use it (scaled to the
  // quantity being dispensed); otherwise fall back to the medicine's unit price.
  const isCustom = it.line_amount != null;
  const unitPrice = effectiveUnitPrice(it);
  const total = lineTotal(it, qty);

  const [editingPrice, setEditingPrice] = useState(false);
  const [priceVal, setPriceVal] = useState("");

  const [editingStock, setEditingStock] = useState(false);
  const [stockVal, setStockVal] = useState("");

  const startEdit = () => { setPriceVal(String(unitPrice)); setEditingPrice(true); };
  const commit = async () => {
    const v = Number(priceVal);
    if (!(v > 0)) return;
    try { await onSavePrice(v); setEditingPrice(false); } catch { /* error is shown in the modal */ }
  };

  // Stock correction: the pharmacist types the quantity actually counted on the shelf.
  const startStockEdit = () => { setStockVal(String(it.branch_stock ?? 0)); setEditingStock(true); };
  const commitStock = async () => {
    if (stockVal === "") return;
    const v = Number(stockVal);
    if (!Number.isInteger(v) || v < 0) return;
    if (v === Number(it.branch_stock ?? 0)) { setEditingStock(false); return; } // nothing changed
    try { await onSaveStock(v); setEditingStock(false); } catch { /* error is shown in the modal */ }
  };

  return (
    <>
      <tr className={it.is_unavailable ? "ph-row-off" : ""}>
        <td><input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onCheck(e.target.checked)} /></td>
        <td>
          <div className="ph-strong">{it.medicine_name}</div>
          <div className="ph-muted">{[it.medicine_category, `${it.frequency || ""} ${it.duration || ""}`.trim()].filter(Boolean).join(" · ")}</div>
        </td>
        <td>{it.dosage}</td>
        <td>{it.quantity}</td>
        <td>
          {it.is_unavailable ? "—" : (
            <input className="ph-qty" type="number" min="1" value={qty} disabled={disabled}
              onChange={(e) => onQty(e.target.value)} />
          )}
        </td>
        <td>
          {it.is_unavailable ? "—" : editingPrice ? (
            <div className="ph-price-edit">
              <input className="ph-qty" type="number" min="0.01" step="0.01" autoFocus value={priceVal}
                onChange={(e) => setPriceVal(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") commit(); if (e.key === "Escape") setEditingPrice(false); }} />
              <button className="ph-btn ph-btn--xs ph-btn--primary" disabled={busy} onClick={commit}>Save</button>
              <button className="ph-btn ph-btn--xs" disabled={busy} onClick={() => setEditingPrice(false)}>✕</button>
            </div>
          ) : (
            <div className="ph-price">
              <div>
                <div className="ph-strong">{formatCurrency(unitPrice)}</div>
                <div className="ph-muted">{isCustom ? "custom price" : "per unit"}</div>
              </div>
              {/* The medicine's list price is ignored when a custom amount is set, so no pencil there. */}
              {!isCustom && (
                <button className="ph-icon-btn" title="Edit medicine price" onClick={startEdit}>
                  <i className="bi bi-pencil-square" />
                </button>
              )}
            </div>
          )}
        </td>
        <td className="ph-strong">{it.is_unavailable ? "—" : formatCurrency(total)}</td>
        <td>
          {it.is_unavailable ? (
            <Pill tone="red">Not stocked — buy elsewhere</Pill>
          ) : editingStock ? (
            <div className="ph-stock-edit">
              <div className="ph-muted">Quantity counted:</div>
              <div className="ph-stock-edit__row">
                <input className="ph-qty" type="number" min="0" step="1" autoFocus value={stockVal}
                  onChange={(e) => setStockVal(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") commitStock(); if (e.key === "Escape") setEditingStock(false); }} />
                <button className="ph-btn ph-btn--xs ph-btn--primary" disabled={busy} onClick={commitStock}>
                  {busy ? "..." : "Save"}
                </button>
                <button className="ph-btn ph-btn--xs" disabled={busy} onClick={() => setEditingStock(false)}>✕</button>
              </div>
            </div>
          ) : (
            <div className="ph-stock-cell">
              <StockBadge stock={it.branch_stock} qty={Number(qty)} />
              <button className="ph-icon-btn" title="Update stock to the quantity you counted" onClick={startStockEdit}>
                <i className="bi bi-pencil-square" />
              </button>
            </div>
          )}
        </td>
        <td>
          <div className="ph-actions">
            {it.is_unavailable ? (
              <button className="ph-btn ph-btn--xs" disabled={busy} onClick={onRestore}>Restore</button>
            ) : (
              <button className="ph-btn ph-btn--xs ph-btn--danger" disabled={busy} onClick={onUnavail}>Not in stock</button>
            )}
            <button className="ph-btn ph-btn--xs ph-btn--accent" onClick={onEdit}><i className="bi bi-pencil" /> Edit</button>
          </div>
        </td>
      </tr>
      {asking && (
        <tr>
          <td colSpan={9}>
            <div className="ph-reason">
              <span className="ph-muted">Note for the patient / consultation form:</span>
              <input value={unavail.reason} onChange={(e) => onReason(e.target.value)} maxLength={255} />
              <button className="ph-btn ph-btn--xs ph-btn--danger" disabled={busy} onClick={onConfirmUnavail}>Confirm — don't bill</button>
              <button className="ph-btn ph-btn--xs" onClick={onCancelUnavail}>Cancel</button>
            </div>
          </td>
        </tr>
      )}
      {it.is_unavailable && it.unavailable_reason && (
        <tr className="ph-row-off"><td /><td colSpan={8} className="ph-muted">{it.unavailable_reason}</td></tr>
      )}
    </>
  );
}