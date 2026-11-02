//src/pages/dashboard/StaffRevenueTable.jsx
import { useEffect, useState, useCallback } from "react";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { toast } from "../../context/ToastContext";
import { getStaffRevenueToday } from "../../services/api";
import medicoreLogo from "../../assets/logo.png";

// ---------------------------------------------------------------------------
// PDF HEADER / FOOTER DETAILS (same as the receipt PDF) - EDIT THESE
// ---------------------------------------------------------------------------
const CLINIC = {
  name: "WELLNESS MEDICAL CLINIC",
  subtitle: "(Kwa Dr. Gordon)",
  addressLine1: "P.O BOX 80700, MOMBASA",
  addressLine2: "Tel:+254 712 109 615  |  Email: gordon21owens@yahoo.com",
  motto: "YOUR HEALTH, OUR PRIORITY",
  footerName: "Wellness Medical Clinic",
  poweredBy: "Powered by Medicore (www.medicore.com)",
};
const RC_LOGOS = { left: medicoreLogo, right: medicoreLogo };
const RC_NAVY = [31, 56, 100];
const RC_GREY = [242, 242, 242];
const RC_BORDER = [166, 166, 166];
const RC_BLACK = [0, 0, 0];

// Short Excel-style headers. Hover a header to see the full name.
const SHORT = {
  opd: "OPD",
  lab: "LAB",
  radiology: "RAD",
  pharmacy: "RX",
  procedures: "PROC",
  ipd: "IPD",
  emergency: "ER",
  otc: "OTC",
  other: "OTHER",
};

const CSS = `
  .xl-wrap{width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch;overscroll-behavior-x:contain;border:1px solid #d9dee5;border-radius:6px}
  .xl{width:100%;min-width:960px;border-collapse:separate;border-spacing:0;table-layout:fixed;font-size:12.5px;font-variant-numeric:tabular-nums;color:#0f172a}
  .xl th,.xl td{border-right:1px solid #d9dee5;border-bottom:1px solid #d9dee5;padding:6px 8px;text-align:right;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;background:#fff}
  .xl th:last-child,.xl td:last-child{border-right:0}
  .xl tbody tr:last-child td{border-bottom:0}
  .xl th{background:#f1f5f9;font-weight:700;font-size:11.5px;letter-spacing:.03em;color:#334155;cursor:default}
  .xl .name{text-align:left;width:130px;position:sticky;left:0;z-index:2;box-shadow:1px 0 0 #d9dee5}
  .xl th.name{z-index:3}
  .xl .num{width:auto}
  .xl .act{width:56px}
  .xl tbody tr:nth-child(even) td{background:#fafbfc}
  .xl tbody tr:hover td{background:#eef4ff}
  .xl .zero{color:#c3cad3}
  .xl .tot{font-weight:700}
  .xl .paid{color:#157a4b;font-weight:600}
  .xl th.top{background:#dbeafe;color:#1d4ed8}
  .xl tbody td.top{background:#eff6ff}
  .xl tfoot td{font-weight:700;background:#e2e8f0;border-top:2px solid #94a3b8;border-bottom:0}
  .xl-head{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}
  .xl-title{font-size:.95rem;font-weight:700;margin:0}
  .xl-sub{font-size:.75rem;color:#64748b}
  @media (max-width:640px){
    .xl{min-width:900px;font-size:12px}
    .xl .name{width:110px}
  }
`;

const fmt = (n) => (n ? Math.round(Number(n)).toLocaleString("en-US") : "-");

