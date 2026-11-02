import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { toast } from "../../context/ToastContext";
import { getPatients, deletePatient } from "../../services/api";
import DataTable from "../../components/DataTable";
import SearchBar from "../../components/SearchBar";
import Pagination from "../../components/Pagination";
import ConfirmDialog from "../../components/ConfirmDialog";
import { formatDate, formatDateTime, initials } from "../../utils/formatters";
import medicoreLogo from "../../assets/logo.png";

// ---------------------------------------------------------------------------
// PATIENT LIST PDF — clinic details shown in the report header/footer
// (same clinic format as the receipt / payments PDFs)
// ---------------------------------------------------------------------------
const CLINIC = {
  name: "WELLNESS MEDICAL CLINIC",
  subtitle: "(Kwa Dr. Gordon)", // ("" to hide)
  addressLine1: "P.O BOX 80700, MOMBASA",
  addressLine2: "Tel:+254 712 109 615  |  Email: gordon21owens@yahoo.com",
  motto: "YOUR HEALTH, OUR PRIORITY", // ("" to hide)
  footerName: "Wellness Medical Clinic",
  poweredBy: "Powered by Medicore (www.medicore.com)", // ("" to hide)
};

const NAVY = [31, 56, 100];
const GREY = [242, 242, 242];
const BORDER = [191, 191, 191];
const BLACK = [0, 0, 0];
const MUTED = [110, 110, 110];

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

/**
 * Returns the National ID, or "N/A" for patients without one
 * (handles null, undefined, empty and whitespace-only values).
 */
const nationalIdOrNA = (value) => {
  const str = String(value ?? "").trim();
  return str || "N/A";
};

