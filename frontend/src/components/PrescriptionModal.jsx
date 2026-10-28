// src/components/PrescriptionModal.jsx
//
// Shared create / edit prescription modal.
//
// Use it on any page that prescribes medicine:
//
//   const [rxModal, setRxModal] = useState({ open: false, prescription: null });
//
//   <button onClick={() => setRxModal({ open: true, prescription: null })}>Prescribe</button>
//   <button onClick={() => setRxModal({ open: true, prescription: rx })}>Edit</button>
//
//   <PrescriptionModal
//     show={rxModal.open}
//     consultationId={consultation.id}
//     prescription={rxModal.prescription}      // null = create, object = edit
//     onClose={() => setRxModal({ open: false, prescription: null })}
//     onSaved={() => loadConsultation()}
//   />
//
// Props
//   show            boolean   - whether the modal is open
//   consultationId  string    - required when creating
//   prescription    object?   - an existing prescription (from the API) to edit
//   onClose         function  - called on cancel / after a successful save
//   onSaved         function  - called after a successful create or update (receives the saved row)
//   size            string?   - Modal size, defaults to "lg"
//   mode            string?   - "consultation" (default), "emergency" or "inpatient"
//   emergencyVisitId string   - required when creating in emergency mode
//   admissionId     string    - required when creating in inpatient mode
//
// Emergency mode edits an EmergencyMedicationOrder (dosage / route / quantity)
// instead of a consultation prescription:
//
//   <PrescriptionModal
//     mode="emergency"
//     show={medModal.open}
//     emergencyVisitId={id}
//     prescription={medModal.order}
//     onClose={...}
//     onSaved={() => load(true)}
//   />
import { useEffect, useState } from "react";
import { toast } from "../context/ToastContext";
import {
  createPrescription,
  updatePrescription,
  createEmergencyMedicationOrder,
  updateEmergencyMedicationOrder,
  createMedicationOrder,
  updateMedicationOrder,
} from "../services/api";
import Modal from "./Modal";
import MedicineSearch from "./MedicineSearch";
import { formatCurrency } from "../utils/formatters";

const EMPTY_RX = {
  medicine: "",
  dosage: "",
  frequency: "",
  duration: "",
  quantity: "",
  instructions: "",
  route: "IV",
};

