import { useEffect, useState } from "react";
import * as XLSX from "xlsx";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { getReports } from "../../services/api";

// Local month as "YYYY-MM" (toISOString would use UTC and can be a day behind)
const PAGE_SIZE = 100; // keeps the browser fast with thousands of codes

const currentMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

// First and last day of a "YYYY-MM" month
const monthRange = (month) => {
  const [y, m] = month.split("-").map(Number);
  return [`${month}-01`, `${month}-${new Date(y, m, 0).getDate()}`];
};

// Every date from a to b as "YYYY-MM-DD", so the columns never depend on the data
const datesBetween = (a, b) => {
  const out = [];
  for (let t = Date.parse(a), end = Date.parse(b); t <= end && out.length < 366; t += 86400000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
};

// Typing "TB" matches every tuberculosis code (A15–A19)
const matches = (row, term) => {
  const t = term.trim().toLowerCase();
  if (!t) return true;
  if (t === "tb") return /^A1[5-9]/i.test(row.code);
  return `${row.code} ${row.description}`.toLowerCase().includes(t);
};

const stickyCode = { position: "sticky", left: 0, minWidth: 80, background: "var(--surface, #fff)", zIndex: 1 };
const stickyName = { ...stickyCode, left: 80, minWidth: 220 };
const control = { width: "auto", flex: "0 0 auto" };
const button = { ...control, whiteSpace: "nowrap" };
const dayCell = { textAlign: "center", minWidth: 36, padding: "6px 4px", border: "1px solid rgba(128,128,128,.25)" };

export default function DiseaseDailyMatrix() {
  const [month, setMonth] = useState(currentMonth);
  const [search, setSearch] = useState("");
  const [report, setReport] = useState(null);
  const [error, setError] = useState("");
  const [reportedOnly, setReportedOnly] = useState(false);
  const [page, setPage] = useState(0);

  useEffect(() => setPage(0), [search, reportedOnly]);

  const [mode, setMode] = useState("month");
  const [from, setFrom] = useState(() => `${currentMonth()}-01`);
  const [to, setTo] = useState(() => monthRange(currentMonth())[1]);

  const [dateFrom, dateTo] = mode === "month" ? (month ? monthRange(month) : ["", ""]) : [from, to];

  useEffect(() => {
    setReport(null);
    setError("");
    setPage(0);
    if (!dateFrom || !dateTo) return;
    let stale = false;
    getReports("disease_daily_matrix", { date_from: dateFrom, date_to: dateTo })
      .then((res) => {
        if (stale) return;
        // An old backend sends no "dates"; say so instead of showing false zeros
        if (!res.dates) setError("the server is running the old report code. Update ReportsView and restart Django.");
        else setReport(res);
      })
      .catch((err) => !stale && setError(err.message));
    return () => { stale = true; };
  }, [dateFrom, dateTo]);

  const days = datesBetween(dateFrom, dateTo);
  const oneMonth = dateFrom.slice(0, 7) === dateTo.slice(0, 7);
  // "2" inside one month, "2/12" when the range crosses months
  const label = (d) => (oneMonth ? String(Number(d.slice(8))) : `${Number(d.slice(8))}/${Number(d.slice(5, 7))}`);
  const rows = (report?.rows || []).filter((r) => matches(r, search) && (!reportedOnly || r.total > 0));
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const pageRows = rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const dayTotals = days.map((d) => rows.reduce((sum, r) => sum + (r.days[d] || 0), 0));
  const grandTotal = rows.reduce((sum, r) => sum + r.total, 0);

  // Built as arrays so the columns stay in order: Code, Disease, 1..31, Total
  const head = ["Code", "Disease", ...days.map(label), "Total"];
  const body = [
    ...rows.map((r) => [r.code, r.description, ...days.map((d) => r.days[d] || 0), r.total]),
    ["", "TOTAL", ...dayTotals, grandTotal],
  ];
  const filename = `daily_disease_tally_${dateFrom}_to_${dateTo}`;

  const exportExcel = () => {
    const sheet = XLSX.utils.aoa_to_sheet([head, ...body]);
    sheet["!cols"] = [{ wch: 8 }, { wch: 45 }, ...days.map(() => ({ wch: 4 })), { wch: 7 }];
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, "Daily tally");
    XLSX.writeFile(book, `${filename}.xlsx`);
  };

  const exportPDF = () => {
    const doc = new jsPDF({ orientation: "landscape", format: "a3" });
    doc.text(`Daily disease tally, ${dateFrom} to ${dateTo}`, 10, 12);
    autoTable(doc, {
      startY: 17,
      margin: { left: 10, right: 10 },
      head: [head],
      body,
      theme: "grid",
      styles: { fontSize: 7, cellPadding: 1, halign: "center" },
      columnStyles: { 0: { cellWidth: 14 }, 1: { halign: "left", cellWidth: 60 } },
      horizontalPageBreak: true, // long ranges continue on extra pages
      horizontalPageBreakRepeat: [0, 1],
      headStyles: { fillColor: [41, 98, 255] },
    });
    doc.save(`${filename}.pdf`);
  };

  return (
    <div className="card">
      <div className="card-header" style={{ display: "block" }}>
        <h5 className="card-title">Daily disease tally</h5>
        <div style={{ display: "flex", flexWrap: "nowrap", gap: 8, alignItems: "center", overflowX: "auto", paddingTop: 8 }}>
          <select className="input" style={control} aria-label="Filter by" value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="month">By month</option>
            <option value="range">By date range</option>
          </select>
          {mode === "month" ? (
            <input type="month" className="input" style={control} aria-label="Month" value={month} onChange={(e) => setMonth(e.target.value)} />
          ) : (
            <>
              <input type="date" className="input" style={control} aria-label="From date" value={from} onChange={(e) => setFrom(e.target.value)} />
              <span>to</span>
              <input type="date" className="input" style={control} aria-label="To date" value={to} onChange={(e) => setTo(e.target.value)} />
            </>
          )}
          <input className="input" style={{ flex: "1 1 160px", minWidth: 160, width: "auto" }} aria-label="Search disease" placeholder="Search: TB, malaria, J06…" value={search} onChange={(e) => setSearch(e.target.value)} />
          <label style={button}><input type="checkbox" checked={reportedOnly} onChange={(e) => setReportedOnly(e.target.checked)} /> Reported only</label>
          <button className="btn btn-secondary" style={button} disabled={!rows.length} onClick={exportExcel}>
            <i className="bi bi-file-earmark-excel me-1"></i> Excel
          </button>
          <button className="btn btn-secondary" style={button} disabled={!rows.length} onClick={exportPDF}>
            <i className="bi bi-file-earmark-pdf me-1"></i> PDF
          </button>
        </div>
      </div>
      <div className="card-body p-0">
          <div className="table-scroll" style={{ overflow: "auto", maxHeight: 560 }}>
            <table className="data-table" style={{ fontVariantNumeric: "tabular-nums" }}>
              <thead>
                <tr>
                  <th style={{ ...stickyCode, zIndex: 2 }}>Code</th>
                  <th style={{ ...stickyName, zIndex: 2 }}>Disease</th>
                  {days.map((d) => <th key={d} style={dayCell} title={d}>{label(d)}</th>)}
                  <th style={dayCell}>Total</th>
                </tr>
              </thead>
              <tbody>
                {!pageRows.length && (
                  <tr>
                    <td colSpan={days.length + 3} style={{ padding: 16 }}>
                      {error ? `Could not load the tally: ${error}` : report ? "No codes match this search." : "Loading tally…"}
                    </td>
                  </tr>
                )}
                {pageRows.map((r) => (
                  <tr key={r.code}>
                    <td className="cell-mono" style={stickyCode}>{r.code}</td>
                    <td style={stickyName}>{r.description}</td>
                    {days.map((d) => (
                      <td key={d} style={{ ...dayCell, background: r.days[d] ? "rgba(41,98,255,.14)" : undefined }}>
                        {r.days[d] || ""}
                      </td>
                    ))}
                    <td style={{ ...dayCell, fontWeight: 700 }}>{r.total}</td>
                  </tr>
                ))}
                {rows.length > 0 && <tr style={{ fontWeight: 700 }}>
                  <td style={stickyCode}></td>
                  <td style={stickyName}>Total</td>
                  {dayTotals.map((t, i) => <td key={i} style={dayCell}>{t || ""}</td>)}
                  <td style={dayCell}>{grandTotal}</td>
                </tr>}
              </tbody>
            </table>
          </div>
        {rows.length > PAGE_SIZE && (
          <div style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "flex-end", padding: 12 }}>
            <button className="btn btn-secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
            <span>Page {page + 1} of {pageCount} ({rows.length} codes)</span>
            <button className="btn btn-secondary" disabled={page + 1 >= pageCount} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        )}
      </div>
    </div>
  );
}