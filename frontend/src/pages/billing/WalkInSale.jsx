// src/pages/billing/WalkInSale.jsx
import { useEffect, useState } from "react";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { toast } from "../../context/ToastContext";
import MedicineSearch, {
  MedicineEditModal,
  MedicineAddModal,
  useCanEditMedicine,
} from "../../components/MedicineSearch";
import { searchMedicines, createOTCSale } from "../../services/api";
import { formatDateTime } from "../../utils/formatters";
import logoImage from "../../assets/logo.png";

const PAYMENT_METHODS = [
  { value: "CASH", label: "Cash" },
  { value: "MPESA", label: "M-Pesa" },
  { value: "CARD", label: "Card" },
];

const toArray = (data) => (Array.isArray(data) ? data : data?.results ?? []);

const UNIT_ICONS = {
  tablet: "bi-capsule",
  capsule: "bi-capsule",
  syrup: "bi-droplet-half",
  injection: "bi-syringe",
  cream: "bi-droplet",
  ointment: "bi-droplet",
  drops: "bi-eyedropper",
  inhaler: "bi-wind",
  suppository: "bi-capsule-pill",
};
const iconForUnit = (unit) => UNIT_ICONS[(unit || "").toLowerCase()] || "bi-capsule";

// ---------------------------------------------------------------------------
// RECEIPT PDF — EDIT THESE: clinic details shown on the receipt header/footer
// ---------------------------------------------------------------------------
const CLINIC = {
  name: "WELLNESS MEDICAL CLINIC",
  addressLine1: "P.O BOX 80700, MOMBASA", // <-- your P.O. Box + address
  addressLine2: "Tel:+254 712 109 615  |  Email: gordon21owens@yahoo.com", // <-- phone + email
  motto: "YOUR HEALTH, OUR PRIORITY", // <-- motto ("" to hide)
  footerName: "Wellness Medical Clinic",
  poweredBy: "Powered by Medicore (www.medicore.com)", // ("" to hide)
};

const RC_NAVY = [31, 56, 100];
const RC_GREY = [242, 242, 242];
const RC_BORDER = [166, 166, 166];
const RC_BLACK = [0, 0, 0];

const METHOD_LABEL = { CASH: "Cash", MPESA: "M-Pesa", CARD: "Card", INSURANCE: "Insurance" };

const money = (v) =>
  Number(v || 0).toLocaleString("en-KE", { minimumFractionDigits: 0, maximumFractionDigits: 2 });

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