// Loads an image URL as a base64 PNG data URL (null if it fails)
const getImageBase64 = (url) =>
  new Promise((resolve) => {
    if (!url) return resolve(null);
    const img = new Image();
    img.crossOrigin = "Anonymous";
    img.src = url;
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      canvas.getContext("2d").drawImage(img, 0, 0);
      try {
        resolve(canvas.toDataURL("image/png"));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
  });

export default function StaffRevenueTable() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [hidden, setHidden] = useState(false);
  const [downloading, setDownloading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setData(await getStaffRevenueToday());
    } catch (err) {
      if (err.status === 403) setHidden(true); // not the owner: render nothing
      else setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 60000); // auto-refresh every minute
    return () => clearInterval(t);
  }, [load]);

  // -------------------------------------------------------------------------
  // PDF: same clinic format as the receipt (header, navy tables, grey rows,
  // footer on every page), laid out on landscape A4 so all columns fit.
  // -------------------------------------------------------------------------
  const handleDownloadPdf = async () => {
    if (!data || !data.rows.length) return;
    setDownloading(true);
    try {
      const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
      const pageWidth = doc.internal.pageSize.getWidth(); // 297
      const pageHeight = doc.internal.pageSize.getHeight(); // 210
      const marginX = 12;
      const year = new Date().getFullYear();
      const footerLineY = pageHeight - 14;

      const [logoLeft, logoRight] = await Promise.all([
        getImageBase64(RC_LOGOS.left),
        getImageBase64(RC_LOGOS.right),
      ]);

      // --- Header: logo far left, logo far right, clinic details centred ---
      const LOGO_TOP = 6;
      const LOGO_MAX_H = 14;
      const LOGO_MAX_W = 24;
      const drawLogo = (b64, side) => {
        if (!b64) return;
        const props = doc.getImageProperties(b64);
        const ratio = props.width / props.height || 1;
        let w = LOGO_MAX_H * ratio;
        let h = LOGO_MAX_H;
        if (w > LOGO_MAX_W) {
          w = LOGO_MAX_W;
          h = w / ratio;
        }
        const x = side === "left" ? marginX : pageWidth - marginX - w;
        doc.addImage(b64, "PNG", x, LOGO_TOP + (LOGO_MAX_H - h) / 2, w, h);
      };
      drawLogo(logoLeft, "left");
      drawLogo(logoRight, "right");

      doc.setFont("helvetica", "bold");
      doc.setFontSize(15);
      doc.setTextColor(...RC_NAVY);
      doc.text(CLINIC.name, pageWidth / 2, 11.5, { align: "center" });

      if (CLINIC.subtitle) {
        doc.setFontSize(8);
        doc.text(CLINIC.subtitle, pageWidth / 2, 16, { align: "center" });
      }

      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.5);
      doc.setTextColor(...RC_BLACK);
      doc.text(CLINIC.addressLine1, pageWidth / 2, 20, { align: "center" });
      doc.text(CLINIC.addressLine2, pageWidth / 2, 23.5, { align: "center" });

      if (CLINIC.motto) {
        doc.setFont("helvetica", "italic");
        doc.setTextColor(110, 110, 110);
        doc.text(CLINIC.motto, pageWidth / 2, 27, { align: "center" });
      }

      doc.setDrawColor(...RC_NAVY);
      doc.setLineWidth(0.6);
      doc.line(marginX, 29.5, pageWidth - marginX, 29.5);

      // --- Title + date ---
      doc.setFont("helvetica", "bold");
      doc.setFontSize(11);
      doc.setTextColor(...RC_NAVY);
      doc.text("DAILY REVENUE BY STAFF", pageWidth / 2, 35, { align: "center" });

      doc.setFont("helvetica", "normal");
      doc.setFontSize(6.5);
      doc.setTextColor(110, 110, 110);
      doc.text(
        `Generated ${new Date().toLocaleString("en-KE")}`,
        pageWidth - marginX,
        35,
        { align: "right" }
      );

      doc.setFontSize(8.5);
      doc.setTextColor(...RC_BLACK);
      doc.text(`Date: ${data.date}`, marginX, 40.5);
      if (data.top_source) {
        doc.text(
          `Top source: ${data.top_source.label} (KES ${fmt(data.top_source.amount)})`,
          pageWidth - marginX,
          40.5,
          { align: "right" }
        );
      }

      // --- Revenue table ---
      const cols = data.columns;
      const head = [["STAFF", ...cols.map((c) => SHORT[c.key] || c.label), "TOTAL", "PAID", "ACT"]];
      const body = data.rows.map((r) => [
        r.id ? r.name : "System",
        ...cols.map((c) => fmt(r.amounts[c.key])),
        fmt(r.total),
        fmt(r.collected),
        r.actions ? String(r.actions) : "-",
      ]);
      const foot = [[
        "TOTAL",
        ...cols.map((c) => fmt(data.totals.amounts[c.key])),
        fmt(data.totals.total),
        fmt(data.totals.collected),
        data.totals.actions ? String(data.totals.actions) : "-",
      ]];

      const columnStyles = { 0: { halign: "left", cellWidth: 42, fontStyle: "bold" } };
      const n = head[0].length;
      for (let i = 1; i < n; i++) columnStyles[i] = { halign: "right" };
      columnStyles[n - 3] = { halign: "right", fontStyle: "bold" }; // TOTAL
      columnStyles[n - 1] = { halign: "right", cellWidth: 14 }; // ACT

      autoTable(doc, {
        startY: 44,
        margin: { top: 14, left: marginX, right: marginX, bottom: 22 },
        head,
        body,
        foot,
        showFoot: "lastPage",
        theme: "grid",
        styles: {
          font: "helvetica",
          fontSize: 8,
          cellPadding: 1.8,
          overflow: "ellipsize",
          textColor: RC_BLACK,
          lineColor: [191, 191, 191],
          lineWidth: 0.2,
          valign: "middle",
        },
        headStyles: { fillColor: RC_NAVY, textColor: [255, 255, 255], fontStyle: "bold", lineColor: RC_NAVY, halign: "right" },
        footStyles: { fillColor: RC_GREY, textColor: RC_BLACK, fontStyle: "bold", lineColor: RC_BORDER },
        alternateRowStyles: { fillColor: RC_GREY },
        columnStyles,
        didParseCell: (hook) => {
          if (hook.section === "head" && hook.column.index === 0) hook.cell.styles.halign = "left";
          if (hook.section === "foot" && hook.column.index === 0) hook.cell.styles.halign = "left";
          // faint "-" for empty cells
          if (hook.section === "body" && hook.cell.raw === "-") hook.cell.styles.textColor = [170, 170, 170];
        },
      });

      // --- Key (what each short header means) ---
      let keyY = doc.lastAutoTable.finalY + 5;
      if (keyY > footerLineY - 12) {
        doc.addPage();
        keyY = 20;
      }
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7);
      doc.setTextColor(...RC_NAVY);
      doc.text("KEY", marginX, keyY);
      doc.setFont("helvetica", "normal");
      doc.setTextColor(...RC_BLACK);
      const key = cols.map((c) => `${SHORT[c.key] || c.key} = ${c.label}`).join("   |   ");
      doc.text(
        doc.splitTextToSize(
          `${key}   |   TOTAL = billed today   |   PAID = collected so far   |   ACT = actions done in the system`,
          pageWidth - marginX * 2 - 10
        ),
        marginX + 9,
        keyY
      );

      // --- Footer on every page ---
      const totalPages = doc.internal.getNumberOfPages();
      for (let p = 1; p <= totalPages; p++) {
        doc.setPage(p);
        doc.setDrawColor(...RC_BLACK);
        doc.setLineWidth(0.15);
        doc.line(marginX, footerLineY, pageWidth - marginX, footerLineY);

        doc.setFont("helvetica", "bold");
        doc.setFontSize(6.5);
        doc.setTextColor(...RC_BLACK);
        doc.text(`© ${year} ${CLINIC.footerName}. All rights reserved.`, marginX, footerLineY + 4);

        if (CLINIC.poweredBy) {
          doc.setFont("helvetica", "italic");
          doc.setFontSize(6);
          doc.setTextColor(90, 90, 90);
          doc.text(CLINIC.poweredBy, pageWidth - marginX, footerLineY + 4, { align: "right" });
        }

        doc.setFont("helvetica", "normal");
        doc.setFontSize(5.8);
        doc.setTextColor(90, 90, 90);
        doc.text("Confidential management report. Not for distribution.", marginX, footerLineY + 8);
        if (totalPages > 1) {
          doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, footerLineY + 8, { align: "right" });
        }
      }

      doc.save(`Staff_Revenue_${data.date}.pdf`);
    } catch (err) {
      console.error("PDF generation error:", err);
      toast.error("Failed to generate PDF.");
    } finally {
      setDownloading(false);
    }
  };

  if (hidden) return null;

  const topKey = data?.top_source?.key;
  const hasRows = !!data && data.rows.length > 0;

  return (
    <div className="card" style={{ width: "100%", marginBottom: "var(--space-6)" }}>
      <style>{CSS}</style>

      <div className="card-header xl-head">
        <div>
          <h5 className="xl-title">Today's Revenue (KES)</h5>
          <div className="xl-sub">{data?.date || ""} · billed per staff</div>
        </div>
        <button
          className="btn btn-secondary btn-sm"
          onClick={handleDownloadPdf}
          disabled={!hasRows || downloading}
          title="Download PDF"
        >
          {downloading ? (
            <span className="spinner-border spinner-border-sm" role="status" />
          ) : (
            <i className="bi bi-download"></i>
          )}
        </button>
      </div>

      <div className="card-body" style={{ padding: 12 }}>
        {loading && !data ? (
          <div className="text-center"><div className="spinner"></div></div>
        ) : error ? (
          <div className="text-danger text-sm">{error}</div>
        ) : !hasRows ? (
          <div className="text-muted text-center" style={{ fontSize: 13 }}>No revenue yet today.</div>
        ) : (
          <div className="xl-wrap">
            <table className="xl">
              <thead>
                <tr>
                  <th className="name">STAFF</th>
                  {data.columns.map((c) => (
                    <th key={c.key} className={`num ${c.key === topKey ? "top" : ""}`} title={c.label}>
                      {SHORT[c.key] || c.label}
                    </th>
                  ))}
                  <th className="num" title="Total billed today">TOTAL</th>
                  <th className="num" title="Amount already paid">PAID</th>
                  <th className="act" title="Consultations, orders, prescriptions, procedures, sales">ACT</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id || "system"}>
                    <td className="name" title={`${r.name}${r.role ? " · " + r.role : ""}`}>
                      {r.id ? r.name : "System"}
                    </td>
                    {data.columns.map((c) => {
                      const v = r.amounts[c.key];
                      return (
                        <td key={c.key} className={`${v ? "" : "zero"} ${c.key === topKey ? "top" : ""}`}>
                          {fmt(v)}
                        </td>
                      );
                    })}
                    <td className="tot">{fmt(r.total)}</td>
                    <td className="paid">{fmt(r.collected)}</td>
                    <td>{r.actions || "-"}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td className="name">TOTAL</td>
                  {data.columns.map((c) => (
                    <td key={c.key}>{fmt(data.totals.amounts[c.key])}</td>
                  ))}
                  <td>{fmt(data.totals.total)}</td>
                  <td>{fmt(data.totals.collected)}</td>
                  <td>{data.totals.actions || "-"}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}