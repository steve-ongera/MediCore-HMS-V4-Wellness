import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "../../context/ToastContext";
import { getMyQueue, saveVitals, getLatestVitals } from "../../services/api";
import StatusBadge from "../../components/StatusBadge";
import Modal from "../../components/Modal";
import LoadingSpinner from "../../components/LoadingSpinner";
import PatientSearch from "../../components/PatientSearch";
import { formatTimeAgo, formatDateTime } from "../../utils/formatters";

const EMPTY_VITALS = {
  weight_kg: "",
  height_cm: "",
  temperature_c: "",
  pulse_bpm: "",
  respiratory_rate: "",
  bp_systolic: "",
  bp_diastolic: "",
  oxygen_saturation: "",
};

const VITAL_FIELDS = Object.keys(EMPTY_VITALS);

export default function NurseDashboard() {
  const navigate = useNavigate();

  const [queue, setQueue] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedPatient, setSelectedPatient] = useState(null);
  const [showVitalsModal, setShowVitalsModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Changing this key remounts PatientSearch, which clears its text after a pick
  const [searchKey, setSearchKey] = useState(0);

  const [vitals, setVitals] = useState(EMPTY_VITALS);
  const [errors, setErrors] = useState({});

  // Previous vitals found for this patient (null = none / not loaded).
  // When set, the form was pre-filled and no field is mandatory.
  const [prefill, setPrefill] = useState(null);
  const [loadingPrev, setLoadingPrev] = useState(false);
  // Guards against a slow response landing after the modal was closed / another patient opened
  const requestId = useRef(0);

  useEffect(() => {
    loadQueue();
    const interval = setInterval(loadQueue, 15000);
    return () => clearInterval(interval);
  }, []);

  const loadQueue = async () => {
    try {
      const data = await getMyQueue("NURSE");
      setQueue(data || []);
    } catch (err) {
      toast.error(err.message || "Failed to load nurse queue");
    } finally {
      setLoading(false);
    }
  };

  const handleSelectPatient = (patient) => {
    const existingInQueue = queue.find((q) => q.patient === patient.id);
    if (existingInQueue) {
      toast.info("Patient is already in queue");
      openVitalsModal(existingInQueue);
    } else {
      toast.info("Please register a visit first before recording vitals");
    }
    setSearchKey((k) => k + 1);
  };

  const handleVitalsChange = (e) => {
    const { name, value } = e.target;
    setVitals((prev) => ({ ...prev, [name]: value }));
    if (errors[name]) setErrors((prev) => ({ ...prev, [name]: "" }));
  };

  // All fields are mandatory ONLY for a patient with no previous vitals.
  // If vitals were pre-filled, nothing is mandatory (but the form can't be saved fully empty).
  const mustFill = !prefill;

  const validateVitals = () => {
    const newErrors = {};

    if (mustFill) {
      if (!vitals.weight_kg || parseFloat(vitals.weight_kg) <= 0) newErrors.weight_kg = "Weight is required";
      if (!vitals.height_cm || parseFloat(vitals.height_cm) <= 0) newErrors.height_cm = "Height is required";
      if (!vitals.temperature_c) newErrors.temperature_c = "Temperature is required";
      if (!vitals.pulse_bpm || parseInt(vitals.pulse_bpm) <= 0) newErrors.pulse_bpm = "Pulse is required";
      if (!vitals.bp_systolic || parseInt(vitals.bp_systolic) <= 0) newErrors.bp_systolic = "Systolic BP is required";
      if (!vitals.bp_diastolic || parseInt(vitals.bp_diastolic) <= 0) newErrors.bp_diastolic = "Diastolic BP is required";
    } else {
      const anyValue = VITAL_FIELDS.some((f) => String(vitals[f]).trim() !== "");
      if (!anyValue) {
        toast.error("Enter at least one vital sign");
        return false;
      }
      // BP is a pair: if one half is given, the other must be too.
      if (vitals.bp_systolic && !vitals.bp_diastolic) newErrors.bp_diastolic = "Enter diastolic too";
      if (vitals.bp_diastolic && !vitals.bp_systolic) newErrors.bp_systolic = "Enter systolic too";
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const closeVitalsModal = () => {
    requestId.current += 1; // ignore any in-flight previous-vitals response
    setShowVitalsModal(false);
    setSelectedPatient(null);
    setVitals(EMPTY_VITALS);
    setPrefill(null);
    setLoadingPrev(false);
    setErrors({});
  };

  const handleSubmitVitals = async (e) => {
    e.preventDefault();
    if (!validateVitals()) return;

    // Send only the fields that have a value (blank strings are not valid numbers for the API).
    const filled = {};
    VITAL_FIELDS.forEach((f) => {
      if (String(vitals[f]).trim() !== "") filled[f] = vitals[f];
    });

    setSubmitting(true);
    try {
      await saveVitals({ visit: selectedPatient.visit, ...filled });
      toast.success("Vitals recorded successfully!");
      closeVitalsModal();
      navigate("/doctor");
    } catch (err) {
      toast.error(err.message || "Failed to record vitals");
    } finally {
      setSubmitting(false);
    }
  };

  // Opens the modal and, in the background, fetches this patient's most recent
  // vitals from an earlier visit so the nurse only has to update what changed.
  const openVitalsModal = async (entry) => {
    const myRequest = ++requestId.current;

    setSelectedPatient(entry);
    setVitals(EMPTY_VITALS);
    setPrefill(null);
    setErrors({});
    setShowVitalsModal(true);
    setLoadingPrev(true);

    try {
      const res = await getLatestVitals({ patient: entry.patient, exclude_visit: entry.visit });
      if (myRequest !== requestId.current) return; // modal closed / changed meanwhile

      if (res?.found) {
        const v = res.vitals || {};
        const next = {};
        VITAL_FIELDS.forEach((f) => {
          next[f] = v[f] === null || v[f] === undefined ? "" : String(v[f]);
        });
        setVitals(next);
        setPrefill({ visit_number: res.visit_number, recorded_at: res.recorded_at });
      }
    } catch {
      // Silent: if the lookup fails the nurse simply fills in the form as before.
    } finally {
      if (myRequest === requestId.current) setLoadingPrev(false);
    }
  };

  // Lets the nurse discard the pre-filled values and enter everything fresh.
  const startBlank = () => {
    setVitals(EMPTY_VITALS);
    setPrefill(null);
    setErrors({});
  };

  if (loading) return <LoadingSpinner />;

  return (
    <>
      <div className="page-header">
        <div>
          <div className="page-eyebrow">Nurse Station</div>
          <h1 className="page-title">Triage & Vitals</h1>
          <p className="page-subtitle">Record patient vitals before consultation</p>
        </div>
        <div className="page-header__actions">
          <button type="button" className="btn btn-secondary" onClick={loadQueue}>
            <i className="bi bi-arrow-clockwise  me-1"></i>
            Refresh
          </button>
        </div>
      </div>

      <div className="dashboard-grid">
        <div className="card">
          <div className="card-header">
            <div style={{ flex: 1 }}>
              <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap" }}>
                <h5 className="card-title" style={{ margin: 0 }}>Waiting for Triage</h5>
                <span className="badge badge-primary">{queue.length}</span>
              </div>
            </div>
          </div>

          <div className="card-body" style={{ paddingTop: "var(--space-4)" }}>
            {/* Patient search */}
            <div style={{ marginBottom: "var(--space-4)" }}>
              <PatientSearch
                key={searchKey}
                id="nurse_patient_search"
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
                <div className="empty-state__title">No patients waiting for triage</div>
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
                      <div className="text-xs text-tertiary mt-1">
                        Waiting: {formatTimeAgo(entry.created_at)}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => openVitalsModal(entry)}
                    >
                      <i className="bi bi-clipboard2-pulse  me-1"></i>
                      Record Vitals
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div>
          <div className="card">
            <div className="card-header">
              <h5 className="card-title">Quick Actions</h5>
            </div>
            <div className="card-body">
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                <button
                  type="button"
                  className="btn btn-primary btn-block"
                  onClick={() => navigate("/queue")}
                >
                  <i className="bi bi-hourglass-split  me-1"></i>
                  View Full Queue
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-block"
                  onClick={loadQueue}
                >
                  <i className="bi bi-arrow-clockwise  me-1"></i>
                  Refresh Queue
                </button>
              </div>
            </div>
          </div>

          <div className="card mt-4">
            <div className="card-header">
              <h5 className="card-title">Triage Guidelines</h5>
            </div>
            <div className="card-body text-sm">
              <ul style={{ paddingLeft: "var(--space-4)", display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                <li>Record all vital signs accurately</li>
                <li>Check for allergies before medication</li>
                <li>Flag urgent cases with priority</li>
                <li>Confirm patient identity before vitals</li>
              </ul>
            </div>
          </div>
        </div>
      </div>

      {/* Vitals Modal */}
      <Modal
        show={showVitalsModal}
        onClose={closeVitalsModal}
        title="Record Vitals"
        size="lg"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={closeVitalsModal}
              disabled={submitting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleSubmitVitals}
              disabled={submitting || loadingPrev}
            >
              {submitting ? (
                <>
                  <span className="spinner spinner-inverse  me-1" style={{ width: 16, height: 16 }} />
                  Saving...
                </>
              ) : (
                <>
                  <i className="bi bi-check2-circle  me-1"></i>
                  Save Vitals
                </>
              )}
            </button>
          </>
        }
      >
        {selectedPatient && (
          <div style={{
            marginBottom: "var(--space-4)",
            padding: "var(--space-3)",
            background: "var(--primary-soft)",
            borderRadius: "var(--radius-md)",
          }}>
            <strong>{selectedPatient.patient_name}</strong>
            <span className="text-tertiary ml-2 text-sm">
              #{selectedPatient.hospital_number}
            </span>
          </div>
        )}

        {/* Previous-vitals status */}
        {loadingPrev && (
          <div className="text-sm text-tertiary" style={{ marginBottom: "var(--space-4)", display: "flex", alignItems: "center", gap: 8 }}>
            <span className="spinner" style={{ width: 14, height: 14 }} />
            Checking for previous vitals...
          </div>
        )}

        {prefill && !loadingPrev && (
          <div
            style={{
              marginBottom: "var(--space-4)",
              padding: "var(--space-3)",
              background: "#fff8e6",
              border: "1px solid #f3d9a0",
              borderRadius: "var(--radius-md)",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <div className="text-sm">
              <i className="bi bi-clock-history" style={{ marginRight: 5 }}></i>
              <strong>Loaded from the last visit</strong>
              {prefill.visit_number ? ` (${prefill.visit_number}` : " ("}
              {prefill.recorded_at ? `, ${formatDateTime(prefill.recorded_at)})` : ")"}.
              <div className="text-xs text-tertiary" style={{ marginTop: 2 }}>
                These are old readings. Re-measure and update anything that has changed, then save.
                No field is mandatory.
              </div>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={startBlank}>
              Start blank
            </button>
          </div>
        )}

        <div className="field-row">
          <div className="field">
            <label className="field-label" htmlFor="vitals_weight">
              Weight (kg) {mustFill && <span className="required">*</span>}
            </label>
            <input
              id="vitals_weight"
              name="weight_kg"
              type="number"
              step="0.1"
              className={`input ${errors.weight_kg ? "has-error" : ""}`}
              placeholder="e.g., 70.5"
              value={vitals.weight_kg}
              onChange={handleVitalsChange}
            />
            {errors.weight_kg && <div className="field-error">{errors.weight_kg}</div>}
          </div>
          <div className="field">
            <label className="field-label" htmlFor="vitals_height">
              Height (cm) {mustFill && <span className="required">*</span>}
            </label>
            <input
              id="vitals_height"
              name="height_cm"
              type="number"
              step="0.1"
              className={`input ${errors.height_cm ? "has-error" : ""}`}
              placeholder="e.g., 175"
              value={vitals.height_cm}
              onChange={handleVitalsChange}
            />
            {errors.height_cm && <div className="field-error">{errors.height_cm}</div>}
          </div>
        </div>

        <div className="field-row">
          <div className="field">
            <label className="field-label" htmlFor="vitals_temperature">
              Temperature (°C) {mustFill && <span className="required">*</span>}
            </label>
            <input
              id="vitals_temperature"
              name="temperature_c"
              type="number"
              step="0.1"
              className={`input ${errors.temperature_c ? "has-error" : ""}`}
              placeholder="e.g., 36.5"
              value={vitals.temperature_c}
              onChange={handleVitalsChange}
            />
            {errors.temperature_c && <div className="field-error">{errors.temperature_c}</div>}
          </div>
          <div className="field">
            <label className="field-label" htmlFor="vitals_pulse">
              Pulse (BPM) {mustFill && <span className="required">*</span>}
            </label>
            <input
              id="vitals_pulse"
              name="pulse_bpm"
              type="number"
              className={`input ${errors.pulse_bpm ? "has-error" : ""}`}
              placeholder="e.g., 72"
              value={vitals.pulse_bpm}
              onChange={handleVitalsChange}
            />
            {errors.pulse_bpm && <div className="field-error">{errors.pulse_bpm}</div>}
          </div>
        </div>

        <div className="field-row">
          <div className="field">
            <label className="field-label" htmlFor="vitals_respiratory">
              Respiratory Rate
            </label>
            <input
              id="vitals_respiratory"
              name="respiratory_rate"
              type="number"
              className="input"
              placeholder="e.g., 16"
              value={vitals.respiratory_rate}
              onChange={handleVitalsChange}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="vitals_oxygen">
              Oxygen Saturation (%)
            </label>
            <input
              id="vitals_oxygen"
              name="oxygen_saturation"
              type="number"
              className="input"
              placeholder="e.g., 98"
              value={vitals.oxygen_saturation}
              onChange={handleVitalsChange}
            />
          </div>
        </div>

        <div className="field">
          <label className="field-label">
            Blood Pressure {mustFill && <span className="required">*</span>}
          </label>
          <div className="field-row">
            <div className="field">
              <input
                name="bp_systolic"
                type="number"
                className={`input ${errors.bp_systolic ? "has-error" : ""}`}
                placeholder="Systolic"
                value={vitals.bp_systolic}
                onChange={handleVitalsChange}
              />
              {errors.bp_systolic && <div className="field-error">{errors.bp_systolic}</div>}
            </div>
            <div className="field">
              <input
                name="bp_diastolic"
                type="number"
                className={`input ${errors.bp_diastolic ? "has-error" : ""}`}
                placeholder="Diastolic"
                value={vitals.bp_diastolic}
                onChange={handleVitalsChange}
              />
              {errors.bp_diastolic && <div className="field-error">{errors.bp_diastolic}</div>}
            </div>
          </div>
        </div>
      </Modal>
    </>
  );
}