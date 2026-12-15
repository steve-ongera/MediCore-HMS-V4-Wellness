import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "../../context/ToastContext";
import { getMyQueue, callNextInQueue } from "../../services/api";
import StatusBadge from "../../components/StatusBadge";
import LoadingSpinner from "../../components/LoadingSpinner";
import PatientSearch from "../../components/PatientSearch";
import { formatTimeAgo, initials } from "../../utils/formatters";

// ---------------------------------------------------------------------------
// Stat cards — identical styling to the summary cards on the Payments page
// (compact dm-card look), so every role dashboard looks the same.
// ---------------------------------------------------------------------------
const CARD_CSS = `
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

function DashCard({ icon, variant = "primary", label, value, sub }) {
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

export default function DoctorDashboard() {
  const [queue, setQueue] = useState([]);
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState({});

  // Changing this key remounts PatientSearch, which clears its text after a pick
  const [searchKey, setSearchKey] = useState(0);

  const navigate = useNavigate();

  useEffect(() => {
    loadQueue();
    const interval = setInterval(loadQueue, 15000);
    return () => clearInterval(interval);
  }, []);

  const loadQueue = async () => {
    try {
      const data = await getMyQueue("DOCTOR");
      setQueue(data || []);
    } catch (err) {
      toast.error(err.message || "Failed to load doctor queue");
    } finally {
      setLoading(false);
    }
  };

  const handleSelectPatient = (patient) => {
    const existingInQueue = queue.find((q) => q.patient === patient.id);
    if (existingInQueue) {
      if (existingInQueue.status === "WAITING_DOCTOR" || existingInQueue.status === "WAITING") {
        handleStartConsultation(existingInQueue.id);
      } else if (existingInQueue.status === "CONSULTING" || existingInQueue.status === "PAUSED") {
        handleContinueConsultation(existingInQueue);
      } else {
        toast.info(`Patient is ${existingInQueue.status.toLowerCase()}`);
      }
    } else {
      toast.info("Patient is not in your queue. Please register a visit first.");
    }
    setSearchKey((k) => k + 1);
  };

  const handleStartConsultation = async (entryId) => {
    setProcessing((prev) => ({ ...prev, [entryId]: true }));
    try {
      await callNextInQueue(entryId);
      const entry = queue.find((e) => e.id === entryId);
      toast.success(`Starting consultation with ${entry?.patient_name}`);
      navigate(`/doctor/consultation/${entry?.visit}`);
    } catch (err) {
      toast.error(err.message || "Failed to start consultation");
    } finally {
      setProcessing((prev) => ({ ...prev, [entryId]: false }));
    }
  };

  const handleContinueConsultation = (entry) => {
    navigate(`/doctor/consultation/${entry.visit}`);
  };

  if (loading) return <LoadingSpinner />;

  const waitingCount = queue.filter((e) => e.status === "WAITING_DOCTOR" || e.status === "WAITING").length;
  const consultingCount = queue.filter((e) => e.status === "CONSULTING").length;
  const pausedCount = queue.filter((e) => e.status === "PAUSED").length;
  const completedCount = queue.filter((e) => e.status === "COMPLETED").length;

  return (
    <>
      <style>{CARD_CSS}</style>

      <div className="page-header">
        <div>
          <div className="page-eyebrow">Doctor Dashboard</div>
          <h1 className="page-title">My Queue</h1>
          <p className="page-subtitle">Manage your patient consultations</p>
        </div>
        <div className="page-header__actions">
          <button type="button" className="btn btn-secondary" onClick={loadQueue}>
            <i className="bi bi-arrow-clockwise  me-1"></i>
            Refresh
          </button>
        </div>
      </div>

      {/* Stats */}
      <div className="pf-summary">
        <DashCard
          label="Waiting Patients"
          value={waitingCount}
          icon="bi-hourglass-split"
          variant="warning"
          sub="Ready to be seen"
        />
        <DashCard
          label="In Consultation"
          value={consultingCount}
          icon="bi-clipboard2-pulse"
          variant="primary"
          sub="Currently with you"
        />
        <DashCard
          label="Paused"
          value={pausedCount}
          icon="bi-pause-circle"
          variant="warning"
          sub="Consultations on hold"
        />
        <DashCard
          label="Completed Today"
          value={completedCount}
          icon="bi-check-circle"
          variant="success"
          sub="Finished consultations"
        />
      </div>

      <div className="card">
        <div className="card-header">
          <div style={{ flex: 1 }}>
            <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap" }}>
              <h5 className="card-title" style={{ margin: 0 }}>Patient Queue</h5>
              <span className="badge badge-primary">{queue.length} patients</span>
            </div>
          </div>
        </div>
        <div className="card-body" style={{ paddingTop: "var(--space-4)" }}>
          {/* Patient search */}
          <div style={{ marginBottom: "var(--space-4)" }}>
            <PatientSearch
              key={searchKey}
              id="doctor_patient_search"
              label="Find patient"
              showFollowUp={false}
              showSelectedCard={false}
              onSelect={handleSelectPatient}
            />
          </div>

          {/* Queue List */}
          {queue.length === 0 ? (
            <div className="empty-state">
              <div className="empty-state__icon">
                <i className="bi bi-check-circle" style={{ fontSize: "1.5rem" }}></i>
              </div>
              <div className="empty-state__title">No patients in your queue</div>
              <div className="empty-state__desc">New patients will appear here once they're ready for consultation.</div>
            </div>
          ) : (
            <div className="divide-y">
              {queue.map((entry) => (
                <div
                  key={entry.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "var(--space-4) var(--space-5)",
                    borderBottom: "1px solid var(--border-subtle)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
                    <span className="avatar avatar-sm">
                      {initials(entry.patient_name) || "?"}
                    </span>
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
                        <span style={{ fontWeight: "var(--fw-semibold)" }}>{entry.patient_name}</span>
                        <span className="text-tertiary text-xs">
                          #{entry.hospital_number}
                        </span>
                        {entry.priority > 0 && (
                          <span className="badge badge-danger">Priority</span>
                        )}
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", marginTop: "var(--space-1)" }}>
                        <StatusBadge status={entry.status} />
                        <span className="text-xs text-tertiary">
                          Waiting: {formatTimeAgo(entry.created_at)}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div>
                    {entry.status === "WAITING_DOCTOR" || entry.status === "WAITING" ? (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => handleStartConsultation(entry.id)}
                        disabled={processing[entry.id]}
                      >
                        {processing[entry.id] ? (
                          <span className="spinner spinner-inverse" style={{ width: 16, height: 16 }} />
                        ) : (
                          <>
                            <i className="bi bi-play-circle  me-1"></i>
                            Start Consultation
                          </>
                        )}
                      </button>
                    ) : entry.status === "CONSULTING" ? (
                      <button
                        type="button"
                        className="btn btn-success btn-sm"
                        onClick={() => handleContinueConsultation(entry)}
                      >
                        <i className="bi bi-clipboard2-pulse  me-1"></i>
                        Continue
                      </button>
                    ) : entry.status === "PAUSED" ? (
                      <button
                        type="button"
                        className="btn btn-warning btn-sm"
                        onClick={() => handleContinueConsultation(entry)}
                      >
                        <i className="bi bi-play-circle  me-1"></i>
                        Continue (Paused)
                      </button>
                    ) : (
                      <StatusBadge status={entry.status} />
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </>
  );
}