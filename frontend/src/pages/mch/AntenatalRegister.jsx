import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { getAntenatalProfiles, registerAntenatal } from "../../services/api";
import PatientSearch from "../../components/PatientSearch";

const EMPTY_FORM = {
  gravida: "",
  para: "",
  lmp: "",
  blood_group: "UNKNOWN",
  height_cm: "",
  booking_weight_kg: "",
  hiv_status: "UNKNOWN",
  high_risk: false,
  risk_factors: "",
};

export default function AntenatalRegister() {
  const [activeTab, setActiveTab] = useState("register"); // "register" | "list"

  const [profiles, setProfiles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // Patient selection — the search box owns its own text/results state.
  // This page only needs the picked object (for the summary card + id).
  const [selectedPatient, setSelectedPatient] = useState(null);
  const [patientKey, setPatientKey] = useState(0); // bump to reset the search box

  const [form, setForm] = useState(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    loadProfiles();
  }, []);

  const loadProfiles = async () => {
    setLoading(true);
    setError("");
    try {
      // Walk every page rather than trusting a single page_size to cover
      // everything — protects against the list silently truncating if the
      // record count exceeds whatever page_size is requested.
      let all = [];
      let page = 1;
      // eslint-disable-next-line no-constant-condition
      while (true) {
        const data = await getAntenatalProfiles({ page, page_size: 100 });
        const results = data.results ?? data;
        all = all.concat(results);
        if (!data.next) break;
        page += 1;
      }
      setProfiles(all);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleFormChange = (field) => (e) => {
    const value = e.target.type === "checkbox" ? e.target.checked : e.target.value;
    setForm((prev) => ({ ...prev, [field]: value }));
  };

  const handlePatientSelect = (patient) => {
    setSelectedPatient(patient);
    setError("");
  };

  // Fires on every keystroke after a selection — a stale mother must not
  // be submittable, so clear the page's selection too.
  const handlePatientClear = () => {
    setSelectedPatient(null);
  };

  const handleChangePatient = () => {
    setSelectedPatient(null);
    setPatientKey((k) => k + 1);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!selectedPatient) {
      setError("Please select a mother first.");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      await registerAntenatal({
        mother: selectedPatient.id,
        gravida: Number(form.gravida),
        para: Number(form.para),
        lmp: form.lmp,
        blood_group: form.blood_group,
        height_cm: form.height_cm !== "" ? Number(form.height_cm) : null,
        booking_weight_kg:
          form.booking_weight_kg !== "" ? Number(form.booking_weight_kg) : null,
        hiv_status: form.hiv_status,
        high_risk: form.high_risk,
        risk_factors: form.risk_factors,
      });
      // Reset page + search box + form, then jump to the list so the user
      // sees their new record in context.
      setSelectedPatient(null);
      setPatientKey((k) => k + 1);
      setForm(EMPTY_FORM);
      await loadProfiles();
      setActiveTab("list");
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="loading-screen">
        <div className="spinner spinner-lg"></div>
        <span className="loading-screen__label">Loading antenatal records...</span>
      </div>
    );
  }

  return (
    <>
      <div className="page-header">
        <div>
          <div className="page-eyebrow">Maternal & Child Health</div>
          <h1 className="page-title">Antenatal Care</h1>
          <p className="page-subtitle">Register and manage antenatal care records</p>
        </div>
        <div className="page-header__actions">
          <button className="btn btn-secondary" onClick={loadProfiles}>
            <i className="bi bi-arrow-clockwise me-1"></i> Refresh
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

      <div className="card">
        {/* Tabs share the card's visual language with the ED workspace. */}
        <div className="anc-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "register"}
            className={`anc-tab ${activeTab === "register" ? "is-active" : ""}`}
            onClick={() => setActiveTab("register")}
          >
            <i className="bi bi-plus-circle"></i>
            Register New Pregnancy
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "list"}
            className={`anc-tab ${activeTab === "list" ? "is-active" : ""}`}
            onClick={() => setActiveTab("list")}
          >
            <i className="bi bi-grid"></i>
            Registered Pregnancies
            {profiles.length > 0 && (
              <span className="anc-tab__count">{profiles.length}</span>
            )}
          </button>
        </div>

        <div className="card-body">
          {/* ------------------------- REGISTER TAB ------------------------- */}
          {activeTab === "register" && (
            <>
              <PatientSearch
                key={patientKey}
                id="anc-mother-search"
                label="Search Mother"
                placeholder="Search by name / phone / hospital number"
                showSelectedCard={false}
                onSelect={handlePatientSelect}
                onClear={handlePatientClear}
              />

              {selectedPatient && (
                <div
                  className="card"
                  style={{
                    borderColor: "var(--success)",
                    background: "var(--success-soft)",
                    marginTop: "var(--space-3)",
                    marginBottom: "var(--space-4)",
                  }}
                >
                  <div className="card-body">
                    <div className="flex items-center gap-3">
                      <div className="avatar avatar-sm">
                        <i className="bi bi-person-check fs-xl"></i>
                      </div>
                      <div>
                        <div className="text-sm text-success font-semibold">
                          <i className="bi bi-check-circle me-1"></i> Selected Mother
                        </div>
                        <div className="font-bold">{selectedPatient.full_name}</div>
                        <div className="text-sm text-muted">
                          {selectedPatient.hospital_number} • {selectedPatient.phone}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm ml-auto"
                        onClick={handleChangePatient}
                      >
                        <i className="bi bi-x me-1"></i> Change
                      </button>
                    </div>
                  </div>
                </div>
              )}

              <form onSubmit={handleSubmit} style={{ marginTop: "var(--space-4)" }}>
                <div className="field-row">
                  <div className="field">
                    <label className="field-label">
                      Gravida <span className="required">*</span>
                    </label>
                    <input
                      type="number"
                      className="input"
                      min="0"
                      placeholder="Number of pregnancies"
                      value={form.gravida}
                      onChange={handleFormChange("gravida")}
                      required
                    />
                  </div>
                  <div className="field">
                    <label className="field-label">
                      Para <span className="required">*</span>
                    </label>
                    <input
                      type="number"
                      className="input"
                      min="0"
                      placeholder="Number of deliveries"
                      value={form.para}
                      onChange={handleFormChange("para")}
                      required
                    />
                  </div>
                  <div className="field">
                    <label className="field-label">
                      LMP <span className="required">*</span>
                    </label>
                    <input
                      type="date"
                      className="input"
                      value={form.lmp}
                      onChange={handleFormChange("lmp")}
                      required
                    />
                  </div>
                </div>

                <div className="field-row">
                  <div className="field">
                    <label className="field-label">Blood Group</label>
                    <select
                      className="select"
                      value={form.blood_group}
                      onChange={handleFormChange("blood_group")}
                    >
                      <option value="UNKNOWN">Unknown</option>
                      <option value="A+">A+</option>
                      <option value="A-">A-</option>
                      <option value="B+">B+</option>
                      <option value="B-">B-</option>
                      <option value="AB+">AB+</option>
                      <option value="AB-">AB-</option>
                      <option value="O+">O+</option>
                      <option value="O-">O-</option>
                    </select>
                  </div>
                  <div className="field">
                    <label className="field-label">Height (cm)</label>
                    <input
                      type="number"
                      className="input"
                      placeholder="Height"
                      value={form.height_cm}
                      onChange={handleFormChange("height_cm")}
                    />
                  </div>
                  <div className="field">
                    <label className="field-label">Booking Weight (kg)</label>
                    <input
                      type="number"
                      className="input"
                      placeholder="Weight"
                      value={form.booking_weight_kg}
                      onChange={handleFormChange("booking_weight_kg")}
                    />
                  </div>
                </div>

                <div className="field-row">
                  <div className="field">
                    <label className="field-label">HIV Status</label>
                    <select
                      className="select"
                      value={form.hiv_status}
                      onChange={handleFormChange("hiv_status")}
                    >
                      <option value="UNKNOWN">Unknown</option>
                      <option value="POSITIVE">Positive</option>
                      <option value="NEGATIVE">Negative</option>
                    </select>
                  </div>
                  <div
                    className="field"
                    style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}
                  >
                    <label className="field-label" style={{ marginBottom: 0 }}>
                      High Risk Pregnancy
                    </label>
                    <input
                      type="checkbox"
                      className="checkbox"
                      style={{ width: "auto", margin: 0 }}
                      checked={form.high_risk}
                      onChange={handleFormChange("high_risk")}
                    />
                  </div>
                </div>

                <div className="field">
                  <label className="field-label">Risk Factors</label>
                  <textarea
                    className="textarea"
                    placeholder="Describe any risk factors"
                    value={form.risk_factors}
                    onChange={handleFormChange("risk_factors")}
                  />
                </div>

                <div className="form-actions">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setActiveTab("list")}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={submitting || !selectedPatient}
                  >
                    {submitting ? (
                      <>
                        <span
                          className="spinner spinner-sm"
                          style={{
                            display: "inline-block",
                            width: "16px",
                            height: "16px",
                            marginRight: "var(--space-2)",
                          }}
                        ></span>
                        Registering...
                      </>
                    ) : (
                      <>
                        <i className="bi bi-plus-circle me-1"></i> Register ANC
                      </>
                    )}
                  </button>
                </div>
              </form>
            </>
          )}

          {/* --------------------------- LIST TAB --------------------------- */}
          {activeTab === "list" && (
            <>
              {profiles.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-state__icon">
                    <i className="bi bi-person-pregnant"></i>
                  </div>
                  <h3 className="empty-state__title">No pregnancies registered</h3>
                  <p className="empty-state__desc">
                    Start by registering a new pregnancy.
                  </p>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => setActiveTab("register")}
                  >
                    <i className="bi bi-plus-circle me-1"></i> Register New Pregnancy
                  </button>
                </div>
              ) : (
                <div className="table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>ANC #</th>
                        <th>Mother</th>
                        <th>Hospital #</th>
                        <th className="cell-numeric">Gravida/Para</th>
                        <th>EDD</th>
                        <th className="cell-numeric">Gestation (weeks)</th>
                        <th>High Risk</th>
                        <th>Status</th>
                        <th className="cell-actions"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {profiles.map((p) => (
                        <tr key={p.id}>
                          <td className="cell-mono">{p.anc_number}</td>
                          <td className="cell-primary">{p.mother_name}</td>
                          <td className="cell-mono">{p.hospital_number}</td>
                          <td className="cell-numeric">
                            {p.gravida}/{p.para}
                          </td>
                          <td>{p.edd || "—"}</td>
                          <td className="cell-numeric">{p.gestational_age_weeks}</td>
                          <td>
                            <span
                              className={`badge ${
                                p.high_risk ? "badge-danger" : "badge-success"
                              }`}
                            >
                              <span className="badge-dot"></span>
                              {p.high_risk ? "Yes" : "No"}
                            </span>
                          </td>
                          <td>
                            <span
                              className={`badge ${
                                p.status === "ACTIVE" ? "badge-primary" : "badge-success"
                              }`}
                            >
                              <span className="badge-dot"></span>
                              {p.status}
                            </span>
                          </td>
                          <td className="cell-actions">
                            <Link
                              to={`/mch/antenatal/${p.id}`}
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
              )}
            </>
          )}
        </div>

        {activeTab === "list" && profiles.length > 0 && (
          <div className="card-footer">
            <span className="text-tertiary text-sm">
              Showing {profiles.length} pregnancy{profiles.length !== 1 ? "ies" : ""}
            </span>
          </div>
        )}
      </div>

      <style>{`
        .anc-tabs {
          display: flex;
          gap: 2px;
          overflow-x: auto;
          border-bottom: 1px solid var(--border, #e5e7eb);
          padding: 0 var(--space-3, 0.75rem);
        }
        .anc-tab {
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
        .anc-tab:hover { color: var(--text, #111827); }
        .anc-tab.is-active {
          color: var(--primary, #2563eb);
          border-bottom-color: var(--primary, #2563eb);
          font-weight: 600;
        }
        .anc-tab__count {
          min-width: 18px;
          padding: 0 6px;
          border-radius: 999px;
          background: var(--surface-muted, #f3f4f6);
          font-size: 0.7rem;
          line-height: 18px;
          text-align: center;
        }
      `}</style>
    </>
  );
}