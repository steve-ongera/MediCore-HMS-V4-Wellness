import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "../../context/ToastContext";
import {
  registerVisit,
  getDepartments,
  getFollowUpStatus,
} from "../../services/api";
import LoadingSpinner from "../../components/LoadingSpinner";
import PatientSearch from "../../components/PatientSearch";
import { formatCurrency, formatDate } from "../../utils/formatters";

// Turns a follow_ups array from the API into { [departmentId]: window }.
const toFollowUpMap = (list = []) => {
  const map = {};
  list.forEach((f) => {
    map[f.department] = f;
  });
  return map;
};

export default function RegisterVisit() {
  const [loading, setLoading] = useState(false);
  const [departments, setDepartments] = useState([]);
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
  }, []);

  // Refresh the selected patient's follow-up windows from the backend. The
  // search results already carry this data (so the badge appears instantly on
  // selection); this call keeps it authoritative.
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
        setFollowUps(toFollowUpMap(data?.follow_ups));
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
  const followUpList = Object.values(followUps);

  const loadDepartments = async () => {
    try {
      const data = await getDepartments({ is_active: true });
      setDepartments(data.results || data || []);
    } catch (err) {
      toast.error("Failed to load departments");
    }
  };

  // Called by <PatientSearch /> when a patient is picked from the results.
  const handlePatientSelect = (patient) => {
    setSelectedPatient(patient);
    setForm((prev) => ({ ...prev, patient: patient.id }));
    setFollowUps(toFollowUpMap(patient.follow_ups));
    if (errors.patient) setErrors((prev) => ({ ...prev, patient: "" }));
  };

  // Called by <PatientSearch /> when the user edits the text after selecting,
  // so a stale patient (and their follow-up status) can't be submitted.
  const handlePatientClear = () => {
    setSelectedPatient(null);
    setForm((prev) => ({ ...prev, patient: "" }));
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

      {/* Emergency visit notice */}
      <div
        role="note"
        style={{
          marginBottom: 'var(--space-4)',
          padding: 'var(--space-3)',
          background: 'var(--warning-soft, var(--primary-soft))',
          border: '1px solid var(--warning-strong, var(--border-default))',
          borderRadius: 'var(--radius-md)',
          display: 'flex',
          alignItems: 'flex-start',
          gap: 'var(--space-2)'
        }}
      >
        <i
          className="bi bi-exclamation-triangle"
          style={{ color: 'var(--warning-strong, var(--danger-strong))', marginTop: 2 }}
        ></i>
        <div>
          <strong>Emergency visit?</strong>
          <div className="text-xs text-muted">
            For emergency cases, please navigate to the side navigation and
            register the patient under the <strong>Register Emergency</strong> section.
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-body">
          <form onSubmit={handleSubmit}>
            {/* Patient Selection */}
            <PatientSearch
              required
              error={errors.patient}
              onSelect={handlePatientSelect}
              onClear={handlePatientClear}
            />

            {/* Shown as soon as a patient is selected, before any department is chosen */}
            {selectedPatient && followUpList.length > 0 && (
              <div
                role="status"
                style={{
                  marginBottom: 'var(--space-4)',
                  padding: 'var(--space-2) var(--space-3)',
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
                  <strong>Follow-up patient</strong>
                  <div className="text-xs text-muted">
                    No consultation fee for:{" "}
                    {followUpList
                      .map((f) => `${f.department_name} (until ${formatDate(f.valid_until)})`)
                      .join(" · ")}
                    . Choose that department below to register the free follow-up.
                  </div>
                </div>
              </div>
            )}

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