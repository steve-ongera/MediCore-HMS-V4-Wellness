import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "../../context/ToastContext";
import {
  registerVisit,
  getPatients,
  getDepartments,
  searchPatient,
  getFollowUpStatus,
} from "../../services/api";
import LoadingSpinner from "../../components/LoadingSpinner";
import { formatCurrency, formatDate } from "../../utils/formatters";

export default function RegisterVisit() {
  const [loading, setLoading] = useState(false);
  const [patients, setPatients] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [searchTerm, setSearchTerm] = useState("");
  const [showPatientSearch, setShowPatientSearch] = useState(false);
  const navigate = useNavigate();

  const [form, setForm] = useState({
    patient: "",
    department: "",
    doctor: "",
    consultation_type: "GENERAL",
  });

  const [errors, setErrors] = useState({});
  const [selectedPatient, setSelectedPatient] = useState(null);

  // Free follow-up windows for the selected patient, keyed by department id.
  // Display only — the backend re-checks eligibility when the visit is created.
  const [followUps, setFollowUps] = useState({});

  useEffect(() => {
    loadDepartments();
    loadPatients();
  }, []);

  // Whenever a patient is selected, ask the backend which departments (if any)
  // currently give them a free follow-up consultation.
  useEffect(() => {
    if (!form.patient) {
      setFollowUps({});
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const res = await getFollowUpStatus(form.patient);
        const data = res?.data ?? res;
        if (cancelled) return;
        const byDepartment = {};
        (data?.follow_ups || []).forEach((f) => {
          byDepartment[f.department] = f;
        });
        setFollowUps(byDepartment);
      } catch (err) {
        // Never block registration if this lookup fails — the backend
        // still applies the correct fee on submit.
        if (!cancelled) setFollowUps({});
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [form.patient]);

  const activeFollowUp = form.department ? followUps[form.department] || null : null;

  const loadDepartments = async () => {
    try {
      const data = await getDepartments({ is_active: true });
      setDepartments(data.results || data || []);
    } catch (err) {
      toast.error("Failed to load departments");
    }
  };

  const loadPatients = async () => {
    // Initial/default list before typing — branch-scoped is fine here,
    // it's just a starting point for browsing your own recent patients.
    try {
      const data = await getPatients({ page: 1, page_size: 100 });
      setPatients(data.results || []);
    } catch (err) {
      toast.error("Failed to load patients");
    }
  };

  const searchPatients = async (query) => {
    if (!query || query.length < 2) {
      setPatients([]);
      return;
    }
    try {
      // Deliberately using /patients/search/ (searchPatient) here, NOT
      // getPatients() — getPatients hits the branch-scoped list action, so
      // it can only ever return patients registered at the receptionist's
      // own branch. A visit can be registered here for ANY patient
      // regardless of which branch they first registered at — the search
      // endpoint is the one built to stay group-wide.
      const data = await searchPatient(query);
      setPatients(data.patients || []);
    } catch (err) {
      console.error("Search failed:", err);
    }
  };

  const handlePatientSelect = (patient) => {
    setSelectedPatient(patient);
    setForm({ ...form, patient: patient.id });
    setShowPatientSearch(false);
    setSearchTerm(patient.full_name);
  };

  const validate = () => {
    const newErrors = {};
    if (!form.patient) newErrors.patient = "Please select a patient";
    if (!form.department) newErrors.department = "Department is required";
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!validate()) return;

    setLoading(true);
    try {
      const res = await registerVisit(form);
      const created = res?.data ?? res;
      if (created?.is_follow_up) {
        toast.success("Follow-up visit registered — no consultation fee charged.");
      } else {
        toast.success("Visit registered successfully!");
      }
      navigate("/queue");
    } catch (err) {
      toast.error(err.message || "Failed to register visit");
    } finally {
      setLoading(false);
    }
  };

  const handleChange = (e) => {
    const { name, value } = e.target;
    setForm((prev) => ({ ...prev, [name]: value }));
    if (errors[name]) setErrors((prev) => ({ ...prev, [name]: "" }));
  };

  if (loading) return <LoadingSpinner />;

  return (
    <>
      <div className="page-header">
        <div>
          <div className="page-eyebrow">Reception</div>
          <h1 className="page-title">Register Visit</h1>
          <p className="page-subtitle">Create a new patient visit</p>
        </div>
        <div className="page-header__actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => navigate("/queue")}
          >
            <i className="bi bi-arrow-left  me-1"></i>
            Back to Queue
          </button>
        </div>
      </div>

      <div className="card">
        <div className="card-body">
          <form onSubmit={handleSubmit}>
            {/* Patient Selection */}
            <div className="field">
              <label className="field-label" htmlFor="patient_search">
                Patient <span className="required">*</span>
              </label>
              <div style={{ position: 'relative' }}>
                <input
                  id="patient_search"
                  type="text"
                  className={`input ${errors.patient ? "has-error" : ""}`}
                  placeholder="Search patient by name, phone, or hospital #..."
                  value={searchTerm}
                  onChange={(e) => {
                    setSearchTerm(e.target.value);
                    searchPatients(e.target.value);
                    setShowPatientSearch(true);
                    // Typing again means the previous selection is no longer
                    // what the field shows — clear it so a stale patient (and
                    // their follow-up status) can't be submitted by mistake.
                    if (selectedPatient) {
                      setSelectedPatient(null);
                      setForm((prev) => ({ ...prev, patient: "" }));
                    }
                  }}
                  onFocus={() => {
                    if (searchTerm.length > 1) setShowPatientSearch(true);
                  }}
                  onBlur={() => {
                    setTimeout(() => setShowPatientSearch(false), 200);
                  }}
                />
                {showPatientSearch && patients.length > 0 && (
                  <div
                    style={{
                      position: 'absolute',
                      width: '100%',
                      marginTop: 'var(--space-1)',
                      background: 'var(--surface)',
                      border: '1px solid var(--border-default)',
                      borderRadius: 'var(--radius-md)',
                      boxShadow: 'var(--shadow-lg)',
                      zIndex: 1000,
                      maxHeight: 300,
                      overflowY: 'auto'
                    }}
                  >
                    {patients.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        style={{
                          display: 'block',
                          width: '100%',
                          textAlign: 'left',
                          padding: 'var(--space-2) var(--space-3)',
                          border: 'none',
                          background: 'transparent',
                          transition: 'background var(--duration-fast) var(--ease-standard)'
                        }}
                        onMouseDown={() => handlePatientSelect(p)}
                        onMouseEnter={(e) => e.currentTarget.style.background = 'var(--surface-hover)'}
                        onMouseLeave={(e) => e.currentTarget.style.background = 'transparent'}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-2)' }}>
                          <div>
                            <strong>{p.full_name}</strong>
                            <span className="text-muted text-xs" style={{ marginLeft: 'var(--space-2)' }}>
                              {p.hospital_number}
                            </span>
                          </div>
                          {p.home_branch_name && (
                            <span className="tag tag-sm" title="Registered branch">
                              {p.home_branch_name}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-tertiary">
                          {p.phone} {p.national_id ? `· ${p.national_id}` : ""}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {errors.patient && (
                <div className="field-error">{errors.patient}</div>
              )}
              {selectedPatient && (
                <div style={{
                  marginTop: 'var(--space-2)',
                  padding: 'var(--space-2) var(--space-3)',
                  background: 'var(--primary-soft)',
                  borderRadius: 'var(--radius-md)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 'var(--space-2)'
                }}>
                  <i className="bi bi-check-circle" style={{ color: 'var(--success-strong)' }}></i>
                  <span>
                    <strong>{selectedPatient.full_name}</strong>
                    <span className="text-muted text-xs" style={{ marginLeft: 'var(--space-2)' }}>
                      {selectedPatient.hospital_number} · {selectedPatient.age || "N/A"} years
                      {selectedPatient.home_branch_name && ` · Registered at ${selectedPatient.home_branch_name}`}
                    </span>
                  </span>
                </div>
              )}
            </div>

            {/* Department and Consultation Type */}
            <div className="field-row">
              <div className="field">
                <label className="field-label" htmlFor="department">
                  Department <span className="required">*</span>
                </label>
                <select
                  id="department"
                  name="department"
                  className={`select ${errors.department ? "has-error" : ""}`}
                  value={form.department}
                  onChange={handleChange}
                >
                  <option value="">Select department</option>
                  {departments.map((dept) => {
                    const followUp = followUps[dept.id];
                    return (
                      <option key={dept.id} value={dept.id}>
                        {dept.name} (
                        {followUp
                          ? "Free — follow-up"
                          : formatCurrency(dept.consultation_fee)}
                        )
                      </option>
                    );
                  })}
                </select>
                {errors.department && (
                  <div className="field-error">{errors.department}</div>
                )}
              </div>

              <div className="field">
                <label className="field-label" htmlFor="consultation_type">
                  Consultation Type
                </label>
                <select
                  id="consultation_type"
                  name="consultation_type"
                  className="select"
                  value={form.consultation_type}
                  onChange={handleChange}
                >
                  <option value="GENERAL">General Consultation</option>
                  <option value="GYNECOLOGY">Gynecologist</option>
                  <option value="DENTAL">Dentist</option>
                  <option value="PEDIATRIC">Pediatrician</option>
                  <option value="OTHER">Other Specialist</option>
                </select>
              </div>
            </div>

            {/* Follow-up banner — fee is frozen at 0 for the selected department */}
            {activeFollowUp && (
              <div
                role="status"
                style={{
                  marginBottom: 'var(--space-4)',
                  padding: 'var(--space-3)',
                  background: 'var(--success-soft, var(--primary-soft))',
                  border: '1px solid var(--success-strong)',
                  borderRadius: 'var(--radius-md)',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 'var(--space-2)'
                }}
              >
                <i
                  className="bi bi-arrow-repeat"
                  style={{ color: 'var(--success-strong)', marginTop: 2 }}
                ></i>
                <div>
                  <strong>Follow-up visit — consultation fee waived</strong>
                  <div className="text-xs text-muted">
                    Follow-up from visit {activeFollowUp.original_visit_number}
                    {activeFollowUp.doctor_name && ` (Dr. ${activeFollowUp.doctor_name})`}.
                    Free until {formatDate(activeFollowUp.valid_until)}
                    {activeFollowUp.days_left > 0
                      ? ` (${activeFollowUp.days_left} more day${activeFollowUp.days_left !== 1 ? "s" : ""} after today).`
                      : " (last free day is today)."}
                    {" "}Lab, radiology, pharmacy and procedures are still billed as normal.
                  </div>
                </div>
              </div>
            )}

            {/* Doctor */}
            <div className="field">
              <label className="field-label" htmlFor="doctor">
                Doctor (Optional)
              </label>
              <select
                id="doctor"
                name="doctor"
                className="select"
                value={form.doctor}
                onChange={handleChange}
              >
                <option value="">Assign later</option>
                {/* Doctors will be loaded via API if needed */}
              </select>
              <span className="field-hint">Leave empty to assign a doctor from the queue</span>
            </div>

            <div className="form-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => navigate("/queue")}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={loading}
              >
                {loading ? (
                  <>
                    <span className="spinner spinner-sm" style={{ 
                      display: 'inline-block', 
                      width: '16px', 
                      height: '16px',
                      marginRight: 'var(--space-2)' 
                    }}></span>
                    Registering...
                  </>
                ) : (
                  <>
                    <i className="bi bi-clipboard-plus  me-1"></i>
                    {activeFollowUp ? "Register Follow-up Visit" : "Register Visit"}
                  </>
                )}
              </button>
            </div>
          </form>
        </div>
      </div>
    </>
  );
}