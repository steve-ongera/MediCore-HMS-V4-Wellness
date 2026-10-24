import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  getAvailableBeds,
  getWards,
  getUsers,
  admitPatient,
} from "../../services/api";
import PatientSearch from "../../components/PatientSearch";

export default function AdmitPatient() {
  const navigate = useNavigate();

  // Patient selection — the search box owns its own text/results state.
  // This page only needs the picked object (for the summary card + id).
  const [selectedPatient, setSelectedPatient] = useState(null);
  const [patientKey, setPatientKey] = useState(0); // bump to reset the search box

  const [wards, setWards] = useState([]);
  const [selectedWard, setSelectedWard] = useState("");
  const [beds, setBeds] = useState([]);

  const [doctors, setDoctors] = useState([]);

  const [form, setForm] = useState({
    bed: "",
    admitting_doctor: "",
    attending_doctor: "",
    admission_type: "EMERGENCY",
    admission_diagnosis: "",
    expected_discharge_date: "",
  });

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    loadWards();
    loadDoctors();
  }, []);

  useEffect(() => {
    if (selectedWard) loadBeds(selectedWard);
  }, [selectedWard]);

  const loadWards = async () => {
    try {
      // Backend now scopes this to the current user's accessible branch(es)
      // automatically — a receptionist only ever sees wards physically at
      // their own hospital.
      const data = await getWards();
      setWards(data.results ?? data);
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

  const loadBeds = async (wardId) => {
    try {
      // Also branch-scoped server-side, and further constrained to the
      // selected ward — which itself is already limited to this branch.
      const data = await getAvailableBeds(wardId);
      setBeds(data);
    } catch (err) {
      setError(err.message);
    }
  };

  const handleFormChange = (field) => (e) => {
    setForm((prev) => ({ ...prev, [field]: e.target.value }));
  };

  // Called by <PatientSearch>. The component uses the group-wide
  // /patients/search/ endpoint by default (NOT the branch-scoped list),
  // which is exactly what admission needs — a patient is a centralized
  // record across every branch, so admission must work for anyone
  // regardless of where they first registered.
  const handlePatientSelect = (patient) => {
    setSelectedPatient(patient);
    setError("");
  };

  // Fires on every keystroke after a selection — a stale patient must not
  // be submittable, so clear the page's selection too.
  const handlePatientClear = () => {
    setSelectedPatient(null);
  };

  // "Change" on the selected card: clear the page state AND remount the
  // search box (documented reset pattern) so its input text clears too.
  const handleChangePatient = () => {
    setSelectedPatient(null);
    setPatientKey((k) => k + 1);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!selectedPatient) {
      setError("Please select a patient first.");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const payload = {
        patient: selectedPatient.id,
        bed: form.bed,
        admitting_doctor: form.admitting_doctor,
        attending_doctor: form.attending_doctor || undefined,
        admission_type: form.admission_type,
        admission_diagnosis: form.admission_diagnosis,
        expected_discharge_date: form.expected_discharge_date || undefined,
      };
      const admission = await admitPatient(payload);
      navigate(`/inpatient/admissions/${admission.id}`);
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
          <div className="page-eyebrow">Inpatient Management</div>
          <h1 className="page-title">Admit Patient</h1>
          <p className="page-subtitle">Register a new patient admission</p>
        </div>
        <div className="page-header__actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => navigate("/inpatient/admissions")}
          >
            <i className="bi bi-arrow-left me-1"></i>
            Back to Admissions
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

      <div className="card" style={{ marginBottom: "var(--space-6)" }}>
        <div className="card-header">
          <h5 className="card-title">
            <i className="bi bi-search me-1"></i> Find Patient
          </h5>
        </div>
        <div className="card-body">
          {/* Shared PatientSearch component — group-wide search, debounced,
              out-of-order-safe. Selecting a patient populates selectedPatient;
              typing after a selection fires onClear so a stale patient can't
              be submitted. The built-in "selected" card is turned off because
              this page renders its own green confirmation card below (with
              a "Change" button that resets both states). */}
          <PatientSearch
            key={patientKey}
            id="admit-patient-search"
            label="Search Patient"
            placeholder="Search by name / phone / hospital number / national ID"
            showSelectedCard={false}
            onSelect={handlePatientSelect}
            onClear={handlePatientClear}
          />
        </div>
      </div>

      {selectedPatient && (
        <div
          className="card"
          style={{ marginBottom: "var(--space-6)", borderColor: "var(--success)" }}
        >
          <div className="card-body">
            <div className="flex items-center gap-3">
              <div className="avatar avatar-lg">
                <i className="bi bi-person-check fs-2xl"></i>
              </div>
              <div>
                <div className="text-sm text-success font-semibold">
                  <i className="bi bi-check-circle me-1"></i> Selected Patient
                </div>
                <div className="font-bold">{selectedPatient.full_name}</div>
                <div className="text-sm text-muted">
                  {selectedPatient.hospital_number} • {selectedPatient.phone}
                  {selectedPatient.home_branch_name &&
                    ` • Registered at ${selectedPatient.home_branch_name}`}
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

      <div className="card">
        <div className="card-header">
          <h5 className="card-title">
            <i className="bi bi-clipboard-plus me-1"></i> Admission Details
          </h5>
        </div>
        <div className="card-body">
          <form onSubmit={handleSubmit}>
            <div className="field-row">
              <div className="field">
                <label className="field-label">
                  Ward <span className="required">*</span>
                </label>
                <select
                  className="select"
                  value={selectedWard}
                  onChange={(e) => setSelectedWard(e.target.value)}
                  required
                >
                  <option value="">Select ward</option>
                  {wards.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label className="field-label">
                  Bed <span className="required">*</span>
                </label>
                <select
                  className="select"
                  value={form.bed}
                  onChange={handleFormChange("bed")}
                  required
                  disabled={!selectedWard}
                >
                  <option value="">Select bed</option>
                  {beds.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.bed_number} (KES {b.daily_rate}/day)
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="field-row">
              <div className="field">
                <label className="field-label">
                  Admitting Doctor <span className="required">*</span>
                </label>
                <select
                  className="select"
                  value={form.admitting_doctor}
                  onChange={handleFormChange("admitting_doctor")}
                  required
                >
                  <option value="">Select doctor</option>
                  {doctors.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.full_name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label className="field-label">Attending Doctor</label>
                <select
                  className="select"
                  value={form.attending_doctor}
                  onChange={handleFormChange("attending_doctor")}
                >
                  <option value="">Same as admitting doctor</option>
                  {doctors.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.full_name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="field-row">
              <div className="field">
                <label className="field-label">
                  Admission Type <span className="required">*</span>
                </label>
                <select
                  className="select"
                  value={form.admission_type}
                  onChange={handleFormChange("admission_type")}
                  required
                >
                  <option value="EMERGENCY">Emergency</option>
                  <option value="ELECTIVE">Elective</option>
                  <option value="TRANSFER_IN">Transfer In</option>
                  <option value="MATERNITY">Maternity</option>
                </select>
              </div>

              <div className="field">
                <label className="field-label">Expected Discharge Date</label>
                <input
                  type="date"
                  className="input"
                  value={form.expected_discharge_date}
                  onChange={handleFormChange("expected_discharge_date")}
                />
              </div>
            </div>

            <div className="field">
              <label className="field-label">Admission Diagnosis</label>
              <textarea
                className="textarea"
                value={form.admission_diagnosis}
                onChange={handleFormChange("admission_diagnosis")}
                placeholder="Enter admission diagnosis"
              />
            </div>

            <div className="form-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => navigate("/inpatient/admissions")}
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
                    Admitting...
                  </>
                ) : (
                  <>
                    <i className="bi bi-hospital me-1"></i> Admit Patient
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