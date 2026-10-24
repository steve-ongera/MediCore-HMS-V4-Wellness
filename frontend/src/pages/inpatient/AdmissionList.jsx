import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { getAdmissions } from "../../services/api";
import Pagination from "../../components/Pagination";
import PatientSearch from "../../components/PatientSearch";

const STATUS_OPTIONS = [
  { value: "", label: "All" },
  { value: "ADMITTED", label: "Admitted" },
  { value: "DISCHARGED", label: "Discharged" },
  { value: "TRANSFERRED_OUT", label: "Transferred Out" },
  { value: "DECEASED", label: "Deceased" },
  { value: "ABSCONDED", label: "Absconded" },
];

const pageSize = 20;

export default function AdmissionList() {
  const [activeTab, setActiveTab] = useState("active"); // "active" | "history"

  // ---- Optional patient filter (driven by the <PatientSearch> box) ----
  const [selectedPatient, setSelectedPatient] = useState(null);
  const [patientKey, setPatientKey] = useState(0); // bump to reset the search box

  // ---- Active tab state ----
  const [admissions, setAdmissions] = useState([]);
  const [statusFilter, setStatusFilter] = useState("ADMITTED");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);

  // ---- History tab state (independent so switching tabs doesn't clobber) ----
  const [historyAdmissions, setHistoryAdmissions] = useState([]);
  const [historyStatusFilter, setHistoryStatusFilter] = useState("");
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [historyPage, setHistoryPage] = useState(1);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyLoaded, setHistoryLoaded] = useState(false);

  // Shared patient → query-param mapping. If your backend supports
  // `patient=<id>`, swap the object below to `{ patient: selectedPatient.id }`.
  const patientParam = selectedPatient
    ? { search: selectedPatient.hospital_number }
    : {};

  // Reload Active tab whenever status / page / patient changes.
  useEffect(() => {
    loadAdmissions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFilter, page, selectedPatient]);

  const loadAdmissions = async () => {
    setLoading(true);
    setError("");
    try {
      const params = { page, page_size: pageSize, ...patientParam };
      if (statusFilter) params.status = statusFilter;
      const data = await getAdmissions(params);
      const results = data.results ?? data;
      setAdmissions(results);
      setTotal(data.count ?? results.length);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  // Load history the first time the tab is opened, and whenever the
  // patient filter changes after that.
  useEffect(() => {
    if (activeTab === "history" && !historyLoaded) {
      loadHistory(1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, selectedPatient]);

  const loadHistory = async (page = historyPage) => {
    setHistoryLoading(true);
    setHistoryError("");
    try {
      const params = { page, page_size: pageSize, ...patientParam };
      if (historyStatusFilter) params.status = historyStatusFilter;
      const data = await getAdmissions(params);
      const results = data.results ?? data;
      setHistoryAdmissions(results);
      setHistoryTotal(data.count ?? results.length);
      setHistoryPage(page);
      setHistoryLoaded(true);
    } catch (err) {
      setHistoryError(err.message);
    } finally {
      setHistoryLoading(false);
    }
  };

  // ---- Patient picker handlers ----
  const handleSelectPatient = (patient) => {
    setSelectedPatient(patient);
    setPage(1);
    setHistoryPage(1);
    setHistoryLoaded(false); // force history to reload with the filter
    setAdmissions([]);
    setHistoryAdmissions([]);
    setTotal(0);
    setHistoryTotal(0);
    setError("");
    setHistoryError("");
  };

  const handleClearPatient = () => {
    setSelectedPatient(null);
    setPage(1);
    setHistoryPage(1);
    setHistoryLoaded(false);
    setAdmissions([]);
    setHistoryAdmissions([]);
    setTotal(0);
    setHistoryTotal(0);
    setPatientKey((k) => k + 1); // reset the picker's own input text
  };

  const getStatusBadge = (status) => {
    const statusMap = {
      ADMITTED: "badge-primary",
      DISCHARGED: "badge-success",
      TRANSFERRED_OUT: "badge-info",
      DECEASED: "badge-danger",
      ABSCONDED: "badge-warning",
    };
    return statusMap[status] || "badge-neutral";
  };

  const renderTable = (rows) => (
    <div className="table-scroll">
      <table className="data-table">
        <thead>
          <tr>
            <th>Admission #</th>
            <th>Patient</th>
            <th>Hospital #</th>
            <th>Branch</th>
            <th>Ward / Bed</th>
            <th>Doctor</th>
            <th>Type</th>
            <th>Status</th>
            <th>Admitted</th>
            <th className="cell-numeric">LOS (days)</th>
            <th className="cell-actions"></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((a) => (
            <tr key={a.id}>
              <td className="cell-primary">{a.admission_number}</td>
              <td>{a.patient_name}</td>
              <td className="cell-mono">{a.hospital_number}</td>
              <td>{a.branch_name || "—"}</td>
              <td>
                {a.ward_name} / {a.bed_number}
              </td>
              <td>{a.attending_doctor_name || "—"}</td>
              <td>
                <span className="tag">{a.admission_type}</span>
              </td>
              <td>
                <span className={`badge ${getStatusBadge(a.status)}`}>
                  <span className="badge-dot"></span>
                  {a.status.replace("_", " ")}
                </span>
              </td>
              <td>{new Date(a.admission_date).toLocaleDateString()}</td>
              <td className="cell-numeric">{a.length_of_stay_days || "—"}</td>
              <td className="cell-actions">
                <Link
                  to={`/inpatient/admissions/${a.id}`}
                  className="btn btn-secondary btn-sm"
                >
                  <i className="bi bi-eye me-1"></i> View
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  if (loading && admissions.length === 0 && activeTab === "active") {
    return (
      <div className="loading-screen">
        <div className="spinner spinner-lg"></div>
        <span className="loading-screen__label">Loading admissions...</span>
      </div>
    );
  }

  return (
    <>
      <div className="page-header">
        <div>
          <div className="page-eyebrow">Inpatient Management</div>
          <h1 className="page-title">Admissions</h1>
          <p className="page-subtitle">
            Manage all patient admissions at your branch
          </p>
        </div>
        <div className="page-header__actions">
          <Link to="/inpatient/admit" className="btn btn-primary">
            <i className="bi bi-person-plus me-1"></i>
            Admit Patient
          </Link>
        </div>
      </div>

      {/* Single search control — optional patient filter. Leaving it empty
          shows all admissions (original behavior). Picking a patient
          narrows both tabs to that patient's records. */}
      <div className="card" style={{ marginBottom: "var(--space-4)" }}>
        <div className="card-body">
          <PatientSearch
            key={patientKey}
            id="admissions-patient-filter"
            label="Filter by patient (optional)"
            placeholder="Pick a patient to filter the admissions list"
            showSelectedCard={false}
            onSelect={handleSelectPatient}
            onClear={handleClearPatient}
          />
        </div>
      </div>

      {/* Tabs */}
      <div className="tabs" style={{ marginBottom: "var(--space-4)" }}>
        <button
          type="button"
          className={`tab-btn ${activeTab === "active" ? "tab-btn--active" : ""}`}
          onClick={() => setActiveTab("active")}
          style={{
            padding: "var(--space-2) var(--space-4)",
            marginRight: "var(--space-2)",
            border: "none",
            borderBottom:
              activeTab === "active"
                ? "2px solid var(--primary)"
                : "2px solid transparent",
            background: "transparent",
            fontWeight: activeTab === "active" ? 600 : 400,
            color:
              activeTab === "active"
                ? "var(--primary)"
                : "var(--text-secondary)",
            cursor: "pointer",
          }}
        >
          <i className="bi bi-grid me-1"></i> Admissions
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === "history" ? "tab-btn--active" : ""}`}
          onClick={() => setActiveTab("history")}
          style={{
            padding: "var(--space-2) var(--space-4)",
            border: "none",
            borderBottom:
              activeTab === "history"
                ? "2px solid var(--primary)"
                : "2px solid transparent",
            background: "transparent",
            fontWeight: activeTab === "history" ? 600 : 400,
            color:
              activeTab === "history"
                ? "var(--primary)"
                : "var(--text-secondary)",
            cursor: "pointer",
          }}
        >
          <i className="bi bi-clock-history me-1"></i> Admission History
        </button>
      </div>

      {activeTab === "active" && error && (
        <div
          className="card"
          style={{
            padding: "var(--space-6)",
            textAlign: "center",
            marginBottom: "var(--space-4)",
          }}
        >
          <div className="text-danger font-semibold">
            Error loading admissions
          </div>
          <p className="text-sm text-muted" style={{ marginTop: "var(--space-2)" }}>
            {error}
          </p>
          <button className="btn btn-primary mt-4" onClick={loadAdmissions}>
            <i className="bi bi-arrow-clockwise"></i> Retry
          </button>
        </div>
      )}

      {activeTab === "active" && (
        <>
          {/* Status filter row — kept as before, just without the free-text
              input (the patient filter is now in the picker above). */}
          <div className="card" style={{ marginBottom: "var(--space-6)" }}>
            <div className="card-body">
              <div className="field-row">
                <div className="field" style={{ marginBottom: 0 }}>
                  <label className="field-label" htmlFor="status">
                    Status
                  </label>
                  <select
                    id="status"
                    className="select"
                    value={statusFilter}
                    onChange={(e) => {
                      setStatusFilter(e.target.value);
                      setPage(1);
                    }}
                  >
                    {STATUS_OPTIONS.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <div className="flex items-center gap-3 flex-wrap">
                <span className="text-tertiary text-sm">
                  {total} admission{total !== 1 ? "s" : ""} found
                </span>
                {statusFilter && (
                  <span className="badge badge-primary">
                    <span className="badge-dot"></span>
                    {statusFilter.replace("_", " ")}
                  </span>
                )}
                {selectedPatient && (
                  <span
                    className="badge badge-info"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "var(--space-2)",
                    }}
                  >
                    <i className="bi bi-person me-1"></i>
                    {selectedPatient.full_name}
                    <button
                      type="button"
                      onClick={handleClearPatient}
                      title="Clear patient filter"
                      style={{
                        background: "none",
                        border: "none",
                        color: "inherit",
                        cursor: "pointer",
                        padding: 0,
                        display: "inline-flex",
                        alignItems: "center",
                        marginLeft: 2,
                      }}
                    >
                      <i className="bi bi-x"></i>
                    </button>
                  </span>
                )}
              </div>
              <div>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setPage(1);
                    loadAdmissions();
                  }}
                >
                  <i className="bi bi-arrow-clockwise me-1"></i> Refresh
                </button>
              </div>
            </div>

            <div className="card-body p-0">
              {loading ? (
                <div className="empty-state">
                  <div
                    className="spinner"
                    style={{ margin: "0 auto var(--space-3)" }}
                  ></div>
                  <p className="empty-state__desc">Loading admissions...</p>
                </div>
              ) : admissions.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-state__icon">
                    <i className="bi bi-hospital"></i>
                  </div>
                  <h3 className="empty-state__title">No admissions found</h3>
                  <p className="empty-state__desc">
                    {selectedPatient || statusFilter
                      ? "No admissions match the current filter."
                      : "Start by admitting a patient to the ward."}
                  </p>
                  {selectedPatient || statusFilter ? (
                    <button
                      className="btn btn-secondary"
                      onClick={() => {
                        setStatusFilter("");
                        handleClearPatient();
                      }}
                    >
                      <i className="bi bi-x-circle me-1"></i> Clear filters
                    </button>
                  ) : (
                    <Link to="/inpatient/admit">
                      <button className="btn btn-primary">
                        <i className="bi bi-person-plus me-1"></i> Admit Patient
                      </button>
                    </Link>
                  )}
                </div>
              ) : (
                renderTable(admissions)
              )}

              {admissions.length > 0 && (
                <Pagination
                  page={page}
                  count={total}
                  pageSize={pageSize}
                  onPageChange={setPage}
                />
              )}
            </div>

            {admissions.length > 0 && (
              <div className="card-footer">
                <div className="flex gap-2">
                  <span className="badge badge-primary">
                    <span className="badge-dot"></span> Admitted
                  </span>
                  <span className="badge badge-success">
                    <span className="badge-dot"></span> Discharged
                  </span>
                  <span className="badge badge-danger">
                    <span className="badge-dot"></span> Deceased
                  </span>
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {activeTab === "history" && (
        <>
          {historyError && (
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
                  <i className="bi bi-exclamation-circle me-1"></i>{" "}
                  {historyError}
                </div>
              </div>
            </div>
          )}

          <div className="card">
            <div className="card-header">
              <div className="flex items-center gap-3 flex-wrap">
                <i className="bi bi-clock-history me-1"></i>
                <h5 className="card-title" style={{ marginBottom: 0 }}>
                  Admission History
                </h5>
                {selectedPatient && (
                  <span
                    className="badge badge-info"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "var(--space-2)",
                    }}
                  >
                    <i className="bi bi-person me-1"></i>
                    {selectedPatient.full_name}
                    <button
                      type="button"
                      onClick={handleClearPatient}
                      title="Clear patient filter"
                      style={{
                        background: "none",
                        border: "none",
                        color: "inherit",
                        cursor: "pointer",
                        padding: 0,
                        display: "inline-flex",
                        alignItems: "center",
                        marginLeft: 2,
                      }}
                    >
                      <i className="bi bi-x"></i>
                    </button>
                  </span>
                )}
              </div>
              <div>
                <span className="text-tertiary text-sm">
                  {historyTotal} record{historyTotal !== 1 ? "s" : ""}
                </span>
              </div>
            </div>

            <div className="card-body" style={{ paddingBottom: 0 }}>
              <div className="field-row" style={{ marginBottom: "var(--space-4)" }}>
                <div className="field" style={{ marginBottom: 0, minWidth: "200px" }}>
                  <label className="field-label">Status</label>
                  <select
                    className="select"
                    value={historyStatusFilter}
                    onChange={(e) => {
                      setHistoryStatusFilter(e.target.value);
                      loadHistory(1);
                    }}
                  >
                    {STATUS_OPTIONS.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            <div className="card-body p-0">
              {historyLoading ? (
                <div className="empty-state">
                  <div
                    className="spinner"
                    style={{ margin: "0 auto var(--space-3)" }}
                  ></div>
                  <p className="empty-state__desc">
                    Loading admission history...
                  </p>
                </div>
              ) : historyAdmissions.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-state__icon">
                    <i className="bi bi-clock-history"></i>
                  </div>
                  <h3 className="empty-state__title">No admissions found</h3>
                  <p className="empty-state__desc">
                    {selectedPatient || historyStatusFilter
                      ? "No admissions match the current filter."
                      : "No admission history yet."}
                  </p>
                  {(selectedPatient || historyStatusFilter) && (
                    <button
                      className="btn btn-secondary"
                      onClick={() => {
                        setHistoryStatusFilter("");
                        handleClearPatient();
                      }}
                    >
                      <i className="bi bi-x-circle me-1"></i> Clear filters
                    </button>
                  )}
                </div>
              ) : (
                renderTable(historyAdmissions)
              )}

              {!historyLoading && historyAdmissions.length > 0 && (
                <Pagination
                  page={historyPage}
                  count={historyTotal}
                  pageSize={pageSize}
                  onPageChange={loadHistory}
                />
              )}
            </div>
          </div>
        </>
      )}
    </>
  );
}