// Builds the A5 receipt. ALWAYS exactly one page (no addPage anywhere).
// `sale` is the object returned by POST /otc-sales/.
async function buildReceiptPdf(sale) {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a5" });
  const pageWidth = doc.internal.pageSize.getWidth(); // 148
  const pageHeight = doc.internal.pageSize.getHeight(); // 210
  const marginX = 10;
  const year = new Date().getFullYear();

  const [base64Logo, base64Qr] = await Promise.all([getImageBase64(logoImage), getImageBase64(sale.qr_code)]);

  // --- Header: logo left, clinic details centred ---
  if (base64Logo) {
    const props = doc.getImageProperties(base64Logo);
    const ratio = props.width / props.height || 1;
    const maxH = 13;
    const maxW = 28;
    let drawW = maxH * ratio;
    let drawH = maxH;
    if (drawW > maxW) {
      drawW = maxW;
      drawH = drawW / ratio;
    }
    doc.addImage(base64Logo, "PNG", marginX, 6 + (maxH - drawH) / 2, drawW, drawH);
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(14);
  doc.setTextColor(...RC_NAVY);
  doc.text(CLINIC.name, pageWidth / 2, 12, { align: "center" });

  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.5);
  doc.setTextColor(...RC_BLACK);
  doc.text(CLINIC.addressLine1, pageWidth / 2, 16.5, { align: "center" });
  doc.text(CLINIC.addressLine2, pageWidth / 2, 19.5, { align: "center" });

  if (CLINIC.motto) {
    doc.setFont("helvetica", "italic");
    doc.setFontSize(6.5);
    doc.setTextColor(110, 110, 110);
    doc.text(CLINIC.motto, pageWidth / 2, 22.8, { align: "center" });
  }

  doc.setFont("helvetica", "normal");
  doc.setFontSize(5.5);
  doc.setTextColor(110, 110, 110);
  doc.text(
    `Generated ${new Date().toLocaleDateString("en-KE", { year: "numeric", month: "long", day: "numeric" })}`,
    pageWidth - marginX,
    8.5,
    { align: "right" }
  );

  doc.setDrawColor(...RC_NAVY);
  doc.setLineWidth(0.6);
  doc.line(marginX, 25.5, pageWidth - marginX, 25.5);

  // --- Title ---
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9.5);
  doc.setTextColor(...RC_NAVY);
  doc.text("OFFICIAL SALES RECEIPT", pageWidth / 2, 31, { align: "center" });

  // --- Receipt no + date ---
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(...RC_BLACK);
  doc.text(`Receipt No: ${sale.sale_number}`, marginX, 36.5);
  doc.text(`Date: ${new Date(sale.sold_at).toLocaleString("en-KE")}`, pageWidth - marginX, 36.5, {
    align: "right",
  });

  // --- Customer / payment info table ---
  autoTable(doc, {
    startY: 39.5,
    margin: { left: marginX, right: marginX },
    pageBreak: "avoid",
    body: [
      ["Customer", sale.customer_name || "Walk-in Customer"],
      ["Phone", sale.customer_phone || "-"],
      ["Payment Method", METHOD_LABEL[sale.payment_method] || sale.payment_method],
      ["Reference", sale.reference_number || "-"],
      ["Served By", sale.served_by_name || "-"],
    ],
    theme: "grid",
    styles: {
      font: "helvetica",
      fontSize: 7.5,
      cellPadding: 1.2,
      lineColor: RC_BORDER,
      lineWidth: 0.2,
      textColor: RC_BLACK,
      overflow: "ellipsize",
    },
    columnStyles: {
      0: { fontStyle: "bold", cellWidth: 30, fillColor: RC_GREY },
      1: { cellWidth: "auto" },
    },
  });

  // --- Items table (font shrinks for long carts so it stays on one page) ---
  const items = sale.items || [];
  const itemFont = items.length > 12 ? 5.8 : items.length > 8 ? 6.5 : 7;
  const itemPad = items.length > 12 ? 0.6 : items.length > 8 ? 0.9 : 1.1;

  autoTable(doc, {
    startY: doc.lastAutoTable.finalY + 3,
    margin: { left: marginX, right: marginX },
    pageBreak: "avoid",
    head: [["No", "Item", "Qty", "Unit Price", "Amount"]],
    body: items.map((it, i) => [
      String(i + 1),
      it.medicine_name,
      String(it.quantity),
      money(it.unit_price),
      money(it.subtotal),
    ]),
    theme: "grid",
    styles: {
      font: "helvetica",
      fontSize: itemFont,
      cellPadding: itemPad,
      overflow: "ellipsize",
      textColor: RC_BLACK,
      lineColor: [191, 191, 191],
      lineWidth: 0.2,
    },
    headStyles: { fillColor: RC_NAVY, textColor: [255, 255, 255], fontStyle: "bold", lineColor: RC_NAVY },
    alternateRowStyles: { fillColor: RC_GREY },
    columnStyles: {
      0: { cellWidth: 8, halign: "center" },
      1: { cellWidth: "auto" },
      2: { cellWidth: 12, halign: "center" },
      3: { cellWidth: 24, halign: "right" },
      4: { cellWidth: 24, halign: "right" },
    },
  });

  // --- Totals table ---
  const balance = Number(sale.balance || 0);
  const totalsRows = [
    ["Subtotal", `KES ${money(sale.subtotal)}`],
    ["Discount", `KES ${money(sale.discount)}`],
    ["Total", `KES ${money(sale.total_amount)}`],
    ["Amount Paid", `KES ${money(sale.amount_paid)}`],
  ];
  if (balance > 0) totalsRows.push(["Balance Due", `KES ${money(balance)}`]);
  else if (balance < 0) totalsRows.push(["Change Given", `KES ${money(Math.abs(balance))}`]);

  autoTable(doc, {
    startY: doc.lastAutoTable.finalY + 3,
    margin: { left: pageWidth / 2, right: marginX },
    pageBreak: "avoid",
    body: totalsRows,
    theme: "grid",
    styles: {
      font: "helvetica",
      fontSize: 7.5,
      cellPadding: 1.1,
      lineColor: RC_BORDER,
      lineWidth: 0.2,
      textColor: RC_BLACK,
    },
    columnStyles: {
      0: { fontStyle: "bold", fillColor: RC_GREY, cellWidth: 26 },
      1: { halign: "right" },
    },
    didParseCell: (data) => {
      if (data.section === "body" && data.row.index === 2) {
        data.cell.styles.fontStyle = "bold";
        data.cell.styles.fontSize = 8.5;
      }
      if (data.section === "body" && data.row.index === 4 && data.column.index === 1 && balance > 0) {
        data.cell.styles.textColor = [185, 28, 28];
        data.cell.styles.fontStyle = "bold";
      }
    },
  });

  // ================================================================
  // BOTTOM BLOCK pinned from page bottom: QR + stamp -> signatures -> footer
  // ================================================================
  const footerLineY = pageHeight - 15;
  const sigY = footerLineY - 12;
  const qrSize = 28;
  const qrX = marginX;
  const qrY = sigY - qrSize - 10;

  if (base64Qr) {
    doc.addImage(base64Qr, "PNG", qrX, qrY, qrSize, qrSize);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6);
    doc.setTextColor(110, 110, 110);
    doc.text("Scan to verify this receipt", qrX + qrSize / 2, qrY + qrSize + 3, { align: "center" });
  } else {
    doc.setDrawColor(...RC_BORDER);
    doc.setLineWidth(0.2);
    doc.rect(qrX, qrY, qrSize, qrSize);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6);
    doc.setTextColor(110, 110, 110);
    doc.text("Verification QR", qrX + qrSize / 2, qrY + qrSize / 2 - 1, { align: "center" });
    doc.text("unavailable", qrX + qrSize / 2, qrY + qrSize / 2 + 3, { align: "center" });
  }

  // Official stamp box
  const stampX = qrX + qrSize + 5;
  const stampWidth = pageWidth - stampX - marginX;
  doc.setDrawColor(...RC_BLACK);
  doc.setLineWidth(0.25);
  doc.rect(stampX, qrY, stampWidth, qrSize);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7);
  doc.setTextColor(...RC_BLACK);
  doc.text("Official Clinic Stamp", stampX + stampWidth / 2, qrY + 5, { align: "center" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6);
  doc.setTextColor(120, 120, 120);
  doc.text("(Stamp here)", stampX + stampWidth / 2, qrY + qrSize / 2 + 2, { align: "center" });

  // Signature lines
  doc.setDrawColor(...RC_BLACK);
  doc.setLineWidth(0.25);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7);
  doc.setTextColor(...RC_BLACK);
  doc.text("Cashier's Signature:", marginX, sigY);
  doc.line(marginX, sigY + 6, pageWidth / 2 - 3, sigY + 6);
  doc.text("Customer's Signature:", pageWidth / 2 + 3, sigY);
  doc.line(pageWidth / 2 + 3, sigY + 6, pageWidth - marginX, sigY + 6);

  // Footer
  doc.setDrawColor(...RC_BLACK);
  doc.setLineWidth(0.15);
  doc.line(marginX, footerLineY, pageWidth - marginX, footerLineY);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(6);
  doc.setTextColor(...RC_BLACK);
  doc.text(`© ${year} ${CLINIC.footerName}. All rights reserved.`, marginX, footerLineY + 4);

  if (CLINIC.poweredBy) {
    doc.setFont("helvetica", "italic");
    doc.setFontSize(5.5);
    doc.setTextColor(90, 90, 90);
    doc.text(CLINIC.poweredBy, pageWidth - marginX, footerLineY + 4, { align: "right" });
  }

  doc.setFont("helvetica", "normal");
  doc.setFontSize(5.2);
  doc.setTextColor(90, 90, 90);
  doc.text("This is an official sales receipt. Duplication is prohibited.", marginX, footerLineY + 7.5);

  return doc;
}

