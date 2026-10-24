import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { getAvailableEmergencyBays, getUsers, registerEmergencyVisit } from "../../services/api";
import PatientSearch from "../../components/PatientSearch";

export default function RegisterEmergency() {
  const navigate = useNavigate();

  const [selectedPatient, setSelectedPatient] = useState(null);
  const [patientError, setPatientError] = useState("");

  const [bays, setBays] = useState([]);
  const [doctors, setDoctors] = useState([]);

  const [form, setForm] = useState({
    bay: "", triage_level: "3", arrival_mode: "WALK_IN",
    chief_complaint: "", attending_doctor: "",
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    loadBays();
    loadDoctors();
  }, []);

  const loadBays = async () => {
    try {
      const data = await getAvailableEmergencyBays();
      setBays(data);
    } catch (err) {
      setError(err.message);
    }
  };

  const loadDoctors = async () => {
    try {
      const data = await getUsers({ role: "DOCTOR" });
      setDoctors(data.results ?? data);
    } catch (err) {
      setError(err.message);
    }
  };

  const handleFormChange = (field) => (e) => setForm((p) => ({ ...p, [field]: e.target.value }));

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!selectedPatient) {
      setPatientError("Please select a patient first.");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const ed = await registerEmergencyVisit({
        patient: selectedPatient.id,
        bay: form.bay || undefined,
        triage_level: Number(form.triage_level),
        arrival_mode: form.arrival_mode,
        chief_complaint: form.chief_complaint,
        attending_doctor: form.attending_doctor || undefined,
      });
      navigate(`/emergency/${ed.id}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <div className="page-header">
        <div>
          <div className="page-eyebrow">Emergency Department</div>
          <h1 className="page-title">Register Emergency Patient</h1>
          <p className="page-subtitle">Register a new emergency visit</p>
        </div>
        <div className="page-header__actions">
          <button className="btn btn-secondary" onClick={() => navigate("/emergency")}>
            <i className="bi bi-arrow-left  me-1"></i> Back to ED Board
          </button>
        </div>
      </div>

      {error && (
        <div className="card" style={{ marginBottom: "var(--space-4)", borderColor: "var(--danger)", background: "var(--danger-soft)" }}>
          <div className="card-body">
            <div className="text-danger">
              <i className="bi bi-exclamation-circle  me-1"></i> {error}
            </div>
          </div>
        </div>
      )}

      <div className="card" style={{ marginBottom: "var(--space-6)" }}>
        <div className="card-header">
          <h5 className="card-title">
            <i className="bi bi-search  me-1"></i> Step 1: Find Patient
          </h5>
        </div>
        <div className="card-body">
          {/* Group-wide search (/patients/search/): an emergency can be registered
              for a patient from any branch. */}
          <PatientSearch
            required
            id="emergency_patient_search"
            error={patientError}
            showFollowUp={false}
            onSelect={(p) => {
              setSelectedPatient(p);
              setPatientError("");
            }}
            onClear={() => setSelectedPatient(null)}
          />
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h5 className="card-title">
            <i className="bi bi-clipboard-plus  me-1"></i> Step 2: Triage & Registration
          </h5>
        </div>
        <div className="card-body">
          <form onSubmit={handleSubmit}>
            <div className="field-row">
              <div className="field">
                <label className="field-label">Bay (optional)</label>
                <select className="select" value={form.bay} onChange={handleFormChange("bay")}>
                  <option value="">No bay yet</option>
                  {bays.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.zone} - {b.bay_number} (KES {b.hourly_rate}/hr)
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="field-label">Triage Level <span className="required">*</span></label>
                <select className="select" value={form.triage_level} onChange={handleFormChange("triage_level")} required>
                  <option value="1">1 - Resuscitation (Immediate)</option>
                  <option value="2">2 - Emergent (&lt; 10 min)</option>
                  <option value="3">3 - Urgent (&lt; 30 min)</option>
                  <option value="4">4 - Less Urgent (&lt; 60 min)</option>
                  <option value="5">5 - Non-Urgent</option>
                </select>
              </div>
            </div>

            <div className="field-row">
              <div className="field">
                <label className="field-label">Arrival Mode <span className="required">*</span></label>
                <select className="select" value={form.arrival_mode} onChange={handleFormChange("arrival_mode")} required>
                  <option value="WALK_IN">Walk-in</option>
                  <option value="AMBULANCE">Ambulance</option>
                  <option value="POLICE">Police</option>
                  <option value="REFERRAL">Referral</option>
                  <option value="OTHER">Other</option>
                </select>
              </div>
              <div className="field">
                <label className="field-label">Attending Doctor</label>
                <select className="select" value={form.attending_doctor} onChange={handleFormChange("attending_doctor")}>
                  <option value="">Unassigned</option>
                  {doctors.map((d) => (
                    <option key={d.id} value={d.id}>{d.full_name}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="field">
              <label className="field-label">Chief Complaint <span className="required">*</span></label>
              <textarea
                className="textarea"
                placeholder="Describe the chief complaint..."
                value={form.chief_complaint}
                onChange={handleFormChange("chief_complaint")}
                required
              />
            </div>

            <div className="form-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => navigate("/emergency")}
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
                    <span className="spinner spinner-sm" style={{ display: "inline-block", width: "16px", height: "16px", marginRight: "var(--space-2)" }}></span>
                    Registering...
                  </>
                ) : (
                  <>
                    <i className="bi bi-hospital  me-1"></i> Register Emergency Visit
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