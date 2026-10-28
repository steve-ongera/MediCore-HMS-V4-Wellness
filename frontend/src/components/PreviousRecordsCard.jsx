// src/components/PreviousRecordsCard.jsx
//
// Brief "previous consultation" card for the doctor, built from records that
// were carried over from the old system at registration.
//
//   <PreviousRecordsCard patientId={consultation.patient} />
//
// Renders nothing when the patient has no carried-over records, so it is safe
// to drop on the consultation page for every patient.
//
// Needs in services/api.js:
//   export const getPreviousConsultations = (patientId) =>
//     unwrap(client.get("/previous-consultations/", { params: { patient: patientId } }));
import { useEffect, useState } from "react";
import { getPreviousConsultations } from "../services/api";
import { formatCurrency, formatDate } from "../utils/formatters";

export default function PreviousRecordsCard({ patientId }) {
  const [records, setRecords] = useState([]);

  useEffect(() => {
    if (!patientId) return;
    let cancelled = false;
    (async () => {
      try {
        const data = await getPreviousConsultations(patientId);
        if (!cancelled) setRecords(data.results ?? data ?? []);
      } catch {
        if (!cancelled) setRecords([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [patientId]);

  if (records.length === 0) return null;

  return (
    <div className="card" style={{ marginBottom: "var(--space-4)" }}>
      <div className="card-header">
        <h5 className="card-title">
          <i className="bi bi-clock-history me-1"></i> Previous consultation (before this system)
        </h5>
        <span className="badge badge-info">
          <span className="badge-dot"></span>Carried over
        </span>
      </div>
      <div className="card-body">
        {records.map((r) => (
          <div key={r.id} style={{ padding: "var(--space-2) 0", borderBottom: "1px solid var(--border-default)" }}>
            <div>
              <strong>{formatDate(r.consultation_date)}</strong>
              {r.department_name && <> • {r.department_name}</>}
              {r.doctor_name && <> • Dr. {r.doctor_name}</>}
              <span className="text-xs text-muted"> • Ref {r.reference_number}</span>
            </div>
            {r.diagnosis && <div><span className="text-muted">Diagnosis: </span>{r.diagnosis}</div>}
            {r.complaint && <div><span className="text-muted">Complaint: </span>{r.complaint}</div>}
            {r.treatment_summary && <div><span className="text-muted">Treatment: </span>{r.treatment_summary}</div>}
            <div className="text-xs text-muted" style={{ marginTop: 4 }}>
              Billed {formatCurrency(r.total_billed)} • Paid {formatCurrency(r.total_paid)} •{" "}
              Remaining <strong>{formatCurrency(r.balance)}</strong>
              {r.follow_up_valid_until && <> • Follow-up valid until {formatDate(r.follow_up_valid_until)}</>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}