// Save the receipt as a PDF file
async function downloadReceiptPdf(sale) {
  const doc = await buildReceiptPdf(sale);
  doc.save(`receipt_${sale.sale_number}.pdf`);
}

// Print the exact same PDF (hidden iframe, falls back to opening a tab)
async function printReceiptPdf(sale) {
  const doc = await buildReceiptPdf(sale);
  const blobUrl = URL.createObjectURL(doc.output("blob"));

  const iframe = document.createElement("iframe");
  Object.assign(iframe.style, {
    position: "fixed",
    right: "0",
    bottom: "0",
    width: "1px",
    height: "1px",
    border: "0",
    opacity: "0",
    pointerEvents: "none",
  });
  iframe.src = blobUrl;

  const cleanup = () =>
    setTimeout(() => {
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
      URL.revokeObjectURL(blobUrl);
    }, 60000);

  iframe.onload = () => {
    setTimeout(() => {
      try {
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
      } catch {
        window.open(blobUrl, "_blank");
      } finally {
        cleanup();
      }
    }, 300);
  };

  document.body.appendChild(iframe);
}

function WalkInSaleStyles() {
  return (
    <style>{`
      .wis-catalog {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
        gap: var(--space-3);
        max-height: 420px;
        overflow-y: auto;
        padding-right: var(--space-1);
      }
      .wis-catalog__item {
        position: relative;
        display: flex;
      }
      .wis-catalog__item .wis-catalog__card {
        width: 100%;
      }
      .wis-catalog__card {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: var(--space-2);
        padding: var(--space-3);
        border: 1px solid var(--border-subtle);
        border-radius: var(--radius-md);
        text-align: left;
        background: var(--surface, #fff);
        transition: border-color var(--duration-fast) var(--ease-standard),
                    box-shadow var(--duration-fast) var(--ease-standard),
                    background var(--duration-fast) var(--ease-standard);
      }
      .wis-catalog__card:hover:not(:disabled) {
        border-color: var(--brand, var(--border-strong));
        box-shadow: var(--shadow-sm);
        background: var(--surface-hover);
      }
      .wis-catalog__card:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }
      .wis-catalog__edit {
        position: absolute;
        top: 6px;
        right: 6px;
        width: 24px;
        height: 24px;
        display: grid;
        place-items: center;
        border: 1px solid var(--border-default);
        border-radius: var(--radius-md);
        background: var(--surface, #fff);
        color: var(--text-secondary);
        font-size: 0.7rem;
        cursor: pointer;
        opacity: 0;
        transition: opacity var(--duration-fast) var(--ease-standard);
      }
      .wis-catalog__item:hover .wis-catalog__edit,
      .wis-catalog__edit:focus-visible {
        opacity: 1;
      }
      @media (hover: none) {
        .wis-catalog__edit { opacity: 1; }
      }
      .wis-catalog__icon {
        width: 36px;
        height: 36px;
        display: grid;
        place-items: center;
        border-radius: var(--radius-md);
        background: var(--surface-hover);
        color: var(--text-secondary);
        font-size: 1.1rem;
      }
      .wis-catalog__name {
        font-weight: var(--fw-medium);
        font-size: var(--fs-sm);
        color: var(--text-primary);
        line-height: 1.2;
      }
      .wis-catalog__price {
        font-family: var(--font-mono);
        font-size: var(--fs-xs);
        color: var(--text-secondary);
      }
      .wis-catalog__stock {
        font-size: var(--fs-2xs, 0.7rem);
        padding: 2px 6px;
        border-radius: var(--radius-sm, 4px);
        font-weight: var(--fw-medium);
      }
      .wis-catalog__stock--ok {
        background: var(--success-soft, #ecfdf5);
        color: var(--success-strong, #047857);
      }
      .wis-catalog__stock--low {
        background: var(--warning-soft, #fffbeb);
        color: var(--warning-strong, #b45309);
      }
      .wis-catalog__stock--out {
        background: var(--danger-soft);
        color: var(--danger-strong);
      }

      .wis-stepper {
        display: inline-flex;
        align-items: center;
        border: 1px solid var(--border-strong);
        border-radius: var(--radius-md);
        overflow: hidden;
      }
      .wis-stepper button {
        width: 28px;
        height: 28px;
        display: grid;
        place-items: center;
        color: var(--text-secondary);
        transition: background var(--duration-fast) var(--ease-standard), color var(--duration-fast) var(--ease-standard);
      }
      .wis-stepper button:hover {
        background: var(--surface-hover);
        color: var(--text-primary);
      }
      .wis-stepper span {
        width: 32px;
        text-align: center;
        font-family: var(--font-mono);
        font-size: var(--fs-sm);
        color: var(--text-primary);
      }

      .wis-summary-line {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: var(--space-2) 0;
        font-size: var(--fs-sm);
      }
      .wis-summary-line--total {
        border-top: 1px solid var(--border-subtle);
        border-bottom: 1px solid var(--border-subtle);
        margin: var(--space-2) 0 var(--space-4);
        padding: var(--space-3) 0;
        font-weight: var(--fw-semibold);
        font-size: var(--fs-md);
        color: var(--text-primary);
      }
    `}</style>
  );
}

