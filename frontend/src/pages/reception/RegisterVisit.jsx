import { useState, useEffect, useContext } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "../../context/ToastContext";
import {
  registerVisit,
  getDepartments,
  getFollowUpStatus,
} from "../../services/api";
import { AuthContext } from "../../context/AuthContext";
import { ROLES } from "../../utils/roles";
import LoadingSpinner from "../../components/LoadingSpinner";
import PatientSearch from "../../components/PatientSearch";
import { formatCurrency, formatDate } from "../../utils/formatters";

const EMPTY_CARRYOVER = {
  consultation_date: "",
  department_name: "",
  doctor_name: "",
  reference_number: "",
  complaint: "",
  diagnosis: "",
  treatment_summary: "",
  total_billed: "",
  total_paid: "",
  follow_up_valid_until: "",
};

// Where a freshly registered visit goes next: the triage (nurse) screen.
// Only nurses and doctors may open it. Anyone else (e.g. reception) is sent
// to the queue board instead, where the patient now sits in the nurse queue,
// so they never land on an "unauthorized" page.
const TRIAGE_PATH = "/nurse";
const FALLBACK_PATH = "/queue";
const TRIAGE_ROLES = [ROLES.NURSE, ROLES.DOCTOR];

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
  const { user } = useContext(AuthContext);

  const [form, setForm] = useState({
    patient: "",
    department: "",
    doctor: "",
    consultation_type: "GENERAL",
  });

  const [errors, setErrors] = useState({});
  const [selectedPatient, setSelectedPatient] = useState(null);

  // "Returning from the previous records": the patient already paid for a
  // consultation before this system went live. No consultation fee is charged;
  // a brief summary is captured so the doctor can see it in the consultation room.
  const [isCarryover, setIsCarryover] = useState(false);
  const [carryover, setCarryover] = useState(EMPTY_CARRYOVER);
  const handleCarryoverChange = (e) => {
    const { name, value } = e.target;
    setCarryover((prev) => ({ ...prev, [name]: value }));
    if (errors[`carryover_${name}`]) setErrors((prev) => ({ ...prev, [`carryover_${name}`]: "" }));
  };
  const carryoverBalance = Math.max(
    (Number(carryover.total_billed) || 0) - (Number(carryover.total_paid) || 0),
    0
  );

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
    setIsCarryover(false);
    setCarryover(EMPTY_CARRYOVER);
  };

  const validate = () => {
    const newErrors = {};
    if (!form.patient) newErrors.patient = "Please select a patient";
    if (!form.department) newErrors.department = "Department is required";
    if (isCarryover) {
      const today = new Date().toISOString().slice(0, 10);
      if (!carryover.consultation_date) newErrors.carryover_consultation_date = "Date of the previous consultation is required";
      else if (carryover.consultation_date > today) newErrors.carryover_consultation_date = "Cannot be in the future";
      if (!carryover.reference_number.trim()) newErrors.carryover_reference_number = "Old receipt / file number is required";
      if (!carryover.diagnosis.trim() && !carryover.complaint.trim())
        newErrors.carryover_diagnosis = "Enter the complaint or diagnosis";
      if (!carryover.follow_up_valid_until) newErrors.carryover_follow_up_valid_until = "Follow-up valid-until date is required";
      else if (carryover.follow_up_valid_until < today) newErrors.carryover_follow_up_valid_until = "This follow-up window has already expired";
      const billed = Number(carryover.total_billed);
      const paid = Number(carryover.total_paid);
      if (carryover.total_billed === "" || Number.isNaN(billed) || billed < 0) newErrors.carryover_total_billed = "Enter the total billed";
      if (carryover.total_paid === "" || Number.isNaN(paid) || paid < 0) newErrors.carryover_total_paid = "Enter the total paid";
      else if (paid > billed) newErrors.carryover_total_paid = "Paid cannot exceed billed";
    }
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!validate()) return;

    setLoading(true);
    try {
      const payload = isCarryover
        ? {
            ...form,
            carryover: {
              ...carryover,
              total_billed: Number(carryover.total_billed),
              total_paid: Number(carryover.total_paid),
            },
          }
        : form;
      const res = await registerVisit(payload);
      const created = res?.data ?? res;
      if (created?.is_carryover) {
        toast.success("Visit registered from previous records — no consultation fee charged.");
      } else if (created?.is_follow_up) {
        toast.success("Follow-up visit registered — no consultation fee charged.");
      } else {
        toast.success("Visit registered successfully!");
      }
      // Straight on to triage (the visit is now waiting in the nurse queue).
      navigate(TRIAGE_ROLES.includes(user?.role) ? TRIAGE_PATH : FALLBACK_PATH);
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
                          : isCarryover
                          ? "Free — previous records"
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

            {/* Previous-records (go-live) carry-over — only offered when no system follow-up applies */}
            {selectedPatient && !activeFollowUp && (
              <div
                style={{
                  marginBottom: 'var(--space-4)',
                  padding: 'var(--space-3)',
                  border: '1px solid var(--border-default)',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                <label style={{ display: "flex", alignItems: "flex-start", gap: 8, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={isCarryover}
                    onChange={(e) => setIsCarryover(e.target.checked)}
                    style={{ marginTop: 4 }}
                  />
                  <span>
                    <strong>Returning patient from the previous records (already paid)</strong>
                    <div className="text-xs text-muted">
                      Use only for a consultation done before this system went live. No consultation fee is
                      charged; the details below are saved so the doctor can see them. New patients are
                      registered as normal.
                    </div>
                  </span>
                </label>

                {isCarryover && (
                  <div style={{ marginTop: 'var(--space-3)' }}>
                    <div className="field-row">
                      <div className="field">
                        <label className="field-label" htmlFor="co_date">
                          Previous consultation date <span className="required">*</span>
                        </label>
                        <input id="co_date" type="date" name="consultation_date"
                          className={`input ${errors.carryover_consultation_date ? "has-error" : ""}`}
                          value={carryover.consultation_date} onChange={handleCarryoverChange} />
                        {errors.carryover_consultation_date && <div className="field-error">{errors.carryover_consultation_date}</div>}
                      </div>
                      <div className="field">
                        <label className="field-label" htmlFor="co_ref">
                          Old receipt / file no. <span className="required">*</span>
                        </label>
                        <input id="co_ref" type="text" name="reference_number" maxLength={60}
                          className={`input ${errors.carryover_reference_number ? "has-error" : ""}`}
                          value={carryover.reference_number} onChange={handleCarryoverChange} />
                        {errors.carryover_reference_number && <div className="field-error">{errors.carryover_reference_number}</div>}
                      </div>
                      <div className="field">
                        <label className="field-label" htmlFor="co_valid">
                          Follow-up valid until <span className="required">*</span>
                        </label>
                        <input id="co_valid" type="date" name="follow_up_valid_until"
                          className={`input ${errors.carryover_follow_up_valid_until ? "has-error" : ""}`}
                          value={carryover.follow_up_valid_until} onChange={handleCarryoverChange} />
                        {errors.carryover_follow_up_valid_until && <div className="field-error">{errors.carryover_follow_up_valid_until}</div>}
                      </div>
                    </div>

                    <div className="field-row">
                      <div className="field">
                        <label className="field-label" htmlFor="co_dept">Department (previous)</label>
                        <input id="co_dept" type="text" name="department_name" className="input"
                          value={carryover.department_name} onChange={handleCarryoverChange} />
                      </div>
                      <div className="field">
                        <label className="field-label" htmlFor="co_doc">Doctor (previous)</label>
                        <input id="co_doc" type="text" name="doctor_name" className="input"
                          value={carryover.doctor_name} onChange={handleCarryoverChange} />
                      </div>
                    </div>

                    <div className="field">
                      <label className="field-label" htmlFor="co_diag">Diagnosis / complaint <span className="required">*</span></label>
                      <input id="co_diag" type="text" name="diagnosis" maxLength={255}
                        className={`input ${errors.carryover_diagnosis ? "has-error" : ""}`}
                        placeholder="e.g. Malaria, severe headache"
                        value={carryover.diagnosis} onChange={handleCarryoverChange} />
                      {errors.carryover_diagnosis && <div className="field-error">{errors.carryover_diagnosis}</div>}
                    </div>

                    <div className="field">
                      <label className="field-label" htmlFor="co_tx">Treatment given / medicines / tests (brief)</label>
                      <textarea id="co_tx" name="treatment_summary" className="textarea" rows={2}
                        value={carryover.treatment_summary} onChange={handleCarryoverChange} />
                    </div>

                    <div className="field-row">
                      <div className="field">
                        <label className="field-label" htmlFor="co_billed">Total billed <span className="required">*</span></label>
                        <input id="co_billed" type="number" min="0" step="0.01" name="total_billed"
                          className={`input ${errors.carryover_total_billed ? "has-error" : ""}`}
                          value={carryover.total_billed} onChange={handleCarryoverChange} />
                        {errors.carryover_total_billed && <div className="field-error">{errors.carryover_total_billed}</div>}
                      </div>
                      <div className="field">
                        <label className="field-label" htmlFor="co_paid">Total paid <span className="required">*</span></label>
                        <input id="co_paid" type="number" min="0" step="0.01" name="total_paid"
                          className={`input ${errors.carryover_total_paid ? "has-error" : ""}`}
                          value={carryover.total_paid} onChange={handleCarryoverChange} />
                        {errors.carryover_total_paid && <div className="field-error">{errors.carryover_total_paid}</div>}
                      </div>
                      <div className="field">
                        <label className="field-label">Remaining</label>
                        <div className="input" style={{ display: "flex", alignItems: "center" }}>
                          <strong>{formatCurrency(carryoverBalance)}</strong>
                        </div>
                      </div>
                    </div>
                    <div className="text-xs text-muted">
                      Billed / paid / remaining are saved for reference only. They are not added to this system's
                      invoices or revenue.
                    </div>
                  </div>
                )}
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
                    {activeFollowUp ? "Register Follow-up Visit" : isCarryover ? "Register (Previous Records)" : "Register Visit"}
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