export default function PrescriptionModal({
  show,
  consultationId,
  emergencyVisitId,
  admissionId,
  mode = "consultation",
  prescription = null,
  onClose,
  onSaved,
  size = "lg",
}) {
  const isEdit = Boolean(prescription);
  const isEmergency = mode === "emergency";
  const isInpatient = mode === "inpatient";
  const isOrder = isEmergency || isInpatient; // medication orders, not OPD prescriptions
  const noun = isOrder ? "Medication Order" : "Prescription";
  const defaultRoute = isInpatient ? "ORAL" : "IV";
  // Once doses have been given, the medicine itself can no longer be swapped.
  const medicineLocked = isEdit && Boolean(prescription?.has_administrations);

  const [form, setForm] = useState(EMPTY_RX);
  const [medKey, setMedKey] = useState(0); // bump to clear the medicine picker
  const [changeMedicine, setChangeMedicine] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Fill (edit) or clear (create) the form every time the modal opens.
  useEffect(() => {
    if (!show) return;
    setError("");
    setChangeMedicine(false);
    setMedKey((k) => k + 1);
    if (prescription) {
      setForm({
        medicine: prescription.medicine || "",
        dosage: prescription.dosage || "",
        frequency: prescription.frequency || "",
        duration: prescription.duration || "",
        quantity: prescription.quantity != null ? String(prescription.quantity) : "",
        instructions: prescription.instructions || "",
        route: prescription.route || defaultRoute,
      });
    } else {
      setForm({ ...EMPTY_RX, route: defaultRoute });
    }
  }, [show, prescription]);

  const setField = (name) => (e) => setForm((prev) => ({ ...prev, [name]: e.target.value }));

  // Live estimate. Uses the unit price returned with the prescription when
  // editing; for a brand-new prescription the picked medicine's price.
  const [pickedPrice, setPickedPrice] = useState(null);
  const unitPrice =
    pickedPrice != null
      ? Number(pickedPrice)
      : isEdit && !changeMedicine
      ? Number(prescription.unit_price || 0)
      : null;
  const qty = parseInt(form.quantity, 10) || 0;
  const estimate = unitPrice != null ? unitPrice * (qty || 1) : null;

  useEffect(() => {
    if (!show) setPickedPrice(null);
  }, [show]);

  const handleSubmit = async () => {
    if (!form.medicine) {
      setError("Select a medicine from the list");
      toast.error("Please select a medicine from the list");
      return;
    }
    if (!form.dosage.trim() || (isInpatient && !form.frequency.trim())) {
      toast.error("Please fill in all required fields");
      return;
    }

    setSubmitting(true);
    try {
      const quantity = parseInt(form.quantity, 10) || 1;
      let saved;
      if (isInpatient) {
        const payload = {
          medicine: form.medicine,
          dosage: form.dosage,
          route: form.route,
          frequency: form.frequency,
          quantity,
        };
        saved = isEdit
          ? await updateMedicationOrder(prescription.id, payload)
          : await createMedicationOrder({ admission: admissionId, ...payload });
        toast.success(isEdit ? "Medication order updated" : "Medication ordered");
      } else if (isEmergency) {
        const payload = {
          medicine: form.medicine,
          dosage: form.dosage,
          route: form.route,
          quantity,
        };
        saved = isEdit
          ? await updateEmergencyMedicationOrder(prescription.id, payload)
          : await createEmergencyMedicationOrder({ emergency_visit: emergencyVisitId, ...payload });
        toast.success(isEdit ? "Medication order updated" : "Medication ordered");
      } else {
        const payload = { ...form, quantity };
        delete payload.route;
        if (isEdit) {
          saved = await updatePrescription(prescription.id, payload);
          toast.success("Prescription updated");
        } else {
          saved = await createPrescription({ consultation: consultationId, ...payload });
          toast.success("Prescription created");
        }
      }
      onClose?.();
      onSaved?.(saved);
    } catch (err) {
      toast.error(err.message || `Failed to save ${noun.toLowerCase()}`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      show={show}
      onClose={() => {
        if (!submitting) onClose?.();
      }}
      title={isEdit ? `Edit ${noun}` : `New ${noun}`}
      size={size}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={handleSubmit} disabled={submitting}>
            {submitting ? (
              <span className="spinner-border spinner-border-sm" />
            ) : (
              <>
                <i className={`bi ${isEdit ? "bi-check2" : "bi-plus-lg"} me-1`}></i>
                {isEdit ? "Save Changes" : isOrder ? "Order" : "Prescribe"}
              </>
            )}
          </button>
        </>
      }
    >
      {isEdit && !changeMedicine ? (
        <div className="field">
          <label className="field-label">Medicine</label>
          <div className="flex items-center justify-between gap-2">
            <strong>{prescription.medicine_name}</strong>
            {!medicineLocked && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setChangeMedicine(true);
                setPickedPrice(null);
                setForm((prev) => ({ ...prev, medicine: "" }));
              }}
            >
              Change medicine
            </button>
            )}
          </div>
        </div>
      ) : (
        <MedicineSearch
          key={medKey}
          required
          id={`${mode}_medicine_search`}
          error={error}
          onSelect={(m) => {
            setForm((prev) => ({ ...prev, medicine: m.id }));
            setPickedPrice(m.unit_price ?? null);
            setError("");
          }}
          onClear={() => {
            setForm((prev) => ({ ...prev, medicine: "" }));
            setPickedPrice(null);
          }}
        />
      )}

      <div className="grid-2">
        <div className="field">
          <label className="field-label" htmlFor="rx_dosage">
            Dosage <span className="required">*</span>
          </label>
          <input
            id="rx_dosage"
            type="text"
            className="input"
            placeholder="e.g., 500mg"
            value={form.dosage}
            onChange={setField("dosage")}
          />
        </div>
        {isOrder ? (
          <div className="field">
            <label className="field-label" htmlFor="rx_route">Route</label>
            <select id="rx_route" className="select" value={form.route} onChange={setField("route")}>
              {isInpatient ? (
                <>
                  <option value="ORAL">Oral</option>
                  <option value="IV">IV</option>
                  <option value="IM">IM</option>
                  <option value="SC">SC</option>
                  <option value="TOPICAL">Topical</option>
                  <option value="OTHER">Other</option>
                </>
              ) : (
                <>
                  <option value="IV">IV</option>
                  <option value="IM">IM</option>
                  <option value="SC">SC</option>
                  <option value="ORAL">Oral</option>
                  <option value="OTHER">Other</option>
                </>
              )}
            </select>
          </div>
        ) : (
          <div className="field">
            <label className="field-label" htmlFor="rx_frequency">Frequency</label>
            <input
              id="rx_frequency"
              type="text"
              className="input"
              placeholder="e.g., 3x daily"
              value={form.frequency}
              onChange={setField("frequency")}
            />
          </div>
        )}
      </div>

      {isOrder ? (
        <div className="grid-2">
        {isInpatient && (
          <div className="field">
            <label className="field-label" htmlFor="rx_frequency">
              Frequency <span className="required">*</span>
            </label>
            <input
              id="rx_frequency"
              type="text"
              className="input"
              placeholder="e.g., 8 hourly, twice daily"
              value={form.frequency}
              onChange={setField("frequency")}
            />
          </div>
        )}
        <div className="field">
          <label className="field-label" htmlFor="rx_quantity">Quantity</label>
          <input
            id="rx_quantity"
            type="number"
            min="1"
            className="input"
            placeholder="e.g., 10"
            value={form.quantity}
            onChange={setField("quantity")}
          />
        </div>
        </div>
      ) : (
      <div className="grid-3">
        <div className="field">
          <label className="field-label" htmlFor="rx_duration">Duration</label>
          <input
            id="rx_duration"
            type="text"
            className="input"
            placeholder="e.g., 5 days"
            value={form.duration}
            onChange={setField("duration")}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="rx_quantity">Quantity</label>
          <input
            id="rx_quantity"
            type="number"
            min="1"
            className="input"
            placeholder="e.g., 10"
            value={form.quantity}
            onChange={setField("quantity")}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="rx_instructions">Instructions</label>
          <input
            id="rx_instructions"
            type="text"
            className="input"
            placeholder="e.g., After meals"
            value={form.instructions}
            onChange={setField("instructions")}
          />
        </div>
      </div>
      )}

      {estimate != null && (
        <div className="text-sm text-muted">
          Estimated amount: <strong>{formatCurrency(estimate)}</strong>
          <span> ({formatCurrency(unitPrice)} × {qty || 1}{isInpatient ? " per dose" : ""}). {isOrder ? "Billed each time a dose is given." : "Billed by pharmacy when dispensed."}</span>
        </div>
      )}
    </Modal>
  );
}