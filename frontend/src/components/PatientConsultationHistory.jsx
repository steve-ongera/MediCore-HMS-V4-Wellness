// src/components/PatientConsultationHistory.jsx
//
// Reusable, read-only view of a patient's previous consultations — every
// detail: visit info, vitals, clinical notes, diagnoses, prescriptions,
// procedures, lab orders + results/files, radiology orders + reports/images.
//
// Usage (inline):
//   <PatientConsultationHistory patientId={patientId} excludeVisitId={visitId} />
//
// Usage (button that opens it in a modal — handy for pharmacy, lab, MCH, etc.):
//   <PatientHistoryButton patientId={p.id} patientName={p.full_name} />
//
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "../context/ToastContext";
import { getPatientConsultationHistory } from "../services/api";
import LoadingSpinner from "./LoadingSpinner";
import Modal from "./Modal";
import StatusBadge from "./StatusBadge";
import { formatDate, formatDateTime } from "../utils/formatters";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const val = (v, suffix = "") =>
  v === null || v === undefined || v === "" ? "—" : `${v}${suffix}`;

const money = (v) =>
  v === null || v === undefined || v === ""
    ? "—"
    : `KES ${Number(v).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

const VITAL_FIELDS = [
  ["Weight", "weight_kg", " kg"],
  ["Height", "height_cm", " cm"],
  ["BMI", "bmi", ""],
  ["Temp", "temperature_c", " °C"],
  ["Pulse", "pulse_bpm", " bpm"],
  ["Resp. rate", "respiratory_rate", "/min"],
  ["SpO₂", "oxygen_saturation", "%"],
];

const NOTE_FIELDS = [
  ["Chief Complaint", "chief_complaint"],
  ["History of Present Illness", "history_of_present_illness"],
  ["Physical Examination", "physical_examination"],
  ["Treatment Plan", "treatment_plan"],
  ["Additional Clinical Notes", "clinical_notes"],
];

const PAUSE_LABELS = {
  WAITING_LAB: "Waiting for lab results",
  WAITING_RADIOLOGY: "Waiting for radiology",
  PATIENT_NOT_READY: "Patient not ready",
  OTHER: "Other",
};

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const searchText = (c) =>
  [
    c.visit_number,
    c.department_name,
    c.doctor_name,
    c.branch_name,
    ...NOTE_FIELDS.map(([, k]) => c[k]),
    ...(c.diagnoses || []).flatMap((d) => [d.code, d.description, d.notes]),
    ...(c.prescriptions || []).map((p) => p.medicine_name),
    ...(c.lab_orders || []).flatMap((o) => [o.test_name, o.result?.result_text]),
    ...(c.radiology_orders || []).flatMap((o) => [o.test_name, o.result?.radiologist_notes]),
    ...(c.procedures || []).map((p) => p.description),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

// Opens a clean printable copy of one consultation (also works as "Save as PDF").
function printConsultation(c, patient) {
  const w = window.open("", "_blank", "width=900,height=1000");
  if (!w) {
    toast.error("Please allow pop-ups to print this consultation.");
    return;
  }

  const table = (heads, rows) =>
    rows.length
      ? `<table><thead><tr>${heads.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows
          .map((r) => `<tr>${r.map((x) => `<td>${esc(x)}</td>`).join("")}</tr>`)
          .join("")}</tbody></table>`
      : `<p class="muted">None recorded.</p>`;

  const v = c.vitals;
  const vitalsHtml = v
    ? table(
        ["Weight", "Height", "BMI", "Temp", "Pulse", "Resp", "BP", "SpO2"],
        [[
          val(v.weight_kg, " kg"), val(v.height_cm, " cm"), val(v.bmi), val(v.temperature_c, " °C"),
          val(v.pulse_bpm, " bpm"), val(v.respiratory_rate, "/min"),
          `${val(v.bp_systolic)}/${val(v.bp_diastolic)} mmHg`, val(v.oxygen_saturation, "%"),
        ]]
      )
    : `<p class="muted">No vitals recorded.</p>`;

  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Consultation ${esc(c.visit_number)}</title>
  <style>
    body{font-family:Helvetica,Arial,sans-serif;color:#111827;font-size:12px;margin:24px}
    h1{font-size:18px;margin:0 0 2px} h2{font-size:13px;margin:18px 0 6px;color:#1e40af;border-bottom:1px solid #e5e7eb;padding-bottom:3px}
    .muted{color:#6b7280} .grid{display:grid;grid-template-columns:1fr 1fr;gap:4px 24px}
    table{width:100%;border-collapse:collapse;margin-top:4px} th,td{border:1px solid #e5e7eb;padding:4px 6px;text-align:left;vertical-align:top}
    th{background:#f9fafb} pre{white-space:pre-wrap;font-family:inherit;margin:2px 0 8px}
  </style></head><body>
  <h1>Consultation Record — ${esc(patient?.full_name || "")}</h1>
  <div class="muted">Visit ${esc(c.visit_number)} · ${esc(formatDateTime(c.started_at))} · Printed ${esc(formatDateTime(new Date()))}</div>
  <h2>Visit</h2>
  <div class="grid">
    <div><b>Patient:</b> ${esc(patient?.full_name || c.patient_name)} (${esc(patient?.hospital_number || "—")})</div>
    <div><b>Doctor:</b> ${esc(val(c.doctor_name))}</div>
    <div><b>Department:</b> ${esc(val(c.department_name))}</div>
    <div><b>Branch:</b> ${esc(val(c.branch_name))}</div>
    <div><b>Status:</b> ${esc(c.status)}</div>
    <div><b>Completed:</b> ${esc(c.completed_at ? formatDateTime(c.completed_at) : "—")}</div>
    ${c.follow_up_days > 0 ? `<div><b>Free follow-up:</b> ${esc(c.follow_up_days)} day(s), until ${esc(formatDate(c.follow_up_valid_until))}</div>` : ""}
  </div>
  <h2>Vitals</h2>${vitalsHtml}
  <h2>Clinical Notes</h2>
  ${NOTE_FIELDS.map(([label, k]) => `<b>${esc(label)}</b><pre>${esc(c[k] || "Not recorded")}</pre>`).join("")}
  <h2>Diagnoses</h2>
  ${table(["ICD-10", "Description", "Primary", "Notes"], (c.diagnoses || []).map((d) => [d.code, d.description, d.is_primary ? "Yes" : "", d.notes || ""]))}
  <h2>Prescriptions</h2>
  ${table(["Medicine", "Dosage", "Frequency", "Duration", "Qty", "Instructions", "Dispensed"],
    (c.prescriptions || []).map((p) => [p.medicine_name, p.dosage, val(p.frequency), val(p.duration), p.quantity, val(p.instructions), p.is_dispensed ? "Yes" : "No"]))}
  <h2>Procedures</h2>
  ${table(["Description", "Amount", "Performed by", "Time"],
    (c.procedures || []).map((p) => [p.description, money(p.amount), val(p.performed_by_name), p.performed_at ? formatDateTime(p.performed_at) : "—"]))}
  <h2>Laboratory</h2>
  ${table(["Test", "Status", "Result", "Completed"],
    (c.lab_orders || []).map((o) => [o.test_name, o.status, o.result?.result_text || (o.result?.result_file ? "(file attached)" : "Pending"), o.result?.completed_at ? formatDateTime(o.result.completed_at) : "—"]))}
  <h2>Radiology</h2>
  ${table(["Test", "Status", "Radiologist notes", "Completed"],
    (c.radiology_orders || []).map((o) => [o.test_name, o.status, o.result?.radiologist_notes || (o.result?.report_file || o.result?.image_file ? "(file attached)" : "Pending"), o.result?.completed_at ? formatDateTime(o.result.completed_at) : "—"]))}
  </body></html>`;

  w.document.write(html);
  w.document.close();
  w.focus();
  w.print();
}

