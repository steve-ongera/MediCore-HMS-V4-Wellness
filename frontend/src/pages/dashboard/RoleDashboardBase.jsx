//src/pages/dashboard/RoleDashboardBase.jsx
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  ResponsiveContainer, LineChart, Line, BarChart, Bar, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend,
} from "recharts";
import { getMyDashboard } from "../../services/api";
import { formatDisplayValue } from "../../utils/formatters";
import StaffRevenueTable from "./StaffRevenueTable";

const COLORS = ["#4f46e5", "#16a34a", "#0891b2", "#d97706", "#dc2626", "#64748b", "#9333ea", "#0d9488"];

// Metric card styling: compact version, identical to the summary cards on the Payments page.
const METRIC_CARD_CSS = `
  .pf-summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:14px}
  .dm-card{background:var(--bg-card,#fff);border:1px solid #e6ebf1;border-radius:10px;padding:12px 14px;box-shadow:0 1px 2px rgba(15,23,42,.04);display:flex;flex-direction:column;gap:8px;transition:border-color .15s,box-shadow .15s}
  .dm-card:hover{border-color:#d3dbe5;box-shadow:0 4px 14px rgba(15,23,42,.06)}
  .dm-card__top{display:flex;align-items:center;justify-content:space-between;gap:8px}
  .dm-card__label{font-size:.75rem;font-weight:500;color:#64748b;line-height:1.3}
  .dm-card__icon{width:28px;height:28px;border-radius:8px;display:grid;place-items:center;font-size:.9rem;flex:none}
  .dm-card__num{font-size:1.15rem;font-weight:700;line-height:1;letter-spacing:-.02em;color:#0f172a;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
  .dm-card__sub{font-size:.7rem;color:#64748b;line-height:1.3;padding-top:8px;border-top:1px solid #eef2f6}
  .dm-card--primary .dm-card__icon{background:#eaf1ff;color:#2f5fd0}
  .dm-card--success .dm-card__icon{background:#e7f6ee;color:#157a4b}
  .dm-card--warning .dm-card__icon{background:#fdf1dd;color:#b26a00}
  .dm-card--danger .dm-card__icon{background:#fdecec;color:#b42318}
  .dm-card--info .dm-card__icon{background:#e6f5f8;color:#0e7490}
  .dm-card--secondary .dm-card__icon{background:#eef1f5;color:#52607a}
`;

// The role-dashboard API only returns { label, value } per card, so the icon
// and colour are picked from keywords in the label. If the backend ever sends
// `icon`, `variant` or `sub` (or `subtitle`) on a card, those win.
const CARD_STYLE_RULES = [
  { match: /unpaid|outstanding|overdue|refund|debt|critical|expired/i, icon: "bi-cash-coin", variant: "danger" },
  { match: /revenue|cash|payment|sales|income|collected|amount|till/i, icon: "bi-cash-stack", variant: "success" },
  { match: /stock|alert|low|reorder|expiry/i, icon: "bi-exclamation-triangle", variant: "warning" },
  { match: /queue|waiting|pending|await|request/i, icon: "bi-hourglass-split", variant: "warning" },
  { match: /bed|ward|admission|admitted|inpatient|occupan/i, icon: "bi-hospital", variant: "secondary" },
  { match: /lab|test|sample|specimen|radiology|scan|imaging/i, icon: "bi-droplet-half", variant: "info" },
  { match: /invoice|bill|claim|receipt/i, icon: "bi-receipt-cutoff", variant: "primary" },
  { match: /patient|people|member|staff|employee|donor/i, icon: "bi-people", variant: "primary" },
  { match: /visit|consult|appointment|triage|session/i, icon: "bi-clipboard2-pulse", variant: "primary" },
  { match: /drug|medicine|pharmac|inventory|item|dispens/i, icon: "bi-capsule", variant: "info" },
];
const FALLBACK_VARIANTS = ["primary", "success", "info", "warning", "secondary"];

function getCardStyle(card, index) {
  const rule = CARD_STYLE_RULES.find((r) => r.match.test(card.label || ""));
  return {
    icon: card.icon || rule?.icon || "bi-graph-up-arrow",
    variant: card.variant || rule?.variant || FALLBACK_VARIANTS[index % FALLBACK_VARIANTS.length],
  };
}

function MetricCard({ icon, variant = "primary", label, value, sub }) {
  return (
    <div className={`dm-card dm-card--${variant}`}>
      <div className="dm-card__top">
        <span className="dm-card__label">{label}</span>
        <span className="dm-card__icon"><i className={`bi ${icon}`} /></span>
      </div>
      <div className="dm-card__num">{value}</div>
      {sub && <div className="dm-card__sub">{sub}</div>}
    </div>
  );
}