export default function PatientList() {
  const [patients, setPatients] = useState([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState("");
  const [deleteId, setDeleteId] = useState(null);
  const [showConfirm, setShowConfirm] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const exportMenuRef = useRef(null);
  const navigate = useNavigate();

  const pageSize = 20;

  useEffect(() => {
    loadPatients();
  }, [page, search]);

  // Close export dropdown on click outside
  useEffect(() => {
    const onClick = (e) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target)) {
        setExportOpen(false);
      }
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  const loadPatients = async () => {
    setLoading(true);
    try {
      const params = { page, page_size: pageSize };
      if (search) params.search = search;
      const data = await getPatients(params);
      setPatients(data.results || []);
      setTotal(data.count || 0);
    } catch (err) {
      toast.error(err.message || "Failed to load patients");
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = (id) => {
    setDeleteId(id);
    setShowConfirm(true);
  };

  const confirmDelete = async () => {
    if (!deleteId) return;
    try {
      await deletePatient(deleteId);
      toast.success("Patient deleted successfully");
      loadPatients();
    } catch (err) {
      toast.error(err.message || "Failed to delete patient");
    } finally {
      setShowConfirm(false);
      setDeleteId(null);
    }
  };

  /**
   * Helper to trigger browser download from a Blob
   */
  const downloadFile = (content, filename, mimeType) => {
    const blob = new Blob([content], { type: mimeType });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);
  };

  /**
   * Generate PDF Report for Patients List (A4 portrait, clinic format)
   */
  const generatePdf = async (exportData) => {
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    const pageWidth = doc.internal.pageSize.getWidth(); // 210
    const pageHeight = doc.internal.pageSize.getHeight(); // 297
    const margin = 12;
    const year = new Date().getFullYear();
    const footerLineY = pageHeight - 14;

    const logo = await getImageBase64(medicoreLogo);

    // --- Header: logo far LEFT, logo far RIGHT, clinic details centred ---
    const LOGO_TOP = 8;
    const LOGO_MAX_H = 15;
    const LOGO_MAX_W = 26;

    const drawLogo = (side) => {
      if (!logo) return;
      try {
        const props = doc.getImageProperties(logo);
        const ratio = props.width / props.height || 1;
        let w = LOGO_MAX_H * ratio;
        let h = LOGO_MAX_H;
        if (w > LOGO_MAX_W) {
          w = LOGO_MAX_W;
          h = w / ratio;
        }
        const x = side === "left" ? margin : pageWidth - margin - w;
        doc.addImage(logo, "PNG", x, LOGO_TOP + (LOGO_MAX_H - h) / 2, w, h);
      } catch (e) {
        console.warn("Could not render logo in PDF:", e);
      }
    };
    drawLogo("left");
    drawLogo("right");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(14);
    doc.setTextColor(...NAVY);
    doc.text(CLINIC.name, pageWidth / 2, 13, { align: "center" });

    if (CLINIC.subtitle) {
      doc.setFontSize(8);
      doc.text(CLINIC.subtitle, pageWidth / 2, 17.5, { align: "center" });
    }

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(...BLACK);
    doc.text(CLINIC.addressLine1, pageWidth / 2, 21.5, { align: "center" });
    doc.text(CLINIC.addressLine2, pageWidth / 2, 25, { align: "center" });

    if (CLINIC.motto) {
      doc.setFont("helvetica", "italic");
      doc.setFontSize(7);
      doc.setTextColor(...MUTED);
      doc.text(CLINIC.motto, pageWidth / 2, 28.5, { align: "center" });
    }

    doc.setDrawColor(...NAVY);
    doc.setLineWidth(0.6);
    doc.line(margin, 31, pageWidth - margin, 31);

    // --- Title + generated date ---
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.setTextColor(...NAVY);
    doc.text("PATIENT RECORDS REPORT", pageWidth / 2, 37, { align: "center" });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    doc.setTextColor(...MUTED);
    doc.text(`Generated: ${formatDateTime(new Date())}`, pageWidth - margin, 37, { align: "right" });

    // --- Filter / totals summary ---
    autoTable(doc, {
      startY: 40,
      theme: "plain",
      margin: { left: margin, right: margin },
      styles: { fontSize: 7.5, cellPadding: 1.2, textColor: BLACK },
      columnStyles: {
        0: { fontStyle: "bold", textColor: MUTED, cellWidth: 26 },
        1: { cellWidth: 67 },
        2: { fontStyle: "bold", textColor: MUTED, cellWidth: 26 },
        3: { cellWidth: 67 },
      },
      body: [["Search Query:", search || "All Patients", "Total Records:", `${exportData.length} patient(s)`]],
    });

    const startY = doc.lastAutoTable.finalY + 4;

    // --- Patients table (widths add up to 186 mm; long text wraps, nothing is cut off) ---
    autoTable(doc, {
      startY,
      head: [["Hospital #", "Full Name", "Branch", "Gender", "Age", "Phone", "National ID", "Registered"]],
      body: exportData.map((p) => [
        p.hospital_number || "-",
        p.full_name || "-",
        p.home_branch_name || "-",
        p.gender || "-",
        p.age ? String(p.age) : "-",
        p.phone || "-",
        nationalIdOrNA(p.national_id),
        formatDate(p.created_at) || "-",
      ]),
      margin: { top: 14, left: margin, right: margin, bottom: 20 },
      tableWidth: pageWidth - margin * 2,
      theme: "grid",
      styles: {
        font: "helvetica",
        fontSize: 7.2,
        cellPadding: 1.4,
        textColor: BLACK,
        lineColor: BORDER,
        lineWidth: 0.2,
        valign: "middle",
        overflow: "linebreak",
      },
      headStyles: {
        fillColor: NAVY,
        textColor: [255, 255, 255],
        fontStyle: "bold",
        fontSize: 7.5,
        lineColor: NAVY,
      },
      alternateRowStyles: { fillColor: GREY },
      columnStyles: {
        0: { cellWidth: 30, fontStyle: "bold" }, // Hospital #
        1: { cellWidth: 36, fontStyle: "bold" }, // Full Name
        2: { cellWidth: 22 }, // Branch
        3: { cellWidth: 14 }, // Gender
        4: { cellWidth: 10 }, // Age
        5: { cellWidth: 26 }, // Phone
        6: { cellWidth: 24 }, // National ID
        7: { cellWidth: 24 }, // Registered
      },
    });

    // --- Footer on every page ---
    const totalPages = doc.internal.getNumberOfPages();
    for (let p = 1; p <= totalPages; p++) {
      doc.setPage(p);

      doc.setDrawColor(...BLACK);
      doc.setLineWidth(0.15);
      doc.line(margin, footerLineY, pageWidth - margin, footerLineY);

      doc.setFont("helvetica", "bold");
      doc.setFontSize(6.5);
      doc.setTextColor(...BLACK);
      doc.text(`© ${year} ${CLINIC.footerName}. All rights reserved.`, margin, footerLineY + 4);

      if (CLINIC.poweredBy) {
        doc.setFont("helvetica", "italic");
        doc.setFontSize(6);
        doc.setTextColor(90, 90, 90);
        doc.text(CLINIC.poweredBy, pageWidth - margin, footerLineY + 4, { align: "right" });
      }

      doc.setFont("helvetica", "normal");
      doc.setFontSize(6);
      doc.setTextColor(90, 90, 90);
      doc.text("Confidential - Official Patient Records Summary", margin, footerLineY + 8);
      doc.text(`Page ${p} of ${totalPages}`, pageWidth - margin, footerLineY + 8, { align: "right" });
    }

    return doc;
  };

  /**
   * Generate CSV File Format
   */
  const generateCSV = (exportData) => {
    const headers = ["Hospital #", "Full Name", "Branch", "Gender", "Age", "Phone", "National ID", "Registered Date"];

    const escapeCsv = (val) => {
      if (val === null || val === undefined) return '""';
      const str = String(val).replace(/"/g, '""');
      return `"${str}"`;
    };

    const rows = exportData.map((p) => [
      escapeCsv(p.hospital_number),
      escapeCsv(p.full_name),
      escapeCsv(p.home_branch_name),
      escapeCsv(p.gender),
      escapeCsv(p.age),
      escapeCsv(p.phone),
      escapeCsv(nationalIdOrNA(p.national_id)),
      escapeCsv(formatDate(p.created_at)),
    ].join(","));

    return [headers.join(","), ...rows].join("\r\n");
  };

  /**
   * Generate XML Excel Format (.xls)
   */
  const generateExcelXML = (exportData) => {
    const rowsHtml = exportData.map((p) => `
      <tr>
        <td style="mso-number-format:'\\@';">${p.hospital_number || ""}</td>
        <td>${p.full_name || ""}</td>
        <td>${p.home_branch_name || ""}</td>
        <td>${p.gender || ""}</td>
        <td>${p.age || ""}</td>
        <td style="mso-number-format:'\\@';">${p.phone || ""}</td>
        <td style="mso-number-format:'\\@';">${nationalIdOrNA(p.national_id)}</td>
        <td>${formatDate(p.created_at) || ""}</td>
      </tr>
    `).join("");

    return `
      <html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">
        <head>
          <meta charset="utf-8" />
          <!--[if gte mso 9]>
          <xml>
            <x:ExcelWorkbook>
              <x:ExcelWorksheets>
                <x:ExcelWorksheet>
                  <x:Name>Patient Records</x:Name>
                  <x:WorksheetOptions><x:DisplayGridlines/></x:WorksheetOptions>
                </x:ExcelWorksheet>
              </x:ExcelWorksheets>
            </x:ExcelWorkbook>
          </xml>
          <![endif]-->
        </head>
        <body>
          <table>
            <thead>
              <tr style="background-color: #1e40af; color: #ffffff; font-weight: bold;">
                <th>Hospital #</th>
                <th>Full Name</th>
                <th>Branch</th>
                <th>Gender</th>
                <th>Age</th>
                <th>Phone</th>
                <th>National ID</th>
                <th>Registered Date</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
            </tbody>
          </table>
        </body>
      </html>
    `;
  };

  /**
   * Universal Export Handler
   */
  const handleExport = async (format) => {
    setExportOpen(false);
    setExporting(true);

    try {
      const params = { page: 1, page_size: 10000 };
      if (search) params.search = search;

      const data = await getPatients(params);
      const exportData = data.results || data || [];

      if (!exportData.length) {
        toast.error("No patient records to export.");
        return;
      }

      const timestamp = new Date().toISOString().slice(0, 10);

      if (format === "pdf") {
        const doc = await generatePdf(exportData);
        doc.save(`Patient_Records_${timestamp}.pdf`);
      } else if (format === "csv") {
        const csvContent = generateCSV(exportData);
        downloadFile(csvContent, `Patient_Records_${timestamp}.csv`, "text/csv;charset=utf-8;");
      } else if (format === "xlsx") {
        const excelContent = generateExcelXML(exportData);
        downloadFile(excelContent, `Patient_Records_${timestamp}.xls`, "application/vnd.ms-excel");
      }
      toast.success(`Exported ${exportData.length} records to ${format.toUpperCase()}`);
    } catch (err) {
      toast.error(err.message || "Failed to export patients");
    } finally {
      setExporting(false);
    }
  };

  const columns = [
    {
      key: "hospital_number",
      label: "Hospital #",
      render: (row) => <span className="cell-mono">{row.hospital_number}</span>,
    },
    {
      key: "full_name",
      label: "Patient Name",
      render: (row) => (
        <Link to={`/patients/${row.id}`} className="table-row-avatar table-row-avatar--link">
          <span className="avatar avatar-sm">
            {initials(row.full_name) || "?"}
          </span>
          <div>
            <div className="cell-primary">{row.full_name}</div>
            <div className="text-2xs text-tertiary">{row.gender || "—"}</div>
          </div>
        </Link>
      ),
    },
    {
      key: "home_branch_name",
      label: "Branch",
      render: (row) => row.home_branch_name || "—",
    },
    {
      key: "phone",
      label: "Phone",
      render: (row) => row.phone || "—",
    },
    {
      key: "national_id",
      label: "National ID",
      render: (row) => nationalIdOrNA(row.national_id),
    },
    {
      key: "age",
      label: "Age",
      render: (row) => row.age || "—",
    },
    {
      key: "created_at",
      label: "Registered",
      render: (row) => formatDate(row.created_at),
    },
    {
      key: "actions",
      label: "",
      render: (row) => (
        <div className="flex gap-1 justify-end">
          <Link
            to={`/patients/${row.id}`}
            className="btn-icon-only"
            title="View profile"
          >
            <i className="bi bi-person-vcard"></i>
          </Link>
          <Link
            to={`/patients/${row.id}/visits`}
            className="btn-icon-only"
            title="View visits"
          >
            <i className="bi bi-eye"></i>
          </Link>
          <Link
            to={`/patients/${row.id}/edit`}
            className="btn-icon-only"
            title="Edit patient"
          >
            <i className="bi bi-pencil"></i>
          </Link>
          <button
            className="btn-icon-only"
            style={{ color: "var(--danger-strong)" }}
            onClick={() => handleDelete(row.id)}
            title="Delete patient"
          >
            <i className="bi bi-trash"></i>
          </button>
        </div>
      ),
    },
  ];

  if (loading && patients.length === 0) {
    return (
      <div className="loading-screen">
        <div className="spinner spinner-lg"></div>
        <span className="loading-screen__label">Loading patients...</span>
      </div>
    );
  }

  return (
    <>
      <div className="page-header">
        <div>
          <div className="page-eyebrow">Reception</div>
          <h1 className="page-title">Patient Records</h1>
          <p className="page-subtitle">Manage all patient registrations</p>
        </div>
        <div className="page-header__actions">
          {/* Export Dropdown */}
          <div className="dropdown" ref={exportMenuRef} style={{ position: "relative" }}>
            <button
              className="btn btn-secondary"
              onClick={() => setExportOpen((o) => !o)}
              disabled={exporting}
            >
              {exporting ? (
                <>
                  <span className="spinner-border spinner-border-sm me-1" role="status" />
                  Exporting...
                </>
              ) : (
                <>
                  <i className="bi bi-download me-1"></i>
                  Export
                  <i className="bi bi-chevron-down ms-1"></i>
                </>
              )}
            </button>
            {exportOpen && (
              <div
                className="dropdown-menu show"
                style={{ position: "absolute", right: 0, top: "110%", zIndex: 20, minWidth: "160px" }}
              >
                <button className="dropdown-item" onClick={() => handleExport("xlsx")}>
                  <i className="bi bi-file-earmark-excel me-2"></i> Excel (.xls)
                </button>
                <button className="dropdown-item" onClick={() => handleExport("csv")}>
                  <i className="bi bi-file-earmark-text me-2"></i> CSV (.csv)
                </button>
                <button className="dropdown-item" onClick={() => handleExport("pdf")}>
                  <i className="bi bi-file-earmark-pdf me-2"></i> PDF Document
                </button>
              </div>
            )}
          </div>

          <Link to="/patients/register" className="btn btn-primary">
            <i className="bi bi-person-plus me-1"></i>
            Register Patient
          </Link>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <div className="flex items-center gap-3 flex-wrap">
            <SearchBar
              placeholder="Search by name, phone, or hospital #..."
              onSearch={(val) => {
                setSearch(val);
                setPage(1);
              }}
              delay={400}
            />
          </div>
          <div>
            <span className="text-tertiary text-sm">
              {total} patient{total !== 1 ? "s" : ""}
            </span>
          </div>
        </div>

        <div className="card-body p-0">
          <DataTable
            columns={columns}
            data={patients}
            loading={loading}
            emptyMessage="No patients found. Register a new patient to get started."
          />

          <Pagination page={page} count={total} pageSize={pageSize} onPageChange={setPage} />
        </div>
      </div>

      <ConfirmDialog
        show={showConfirm}
        onClose={() => setShowConfirm(false)}
        onConfirm={confirmDelete}
        title="Delete Patient"
        message="Are you sure you want to delete this patient? This action cannot be undone."
        variant="danger"
      />
    </>
  );
}