// ---------------------------------------------------------------------------
// Small presentational pieces
// ---------------------------------------------------------------------------
function Section({ icon, title, count, children }) {
  return (
    <div className="pch-section">
      <div className="pch-section__head">
        <i className={`bi ${icon}`}></i>
        <span>{title}</span>
        {typeof count === "number" && <span className="pch-count">{count}</span>}
      </div>
      {children}
    </div>
  );
}

function Fact({ label, value }) {
  return (
    <div className="pch-fact">
      <div className="pch-fact__label">{label}</div>
      <div className="pch-fact__value">{value}</div>
    </div>
  );
}

function FileLink({ href, icon, label }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="btn btn-secondary btn-sm">
      <i className={`bi ${icon} me-1`}></i>
      {label}
    </a>
  );
}

function Empty({ children }) {
  return <div className="pch-empty">{children}</div>;
}

// ---------------------------------------------------------------------------
// One consultation's full detail
// ---------------------------------------------------------------------------
function ConsultationDetail({ c }) {
  const v = c.vitals;
  const procedureTotal = (c.procedures || []).reduce((s, p) => s + Number(p.amount || 0), 0);

  return (
    <div className="pch-detail">
      <Section icon="bi-info-circle" title="Visit Information">
        <div className="pch-facts">
          <Fact label="Visit No." value={val(c.visit_number)} />
          <Fact label="Department" value={val(c.department_name)} />
          <Fact label="Doctor" value={val(c.doctor_name)} />
          <Fact label="Branch" value={val(c.branch_name)} />
          <Fact label="Started" value={c.started_at ? formatDateTime(c.started_at) : "—"} />
          <Fact label="Completed" value={c.completed_at ? formatDateTime(c.completed_at) : "—"} />
          <Fact label="Status" value={<StatusBadge status={c.status} />} />
          <Fact
            label="Visit Type"
            value={
              c.is_follow_up ? (
                <span className="badge badge-success">
                  Follow-up{c.follow_up_of_visit_number ? ` of ${c.follow_up_of_visit_number}` : ""}
                </span>
              ) : (
                "Paid consultation"
              )
            }
          />
          {c.follow_up_days > 0 && (
            <Fact
              label="Follow-up Granted"
              value={`${c.follow_up_days} day${c.follow_up_days !== 1 ? "s" : ""} (free until ${formatDate(c.follow_up_valid_until)})`}
            />
          )}
          {c.pause_reason && (
            <Fact label="Last Pause" value={`${PAUSE_LABELS[c.pause_reason] || c.pause_reason}${c.pause_notes ? ` — ${c.pause_notes}` : ""}`} />
          )}
        </div>
      </Section>

      <Section icon="bi-heart-pulse" title="Vitals">
        {v ? (
          <div className="pch-vitals">
            {VITAL_FIELDS.map(([label, key, suffix]) => (
              <div key={key} className="pch-vital">
                <div className="pch-vital__value">{val(v[key], suffix)}</div>
                <div className="pch-vital__label">{label}</div>
              </div>
            ))}
            <div className="pch-vital">
              <div className="pch-vital__value">
                {val(v.bp_systolic)}/{val(v.bp_diastolic)}
              </div>
              <div className="pch-vital__label">BP (mmHg)</div>
            </div>
          </div>
        ) : (
          <Empty>No vitals were recorded for this visit.</Empty>
        )}
      </Section>

      <Section icon="bi-file-text" title="Clinical Notes">
        {NOTE_FIELDS.map(([label, key]) => (
          <div key={key} className="pch-note">
            <div className="pch-note__label">{label}</div>
            {c[key] ? <div className="pch-note__text">{c[key]}</div> : <div className="pch-note__text pch-muted">Not recorded</div>}
          </div>
        ))}
      </Section>

      <Section icon="bi-clipboard-check" title="Diagnoses" count={c.diagnoses?.length || 0}>
        {c.diagnoses?.length ? (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr><th style={{ width: 110 }}>ICD-10</th><th>Description</th><th>Notes</th></tr>
              </thead>
              <tbody>
                {c.diagnoses.map((d) => (
                  <tr key={d.id}>
                    <td className="cell-primary"><strong>{d.code}</strong></td>
                    <td>
                      {d.description}{" "}
                      {d.is_primary && <span className="badge badge-primary">Primary</span>}
                    </td>
                    <td>{d.notes || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>No diagnoses recorded.</Empty>
        )}
      </Section>

      <Section icon="bi-capsule" title="Prescriptions" count={c.prescriptions?.length || 0}>
        {c.prescriptions?.length ? (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr><th>Medicine</th><th>Dosage</th><th>Frequency</th><th>Duration</th><th>Qty</th><th>Instructions</th><th>Status</th></tr>
              </thead>
              <tbody>
                {c.prescriptions.map((rx) => (
                  <tr key={rx.id}>
                    <td className="cell-primary">{rx.medicine_name}</td>
                    <td>{rx.dosage}</td>
                    <td>{val(rx.frequency)}</td>
                    <td>{val(rx.duration)}</td>
                    <td>{val(rx.quantity)}</td>
                    <td>{val(rx.instructions)}</td>
                    <td><StatusBadge status={rx.is_dispensed ? "DISPENSED" : "PENDING"} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>No medication prescribed.</Empty>
        )}
      </Section>

      <Section icon="bi-bandaid" title="Procedures" count={c.procedures?.length || 0}>
        {c.procedures?.length ? (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr><th>Description</th><th>Amount</th><th>Performed By</th><th>Time</th></tr>
              </thead>
              <tbody>
                {c.procedures.map((p) => (
                  <tr key={p.id}>
                    <td className="cell-primary">{p.description}</td>
                    <td>{money(p.amount)}</td>
                    <td>{val(p.performed_by_name)}</td>
                    <td>{p.performed_at ? formatDateTime(p.performed_at) : "—"}</td>
                  </tr>
                ))}
                <tr>
                  <td><strong>Total</strong></td>
                  <td colSpan={3}><strong>{money(procedureTotal)}</strong></td>
                </tr>
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>No procedures performed.</Empty>
        )}
      </Section>

      <Section icon="bi-droplet" title="Laboratory" count={c.lab_orders?.length || 0}>
        {c.lab_orders?.length ? (
          c.lab_orders.map((o) => (
            <div key={o.id} className="pch-order">
              <div className="pch-order__head">
                <strong>{o.test_name}</strong>
                <StatusBadge status={o.status} />
                {o.is_paid === false && <span className="badge badge-warning">Unpaid</span>}
                <span className="pch-muted pch-order__meta">
                  Ordered {o.ordered_at ? formatDateTime(o.ordered_at) : "—"}
                  {o.ordered_by_name ? ` by ${o.ordered_by_name}` : ""}
                </span>
              </div>
              {o.result ? (
                <div className="pch-order__body">
                  {o.result.result_text && <pre className="pch-pre">{o.result.result_text}</pre>}
                  <div className="pch-order__foot">
                    {o.result.result_file && <FileLink href={o.result.result_file} icon="bi-file-earmark-pdf" label="Open result file" />}
                    {o.result.completed_at && (
                      <span className="pch-muted">Resulted {formatDateTime(o.result.completed_at)}</span>
                    )}
                    {!o.result.result_text && !o.result.result_file && (
                      <span className="pch-muted">Result recorded with no text or file.</span>
                    )}
                  </div>
                </div>
              ) : (
                <div className="pch-muted pch-order__body">Result not available yet.</div>
              )}
            </div>
          ))
        ) : (
          <Empty>No lab tests ordered.</Empty>
        )}
      </Section>

      <Section icon="bi-radioactive" title="Radiology" count={c.radiology_orders?.length || 0}>
        {c.radiology_orders?.length ? (
          c.radiology_orders.map((o) => (
            <div key={o.id} className="pch-order">
              <div className="pch-order__head">
                <strong>{o.test_name}</strong>
                <StatusBadge status={o.status} />
                {o.is_paid === false && <span className="badge badge-warning">Unpaid</span>}
                <span className="pch-muted pch-order__meta">
                  Ordered {o.ordered_at ? formatDateTime(o.ordered_at) : "—"}
                  {o.ordered_by_name ? ` by ${o.ordered_by_name}` : ""}
                </span>
              </div>
              {o.result ? (
                <div className="pch-order__body">
                  {o.result.radiologist_notes && <pre className="pch-pre">{o.result.radiologist_notes}</pre>}
                  <div className="pch-order__foot">
                    {o.result.image_file && <FileLink href={o.result.image_file} icon="bi-image" label="View image" />}
                    {o.result.report_file && <FileLink href={o.result.report_file} icon="bi-file-earmark-pdf" label="Open report" />}
                    {o.result.completed_at && (
                      <span className="pch-muted">Reported {formatDateTime(o.result.completed_at)}</span>
                    )}
                    {!o.result.radiologist_notes && !o.result.image_file && !o.result.report_file && (
                      <span className="pch-muted">Report recorded with no notes or files.</span>
                    )}
                  </div>
                </div>
              ) : (
                <div className="pch-muted pch-order__body">Report not available yet.</div>
              )}
            </div>
          ))
        ) : (
          <Empty>No radiology ordered.</Empty>
        )}
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main reusable component
// ---------------------------------------------------------------------------
/**
 * Props
 *  - patientId        (required) patient UUID
 *  - excludeVisitId   hide the visit currently being consulted
 *  - limit            max number of past consultations to load (default: all)
 *  - title            card heading
 *  - showBackground   show allergies + medical history strip (default true)
 *  - defaultExpand    "first" | "all" | "none"   (default "first")
 *  - refreshKey       change this value to force a reload from the parent
 *  - emptyMessage     text shown when the patient has no earlier consultations
 */
export default function PatientConsultationHistory({
  patientId,
  excludeVisitId,
  limit,
  title = "Previous Consultations",
  showBackground = true,
  defaultExpand = "first",
  refreshKey = 0,
  emptyMessage = "This patient has no previous consultations.",
}) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [data, setData] = useState(null);
  const [expanded, setExpanded] = useState(() => new Set());
  const [query, setQuery] = useState("");
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    if (!patientId) {
      setData(null);
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    setLoading(true);
    setError("");

    getPatientConsultationHistory(patientId, { exclude_visit: excludeVisitId, limit })
      .then((res) => {
        if (cancelled) return;
        setData(res);
        const list = res?.consultations || [];
        if (defaultExpand === "all") setExpanded(new Set(list.map((c) => c.id)));
        else if (defaultExpand === "first" && list[0]) setExpanded(new Set([list[0].id]));
        else setExpanded(new Set());
      })
      .catch((err) => {
        if (cancelled) return;
        const msg = err.message || "Failed to load consultation history";
        setError(msg);
        toast.error(msg);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [patientId, excludeVisitId, limit, refreshKey, reloadTick, defaultExpand]);

  const consultations = data?.consultations || [];

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return consultations;
    return consultations.filter((c) => searchText(c).includes(q));
  }, [consultations, query]);

  const toggle = useCallback((id) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const allOpen = filtered.length > 0 && filtered.every((c) => expanded.has(c.id));
  const toggleAll = () => setExpanded(allOpen ? new Set() : new Set(filtered.map((c) => c.id)));

  const allergies = data?.allergies || [];
  const history = data?.medical_history || [];

  return (
    <>
      <style>{`
        .pch-toolbar { display:flex; flex-wrap:wrap; gap:8px; align-items:center; justify-content:space-between; margin-bottom: var(--space-3, .75rem); }
        .pch-toolbar__left { display:flex; align-items:center; gap:8px; }
        .pch-toolbar__right { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
        .pch-title { margin:0; font-size:.95rem; font-weight:600; }
        .pch-search { min-width: 220px; }
        .pch-bg { border:1px solid var(--border,#e5e7eb); border-radius:8px; padding:10px 12px; margin-bottom: var(--space-3,.75rem); background: var(--surface-muted,#f9fafb); font-size:.85rem; }
        .pch-bg__row { display:flex; flex-wrap:wrap; gap:6px; align-items:center; margin-bottom:4px; }
        .pch-bg__row:last-child { margin-bottom:0; }
        .pch-bg__label { font-weight:600; margin-right:4px; }
        .pch-item { border:1px solid var(--border,#e5e7eb); border-radius:10px; margin-bottom:10px; background: var(--surface,#fff); overflow:hidden; }
        .pch-item.is-open { border-color: var(--primary,#2563eb); }
        .pch-item__head { width:100%; display:flex; align-items:center; gap:12px; padding:12px 14px; background:none; border:none; text-align:left; cursor:pointer; }
        .pch-item__head:hover { background: var(--surface-muted,#f9fafb); }
        .pch-item__chev { transition: transform .15s; color: var(--text-muted,#6b7280); }
        .pch-item.is-open .pch-item__chev { transform: rotate(90deg); }
        .pch-item__main { flex:1; min-width:0; }
        .pch-item__line1 { display:flex; flex-wrap:wrap; gap:8px; align-items:center; font-weight:600; font-size:.9rem; }
        .pch-item__line2 { margin-top:3px; font-size:.82rem; color: var(--text-muted,#6b7280); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
        .pch-item__chips { display:flex; flex-wrap:wrap; gap:4px; margin-top:6px; }
        .pch-chip { font-size:.72rem; padding:2px 8px; border-radius:999px; background: var(--surface-muted,#f3f4f6); color: var(--text,#111827); }
        .pch-chip--dx { background: var(--primary-soft,#eff6ff); color: var(--primary,#2563eb); font-weight:600; }
        .pch-item__body { border-top:1px solid var(--border,#e5e7eb); padding:14px; }
        .pch-actions { display:flex; justify-content:flex-end; margin-bottom:8px; }
        .pch-section { margin-bottom:18px; }
        .pch-section:last-child { margin-bottom:0; }
        .pch-section__head { display:flex; align-items:center; gap:6px; font-weight:600; font-size:.85rem; margin-bottom:8px; color: var(--text,#111827); }
        .pch-count { min-width:18px; padding:0 6px; border-radius:999px; background: var(--surface-muted,#f3f4f6); font-size:.7rem; line-height:18px; text-align:center; font-weight:500; }
        .pch-facts { display:grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap:10px 16px; }
        .pch-fact__label { font-size:.72rem; color: var(--text-muted,#6b7280); text-transform:uppercase; letter-spacing:.03em; }
        .pch-fact__value { font-size:.875rem; font-weight:500; }
        .pch-vitals { display:grid; grid-template-columns: repeat(auto-fill, minmax(100px, 1fr)); gap:8px; }
        .pch-vital { border:1px solid var(--border,#e5e7eb); border-radius:8px; padding:8px; text-align:center; }
        .pch-vital__value { font-weight:600; font-size:.9rem; }
        .pch-vital__label { font-size:.7rem; color: var(--text-muted,#6b7280); }
        .pch-note { margin-bottom:10px; }
        .pch-note__label { font-size:.75rem; font-weight:600; color: var(--text-muted,#6b7280); margin-bottom:2px; }
        .pch-note__text { white-space:pre-wrap; font-size:.875rem; }
        .pch-muted { color: var(--text-muted,#6b7280); }
        .pch-empty { font-size:.85rem; color: var(--text-muted,#6b7280); padding:6px 0; }
        .pch-order { border:1px solid var(--border,#e5e7eb); border-radius:8px; padding:10px 12px; margin-bottom:8px; }
        .pch-order__head { display:flex; flex-wrap:wrap; gap:8px; align-items:center; font-size:.875rem; }
        .pch-order__meta { font-size:.78rem; margin-left:auto; }
        .pch-order__body { margin-top:8px; font-size:.85rem; }
        .pch-order__foot { display:flex; flex-wrap:wrap; gap:8px; align-items:center; margin-top:6px; }
        .pch-pre { white-space:pre-wrap; font-family:inherit; margin:0; padding:8px 10px; background: var(--surface-muted,#f9fafb); border-radius:6px; border:1px solid var(--border,#e5e7eb); }
      `}</style>

      <div className="pch-toolbar">
        <div className="pch-toolbar__left">
          <h6 className="pch-title">
            <i className="bi bi-clock-history me-1"></i> {title}
            {consultations.length > 0 && <span className="pch-count" style={{ marginLeft: 6 }}>{consultations.length}</span>}
          </h6>
        </div>
        <div className="pch-toolbar__right">
          {consultations.length > 1 && (
            <input
              type="search"
              className="input pch-search"
              placeholder="Search diagnosis, drug, test, doctor…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}
          {filtered.length > 1 && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={toggleAll}>
              <i className={`bi ${allOpen ? "bi-arrows-collapse" : "bi-arrows-expand"} me-1`}></i>
              {allOpen ? "Collapse all" : "Expand all"}
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setReloadTick((t) => t + 1)}
            disabled={loading}
            title="Reload"
          >
            <i className="bi bi-arrow-clockwise"></i>
          </button>
        </div>
      </div>

      {loading && <LoadingSpinner />}

      {!loading && error && (
        <div className="empty-state">
          <div className="empty-state__icon"><i className="bi bi-exclamation-triangle" style={{ fontSize: "1.5rem" }}></i></div>
          <h3 className="empty-state__title">Couldn't load history</h3>
          <p className="empty-state__desc">{error}</p>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setReloadTick((t) => t + 1)}>Try again</button>
        </div>
      )}

      {!loading && !error && (
        <>
          {showBackground && (allergies.length > 0 || history.length > 0) && (
            <div className="pch-bg">
              {allergies.length > 0 && (
                <div className="pch-bg__row">
                  <span className="pch-bg__label"><i className="bi bi-exclamation-triangle me-1"></i>Allergies:</span>
                  {allergies.map((a) => (
                    <span key={a.id} className="pch-chip">
                      {a.substance}
                      {a.reaction ? ` (${a.reaction})` : ""} · {a.severity}
                    </span>
                  ))}
                </div>
              )}
              {history.length > 0 && (
                <div className="pch-bg__row">
                  <span className="pch-bg__label"><i className="bi bi-journal-medical me-1"></i>Medical history:</span>
                  {history.map((h) => (
                    <span key={h.id} className="pch-chip" title={h.notes || ""}>
                      {h.condition}
                      {h.diagnosed_date ? ` · ${formatDate(h.diagnosed_date)}` : ""}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {consultations.length === 0 ? (
            <div className="empty-state">
              <div className="empty-state__icon"><i className="bi bi-journal-x" style={{ fontSize: "1.5rem" }}></i></div>
              <h3 className="empty-state__title">No previous consultations</h3>
              <p className="empty-state__desc">{emptyMessage}</p>
            </div>
          ) : filtered.length === 0 ? (
            <div className="pch-empty">No consultations match “{query}”.</div>
          ) : (
            filtered.map((c) => {
              const open = expanded.has(c.id);
              const primary = c.diagnoses?.find((d) => d.is_primary) || c.diagnoses?.[0];
              return (
                <div key={c.id} className={`pch-item ${open ? "is-open" : ""}`}>
                  <button type="button" className="pch-item__head" onClick={() => toggle(c.id)} aria-expanded={open}>
                    <i className="bi bi-chevron-right pch-item__chev"></i>
                    <div className="pch-item__main">
                      <div className="pch-item__line1">
                        <span>{formatDate(c.started_at)}</span>
                        <span className="pch-muted" style={{ fontWeight: 400 }}>{val(c.visit_number)}</span>
                        <StatusBadge status={c.status} />
                        {c.is_follow_up && <span className="badge badge-success">Follow-up</span>}
                      </div>
                      <div className="pch-item__line2">
                        {val(c.department_name)} · {val(c.doctor_name)}
                        {c.branch_name ? ` · ${c.branch_name}` : ""}
                        {c.chief_complaint ? ` · “${c.chief_complaint}”` : ""}
                      </div>
                      <div className="pch-item__chips">
                        {primary && <span className="pch-chip pch-chip--dx">{primary.code} {primary.description}</span>}
                        {(c.diagnoses?.length || 0) > 1 && <span className="pch-chip">+{c.diagnoses.length - 1} dx</span>}
                        {(c.prescriptions?.length || 0) > 0 && <span className="pch-chip">{c.prescriptions.length} Rx</span>}
                        {(c.lab_orders?.length || 0) > 0 && <span className="pch-chip">{c.lab_orders.length} lab</span>}
                        {(c.radiology_orders?.length || 0) > 0 && <span className="pch-chip">{c.radiology_orders.length} radiology</span>}
                        {(c.procedures?.length || 0) > 0 && <span className="pch-chip">{c.procedures.length} procedure</span>}
                      </div>
                    </div>
                  </button>

                  {open && (
                    <div className="pch-item__body">
                      <div className="pch-actions">
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => printConsultation(c, data?.patient)}
                        >
                          <i className="bi bi-printer me-1"></i> Print / Save PDF
                        </button>
                      </div>
                      <ConsultationDetail c={c} />
                    </div>
                  )}
                </div>
              );
            })
          )}
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Button + modal wrapper — drop into any page that has limited space
// ---------------------------------------------------------------------------
export function PatientHistoryButton({
  patientId,
  patientName,
  label = "Previous Consultations",
  className = "btn btn-secondary btn-sm",
  ...historyProps
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)} disabled={!patientId}>
        <i className="bi bi-clock-history me-1"></i> {label}
      </button>
      <Modal
        show={open}
        onClose={() => setOpen(false)}
        size="lg"
        title={`Consultation history${patientName ? ` — ${patientName}` : ""}`}
        footer={
          <button type="button" className="btn btn-secondary" onClick={() => setOpen(false)}>
            Close
          </button>
        }
      >
        {/* Mounted only while open, so nothing is fetched until the button is used */}
        {open && <PatientConsultationHistory patientId={patientId} {...historyProps} />}
      </Modal>
    </>
  );
}