export default function WalkInSale() {
  // Changing this key clears the MedicineSearch box after an item is added to the cart.
  const [searchKey, setSearchKey] = useState(0);

  // Every visible medicine, loaded once (no pagination) for the tap-to-add grid.
  const [catalog, setCatalog] = useState([]);
  const [catalogLoading, setCatalogLoading] = useState(true);

  const [cart, setCart] = useState([]);
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [discount, setDiscount] = useState("0");
  const [paymentMethod, setPaymentMethod] = useState("CASH");
  const [referenceNumber, setReferenceNumber] = useState("");
  const [amountPaid, setAmountPaid] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const [receipt, setReceipt] = useState(null);
  const [printing, setPrinting] = useState(false);
  const [downloading, setDownloading] = useState(false);

  // Edit / add medicine (same rights as the MedicineSearch dropdown).
  const canEditMedicine = useCanEditMedicine();
  const [editing, setEditing] = useState(null);
  const [adding, setAdding] = useState(false);

  const loadCatalog = async () => {
    setCatalogLoading(true);
    try {
      // Empty query = browse mode: the autocomplete endpoint returns every
      // visible medicine A-Z, unpaginated.
      const data = await searchMedicines("");
      setCatalog(toArray(data));
    } catch (err) {
      toast.error(err.message || "Failed to load medicine catalog");
    } finally {
      setCatalogLoading(false);
    }
  };

  useEffect(() => {
    loadCatalog();
  }, []);

  // Keeps the cart in sync when a medicine is edited (price, name, stock, hidden).
  const syncUpdatedMedicine = (updated) => {
    setCart((current) =>
      current
        .filter((item) => !(item.medicine.id === updated.id && updated.is_visible === false))
        .map((item) => {
          if (item.medicine.id !== updated.id) return item;
          const medicine = { ...item.medicine, ...updated };
          const max = Number(medicine.current_stock);
          const quantity =
            Number.isFinite(max) && max > 0 ? Math.min(item.quantity, max) : item.quantity;
          return { ...item, medicine, quantity };
        })
    );
    loadCatalog();
  };

  const handleMedicineSaved = (updated) => {
    setEditing(null);
    syncUpdatedMedicine(updated);
  };

  const handleMedicineCreated = (created) => {
    setAdding(false);
    toast.success(`${created.name} added`);
    loadCatalog();
  };

  const addToCart = (medicine) => {
    if (medicine.current_stock <= 0) return;
    setCart((current) => {
      const existing = current.find((item) => item.medicine.id === medicine.id);
      if (existing) {
        if (existing.quantity >= medicine.current_stock) return current;
        return current.map((item) =>
          item.medicine.id === medicine.id ? { ...item, quantity: item.quantity + 1 } : item
        );
      }
      return [...current, { medicine, quantity: 1 }];
    });
  };

  // Called by MedicineSearch when a medicine is picked from the dropdown.
  const handleMedicineSelect = (medicine) => {
    if (Number(medicine.current_stock) <= 0) {
      toast.error(`${medicine.name} is out of stock`);
    } else {
      addToCart(medicine);
    }
    setSearchKey((k) => k + 1); // clear the search box, ready for the next item
  };

  const updateQuantity = (medicineId, quantity) => {
    if (quantity < 1) return;
    setCart((current) =>
      current.map((item) => (item.medicine.id === medicineId ? { ...item, quantity } : item))
    );
  };

  const removeFromCart = (medicineId) => {
    setCart((current) => current.filter((item) => item.medicine.id !== medicineId));
  };

  const subtotal = cart.reduce((sum, item) => sum + Number(item.medicine.unit_price) * item.quantity, 0);
  const discountValue = Number(discount) || 0;
  const total = Math.max(subtotal - discountValue, 0);

  const resetSale = () => {
    setCart([]);
    setCustomerName("");
    setCustomerPhone("");
    setDiscount("0");
    setPaymentMethod("CASH");
    setReferenceNumber("");
    setAmountPaid("");
  };

  const handleCompleteSale = async (e) => {
    e.preventDefault();
    if (cart.length === 0) {
      toast.error("Add at least one item to the cart");
      return;
    }
    setSubmitting(true);
    try {
      const payload = {
        customer_name: customerName,
        customer_phone: customerPhone,
        discount: discountValue,
        payment_method: paymentMethod,
        reference_number: referenceNumber,
        amount_paid: amountPaid === "" ? total : Number(amountPaid),
        items: cart.map((item) => ({ medicine: item.medicine.id, quantity: item.quantity })),
      };
      const sale = await createOTCSale(payload);
      toast.success(`Sale ${sale.sale_number} completed`);
      setReceipt(sale);
      resetSale();
      loadCatalog();
    } catch (err) {
      toast.error(err.message || "Failed to complete sale");
    } finally {
      setSubmitting(false);
    }
  };

  const handlePrintReceipt = async () => {
    if (!receipt || printing) return;
    setPrinting(true);
    try {
      await printReceiptPdf(receipt);
    } catch (err) {
      toast.error("Could not prepare the receipt for printing");
    } finally {
      setPrinting(false);
    }
  };

  const handleDownloadReceipt = async () => {
    if (!receipt || downloading) return;
    setDownloading(true);
    try {
      await downloadReceiptPdf(receipt);
    } catch (err) {
      toast.error("Could not generate the receipt PDF");
    } finally {
      setDownloading(false);
    }
  };

  const stockBadgeClass = (medicine) => {
    if (medicine.current_stock <= 0) return "wis-catalog__stock--out";
    if (medicine.is_low_stock) return "wis-catalog__stock--low";
    return "wis-catalog__stock--ok";
  };

  return (
    <>
      <WalkInSaleStyles />

      <div className="page-header">
        <div>
          <div className="page-eyebrow">Pharmacy</div>
          <h1 className="page-title">Walk-in Sale / POS</h1>
          <p className="page-subtitle">Sell medicine directly over the counter — no patient record required</p>
        </div>
      </div>

      <div className="grid-8-4">
        {/* Left Column - 8 columns: Medicine Selection */}
        <div className="grid-8-4__main">
          <div className="card">
            <div className="card-header">
              <h2 className="card-title">Find Medicine</h2>
              <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
                <span className="text-xs text-faint">
                  {catalogLoading ? "Loading catalog..." : `${catalog.length} item${catalog.length !== 1 ? "s" : ""}`}
                </span>
                {canEditMedicine && (
                  <button type="button" className="btn btn-outline btn-sm" onClick={() => setAdding(true)}>
                    <i className="bi bi-plus-lg" style={{ marginRight: "var(--space-1)" }}></i>
                    Add new medicine
                  </button>
                )}
              </div>
            </div>
            <div className="card-body">
              <MedicineSearch
                key={searchKey}
                id="walkin_medicine_search"
                label="Search medicine"
                placeholder="Click to browse or type a medicine / generic name..."
                onSelect={handleMedicineSelect}
                onMedicineUpdated={syncUpdatedMedicine}
                onMedicineCreated={loadCatalog}
                renderOption={(medicine) => (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "var(--space-3)",
                      opacity: Number(medicine.current_stock) <= 0 ? 0.5 : 1,
                    }}
                  >
                    <div className="min-w-0">
                      <div className="font-medium truncate">{medicine.name}</div>
                      <div className="text-2xs text-faint truncate">
                        {medicine.generic_name || "—"} &middot;{" "}
                        {Number(medicine.current_stock) <= 0
                          ? "Out of stock"
                          : `${medicine.current_stock} ${medicine.unit}${medicine.current_stock !== 1 ? "s" : ""} in stock`}
                      </div>
                    </div>
                    <span className="font-mono text-sm flex-shrink-0">
                      KES {Number(medicine.unit_price).toLocaleString()}
                    </span>
                  </div>
                )}
              />

              {catalogLoading ? (
                <p className="text-xs text-faint mt-3">Loading medicines...</p>
              ) : catalog.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-state__icon">
                    <i className="bi bi-capsule" style={{ fontSize: "1.25rem" }}></i>
                  </div>
                  <div className="empty-state__title">No medicines in catalog</div>
                  <div className="empty-state__desc">Add medicines under Pharmacy &middot; Inventory first.</div>
                </div>
              ) : (
                <div className="wis-catalog mt-3">
                  {catalog.map((medicine) => (
                    <div className="wis-catalog__item" key={medicine.id}>
                      <button
                        type="button"
                        className="wis-catalog__card"
                        onClick={() => addToCart(medicine)}
                        disabled={medicine.current_stock <= 0}
                        title={medicine.current_stock <= 0 ? "Out of stock" : `Add ${medicine.name} to cart`}
                      >
                        <span className="wis-catalog__icon">
                          <i className={`bi ${iconForUnit(medicine.unit)}`}></i>
                        </span>
                        <span className="wis-catalog__name">{medicine.name}</span>
                        <span className="wis-catalog__price">
                          KES {Number(medicine.unit_price).toLocaleString()}
                        </span>
                        <span className={`wis-catalog__stock ${stockBadgeClass(medicine)}`}>
                          {medicine.current_stock <= 0
                            ? "Out of stock"
                            : `${medicine.current_stock} ${medicine.unit}${medicine.current_stock !== 1 ? "s" : ""}`}
                        </span>
                      </button>
                      {canEditMedicine && (
                        <button
                          type="button"
                          className="wis-catalog__edit"
                          title="Edit medicine"
                          onClick={() => setEditing(medicine)}
                        >
                          <i className="bi bi-pencil"></i>
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right Column - 4 columns: Cart + Order Summary */}
        <div className="grid-4-8__sidebar">
          {/* Cart Section */}
          <div className="card" style={{ marginBottom: "var(--space-4)" }}>
            <div className="card-header">
              <h2 className="card-title">Cart</h2>
              <span className="text-xs text-faint">
                {cart.length} item{cart.length !== 1 ? "s" : ""}
              </span>
            </div>
            <div className="card-body p-0">
              {cart.length === 0 ? (
                <div className="empty-state" style={{ padding: "var(--space-4)" }}>
                  <div className="empty-state__icon">
                    <i className="bi bi-cart" style={{ fontSize: "1.25rem" }}></i>
                  </div>
                  <div className="empty-state__title" style={{ fontSize: "14px" }}>Cart is empty</div>
                  <div className="empty-state__desc" style={{ fontSize: "12px" }}>Tap a medicine to add it.</div>
                </div>
              ) : (
                <div style={{ maxHeight: "300px", overflowY: "auto" }}>
                  {cart.map((item) => (
                    <div
                      key={item.medicine.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        padding: "var(--space-2) var(--space-3)",
                        borderBottom: "1px solid var(--border-subtle)"
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: "13px", fontWeight: 500, truncate: true }}>
                          {item.medicine.name}
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
                          <div className="wis-stepper" style={{ height: "28px" }}>
                            <button
                              type="button"
                              onClick={() => updateQuantity(item.medicine.id, item.quantity - 1)}
                              style={{ width: "24px", height: "24px" }}
                            >
                              <i className="bi bi-dash" style={{ fontSize: "12px" }}></i>
                            </button>
                            <span style={{ width: "24px", fontSize: "12px" }}>{item.quantity}</span>
                            <button
                              type="button"
                              onClick={() => updateQuantity(item.medicine.id, item.quantity + 1)}
                              style={{ width: "24px", height: "24px" }}
                            >
                              <i className="bi bi-plus" style={{ fontSize: "12px" }}></i>
                            </button>
                          </div>
                          <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                            KES {(Number(item.medicine.unit_price) * item.quantity).toLocaleString()}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        style={{
                          background: "none",
                          border: "none",
                          color: "var(--danger-strong)",
                          cursor: "pointer",
                          padding: "4px"
                        }}
                        onClick={() => removeFromCart(item.medicine.id)}
                      >
                        <i className="bi bi-x-lg" style={{ fontSize: "12px" }}></i>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Order Summary Section */}
          <form className="card" onSubmit={handleCompleteSale}>
            <div className="card-header">
              <h2 className="card-title">Order Summary</h2>
            </div>
            <div className="card-body">
              <div className="field">
                <label className="field-label">Customer name (optional)</label>
                <input
                  className="input"
                  placeholder="Walk-in customer"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                />
              </div>

              <div className="field">
                <label className="field-label">Customer phone (optional)</label>
                <input className="input" value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} />
              </div>

              <div className="wis-summary-line">
                <span className="text-muted">Subtotal</span>
                <span className="font-mono">KES {subtotal.toLocaleString()}</span>
              </div>

              <div className="field">
                <label className="field-label">Discount (KES)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  className="input"
                  value={discount}
                  onChange={(e) => setDiscount(e.target.value)}
                />
              </div>

              <div className="wis-summary-line wis-summary-line--total">
                <span>Total</span>
                <span className="font-mono">KES {total.toLocaleString()}</span>
              </div>

              <div className="field">
                <label className="field-label">Payment method</label>
                <select className="select" value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
                  {PAYMENT_METHODS.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>

              {paymentMethod !== "CASH" && (
                <div className="field">
                  <label className="field-label">
                    {paymentMethod === "MPESA" ? "M-Pesa code" : "Card auth reference"}
                  </label>
                  <input className="input" value={referenceNumber} onChange={(e) => setReferenceNumber(e.target.value)} />
                </div>
              )}

              <div className="field" style={{ marginBottom: 0 }}>
                <label className="field-label">Amount paid (KES)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  className="input"
                  placeholder={total.toFixed(2)}
                  value={amountPaid}
                  onChange={(e) => setAmountPaid(e.target.value)}
                />
              </div>
            </div>
            <div className="card-footer" style={{ display: "block" }}>
              <button type="submit" className="btn btn-primary btn-block" disabled={submitting || cart.length === 0}>
                {submitting ? "Processing..." : `Complete Sale — KES ${total.toLocaleString()}`}
              </button>
            </div>
          </form>
        </div>
      </div>

      {editing && (
        <MedicineEditModal
          medicine={editing}
          onClose={() => setEditing(null)}
          onSaved={handleMedicineSaved}
        />
      )}

      {adding && (
        <MedicineAddModal
          initialName=""
          onClose={() => setAdding(false)}
          onCreated={handleMedicineCreated}
        />
      )}

      {receipt && (
        <div className="modal-overlay">
          <div className="modal modal-sm">
            <div className="modal-header">
              <div>
                <h3 className="modal-title">Sale Complete</h3>
                <p className="modal-desc">{receipt.sale_number}</p>
              </div>
              <button type="button" className="modal-close" onClick={() => setReceipt(null)}>
                <i className="bi bi-x-lg"></i>
              </button>
            </div>
            <div className="modal-body">
              <div className="receipt" style={{ width: "100%", padding: 0 }}>
                <div className="receipt__header">
                  <img
                    src={logoImage}
                    alt="Wellness Medical Clinic"
                    style={{ height: 40, width: "auto", objectFit: "contain", marginBottom: 6 }}
                  />
                  <div className="receipt__org">Wellness Medical Clinic</div>
                  <div className="receipt__meta">
                    {receipt.customer_name || "Walk-in Customer"} &middot; {formatDateTime(receipt.sold_at)}
                  </div>
                </div>

                <div className="receipt__divider" />

                {receipt.items.map((item) => (
                  <div className="receipt__row" key={item.id}>
                    <span className="label">
                      {item.medicine_name} &times; {item.quantity}
                    </span>
                    <span className="value">KES {Number(item.subtotal).toLocaleString()}</span>
                  </div>
                ))}

                <div className="receipt__total-row">
                  <span>Total Paid</span>
                  <span>KES {Number(receipt.total_amount).toLocaleString()}</span>
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn btn-outline" onClick={() => setReceipt(null)}>
                Close
              </button>
              <button type="button" className="btn btn-success" onClick={handleDownloadReceipt} disabled={downloading}>
                <i className="bi bi-file-earmark-pdf" style={{ marginRight: "var(--space-2)" }}></i>
                {downloading ? "Preparing..." : "Download PDF"}
              </button>
              <button type="button" className="btn btn-primary" onClick={handlePrintReceipt} disabled={printing}>
                <i className="bi bi-printer" style={{ marginRight: "var(--space-2)" }}></i>
                {printing ? "Preparing..." : "Print Receipt"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}