// Formats numeric chart values (tooltips, axis ticks) with comma separators
const formatChartValue = (value) => {
  const num = Number(value);
  return isNaN(num) ? value : num.toLocaleString("en-US");
};

export default function RoleDashboardBase({
  eyebrow,
  title,
  subtitle,
  quickActions,
  showStaffRevenue = false, // owner-only "Today's Revenue by Staff" table (pass on the doctor dashboard)
}) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => { load(); }, []);

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const result = await getMyDashboard();
      setData(result);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="loading-screen">
        <div className="spinner spinner-lg"></div>
        <span className="loading-screen__label">Loading dashboard...</span>
      </div>
    );
  }
  if (error) {
    return (
      <div className="card" style={{ padding: "var(--space-6)", textAlign: "center" }}>
        <div className="text-danger font-semibold">Error loading dashboard</div>
        <p className="text-sm text-muted" style={{ marginTop: "var(--space-2)" }}>{error}</p>
        <button className="btn btn-primary mt-4" onClick={load}>Retry</button>
      </div>
    );
  }
  if (!data) return null;

  const { cards = [], line, bar, pie, branch_name } = data;

  return (
    <>
      <style>{METRIC_CARD_CSS}</style>

      <div className="page-header">
        <div>
          <div className="page-eyebrow">{eyebrow}</div>
          <h1 className="page-title">{title}</h1>
          <p className="page-subtitle" style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", flexWrap: "wrap" }}>
            {subtitle}
            {branch_name && (
              <span className="tag" style={{ fontWeight: 600 }}>
                
                {branch_name}
              </span>
            )}
          </p>
        </div>
        <div className="page-header__actions">
          <button className="btn btn-secondary" onClick={load}>
            <i className="bi bi-arrow-clockwise me-1"></i> Refresh
          </button>
        </div>
      </div>

      <div className="pf-summary" style={{ marginBottom: "var(--space-6)" }}>
        {cards.map((c, i) => {
          const { icon, variant } = getCardStyle(c, i);
          return (
            <MetricCard
              key={c.label}
              icon={icon}
              variant={variant}
              label={c.label}
              value={formatDisplayValue(c.value)}
              sub={c.sub || c.subtitle}
            />
          );
        })}
      </div>

      {/* Owner-only, full-width (12 x 12) table: revenue generated today per staff member.
          The component renders nothing for anyone the backend refuses (403). */}
      {showStaffRevenue && <StaffRevenueTable />}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: "var(--space-6)", marginBottom: "var(--space-6)" }}>
        {line && (
          <div className="card">
            <div className="card-header"><h5 className="card-title">{line.title}</h5></div>
            <div className="card-body">
              <ResponsiveContainer width="100%" height={260}>
                <LineChart data={line.data}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                  <YAxis tickFormatter={formatChartValue} />
                  <Tooltip formatter={formatChartValue} />
                  <Line type="monotone" dataKey="value" stroke="#4f46e5" strokeWidth={2} dot={{ r: 3 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}

        {bar && (
          <div className="card">
            <div className="card-header"><h5 className="card-title">{bar.title}</h5></div>
            <div className="card-body">
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={bar.data}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="name" tick={{ fontSize: 10 }} interval={0} angle={-15} textAnchor="end" height={50} />
                  <YAxis tickFormatter={formatChartValue} />
                  <Tooltip formatter={formatChartValue} />
                  <Bar dataKey="value" fill="#16a34a" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}

        {pie && (
          <div className="card">
            <div className="card-header"><h5 className="card-title">{pie.title}</h5></div>
            <div className="card-body">
              <ResponsiveContainer width="100%" height={260}>
                <PieChart>
                  <Pie data={pie.data} dataKey="value" nameKey="name" outerRadius={85} label>
                    {pie.data.map((entry, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                  </Pie>
                  <Tooltip formatter={formatChartValue} />
                  <Legend />
                </PieChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}
      </div>

      <div className="stat-grid">
        {quickActions.map((action) => (
          <Link key={action.to} to={action.to} className="card card-interactive">
            <div className="card-body text-center">
              <div
                className="rounded-full flex items-center justify-center mb-3 mx-auto"
                style={{ width: 48, height: 48, background: "var(--primary-50)" }}
              >
                <i className={`bi ${action.icon}`} style={{ fontSize: "1.25rem", color: "var(--primary-600)" }}></i>
              </div>
              <h6>{action.title}</h6>
              <small className="text-tertiary">{action.desc}</small>
            </div>
          </Link>
        ))}
      </div>
    </>
  );
}