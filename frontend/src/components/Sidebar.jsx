import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { useAuth, ROLES } from "../context/AuthContext";
import { useModules } from "../context/ModulesContext";
import medicoreLogo from "../assets/logo.png";

// Each link declares which roles can see it. Omit `roles` to show it to
// everyone (Super Admin always sees everything, per useAuth().hasRole).
// IMPORTANT: keep these in sync with the `allowedRoles` enforced on each
// route in App.jsx.
//
// Module on/off switching needs NO per-link changes here: links are hidden
// automatically when their path falls under a disabled module's prefix.
const NAV_GROUPS = [
  {
    label: "Overview",
    links: [{ to: "/dashboard", label: "Dashboard", icon: "bi-speedometer2" }],
  },
  {
    label: "Front Desk",
    roles: [ROLES.RECEPTIONIST, ROLES.DOCTOR],
    links: [
      { to: "/patients", label: "Patients", icon: "bi-people" },
      { to: "/patients/register", label: "Register Patient", icon: "bi-person-plus" },
      { to: "/visits/register", label: "Register Visit", icon: "bi-clipboard2-plus" },
      { to: "/visits", label: "Visit List", icon: "bi-list-ul", roles: [ROLES.RECEPTIONIST] },
    ],
  },
  {
    label: "Billing",
    roles: [ROLES.CASHIER, ROLES.PHARMACIST, ROLES.DOCTOR],
    links: [
      // Cashier, Pharmacist and Doctor can use every billing screen
      { to: "/billing/bulk-payment", label: "Bulk Payment", icon: "bi-stack", roles: [ROLES.CASHIER, ROLES.PHARMACIST, ROLES.DOCTOR] },
      { to: "/billing/bulk-payments", label: "Bulk Payments List", icon: "bi-list-ul", roles: [ROLES.CASHIER, ROLES.PHARMACIST, ROLES.DOCTOR] },
      { to: "/billing/walk-in-sale", label: "Walk-in Sale / POS", icon: "bi-bag-check", roles: [ROLES.CASHIER, ROLES.PHARMACIST, ROLES.DOCTOR] },
      { to: "/bill-adjustments", label: "Waive / Discount", icon: "bi-percent", roles: [ROLES.DOCTOR, ROLES.ACCOUNTANT, ROLES.SUPER_ADMIN, ROLES.GROUP_ADMIN] },
      // No `roles` -> inherits the group's, so doctors see it too
      { to: "/billing/payments", label: "Payments", icon: "bi-receipt" },
      { to: "/billing/till", label: "Cash Till", icon: "bi-safe", roles: [ROLES.CASHIER, ROLES.PHARMACIST, ROLES.DOCTOR] },
      { to: "/billing/request-refund", label: "Request Refund", icon: "bi-arrow-counterclockwise", roles: [ROLES.CASHIER, ROLES.DOCTOR] },
      { to: "/billing/qr-scanner", label: "QR Code Scanner", icon: "bi-qr-code-scan", roles: [ROLES.CASHIER, ROLES.PHARMACIST, ROLES.DOCTOR] },
    ],
  },
  {
    label: "Clinical",
    roles: [ROLES.NURSE, ROLES.DOCTOR],
    links: [
      { to: "/nurse", label: "Triage / Vitals", icon: "bi-heart-pulse", roles: [ ROLES.NURSE, ROLES.DOCTOR] },
      { to: "/doctor", label: "My Queue", icon: "bi-clipboard2-pulse", roles: [ROLES.DOCTOR] },
      { to: "/doctor/consultations", label: "Consultations", icon: "bi-journal-medical", roles: [ROLES.DOCTOR] },
      // Doctors use the ICD-10 code list for diagnosis coding
      { to: "/settings/icd10-codes", label: "ICD-10 Codes", icon: "bi-clipboard2-data", roles: [ROLES.DOCTOR] },
    ],
  },
  {
    label: "Queue",
    roles: [ROLES.RECEPTIONIST, ROLES.NURSE, ROLES.DOCTOR],
    links: [{ to: "/queue", label: "Queue Board", icon: "bi-hourglass-split" }],
  },
  {
    label: "Emergency",
    roles: [ROLES.RECEPTIONIST, ROLES.NURSE, ROLES.DOCTOR],
    links: [
      { to: "/emergency", label: "ED Board", icon: "bi-heart-pulse-fill" },
      { to: "/emergency/register", label: "Register Emergency", icon: "bi-plus-circle-fill" },
    ],
  },
  {
    label: "Inpatient",
    roles: [ROLES.RECEPTIONIST, ROLES.NURSE, ROLES.DOCTOR, ROLES.SUPER_ADMIN],
    links: [
      { to: "/inpatient", label: "Ward Board", icon: "bi-hospital" },
      { to: "/inpatient/admissions", label: "Admissions", icon: "bi-clipboard2-pulse", roles: [ROLES.NURSE, ROLES.DOCTOR] },
      { to: "/inpatient/admit", label: "Admit Patient", icon: "bi-person-plus-fill", roles: [ROLES.RECEPTIONIST, ROLES.NURSE, ROLES.DOCTOR] },
      { to: "/inpatient/beds", label: "Bed Management", icon: "bi-grid-3x3-gap", roles: [ROLES.SUPER_ADMIN, ROLES.IT_SUPPORT_OFFICER] },
    ],
  },
  {
    label: "Maternal & Child Health",
    roles: [ROLES.NURSE, ROLES.DOCTOR, ROLES.RECEPTIONIST],
    links: [
      { to: "/mch", label: "MCH Dashboard", icon: "bi-heart" },
      { to: "/mch/antenatal", label: "Antenatal Care", icon: "bi-clipboard2-pulse" },
      { to: "/mch/children", label: "Child Records", icon: "bi-emoji-smile" },
    ],
  },
  {
    label: "Diagnostics",
    roles: [ROLES.LAB_TECHNOLOGIST, ROLES.RADIOLOGIST],
    links: [
      { to: "/laboratory", label: "Laboratory", icon: "bi-droplet-half", roles: [ROLES.LAB_TECHNOLOGIST] },
      { to: "/radiology", label: "Radiology", icon: "bi-camera", roles: [ROLES.RADIOLOGIST] },
      { to: "/laboratory/reports", label: "My Reports", icon: "bi-graph-up", roles: [ROLES.LAB_TECHNOLOGIST] },
      { to: "/laboratory/catalog", label: "Test Catalog", icon: "bi-clipboard2-data", roles: [ROLES.LAB_TECHNOLOGIST] },
      { to: "/radiology/reports", label: "My Reports", icon: "bi-graph-up", roles: [ROLES.RADIOLOGIST] },
      { to: "/radiology/catalog", label: "Test Catalog", icon: "bi-clipboard2-data", roles: [ROLES.RADIOLOGIST] },
      { to: "/pacs", label: "PACS Worklist", icon: "bi-file-medical" },
    ],
  },
  {
    label: "Pharmacy",
    roles: [ROLES.PHARMACIST, ROLES.DOCTOR],
    links: [
      // No `roles` -> inherits the group's, so doctors see these three
      { to: "/pharmacy", label: "Pharmacy", icon: "bi-capsule" },
      { to: "/pharmacy/admission-orders", label: "Admission Medicine Orders", icon: "bi-hospital" },
      { to: "/pharmacy/emergency-orders", label: "Emergency Medicine Orders", icon: "bi-heart-pulse-fill" },
      // Pharmacist and Doctor (pharmacy inventory)
      { to: "/inventory", label: "Inventory", icon: "bi-box-seam", roles: [ROLES.PHARMACIST, ROLES.DOCTOR] },
      // Pharmacist / Procurement only
      { to: "/suppliers", label: "Suppliers", icon: "bi-truck", roles: [ROLES.PHARMACIST, ROLES.PROCUREMENT_OFFICER] },
      { to: "/pharmacy/reports", label: "My Reports", icon: "bi-graph-up", roles: [ROLES.PHARMACIST, ROLES.PROCUREMENT_OFFICER] },
      { to: "/pharmacy/alerts", label: "Expiry & Stock Alerts", icon: "bi-exclamation-triangle", roles: [ROLES.PHARMACIST, ROLES.PROCUREMENT_OFFICER] },
    ],
  },
  {
    label: "Stock Control",
    roles: [ROLES.PHARMACIST, ROLES.ACCOUNTANT],
    links: [
      { to: "/stockcontrol/locations", label: "Store Locations", icon: "bi-geo-alt", roles: [ROLES.PHARMACIST] },
      { to: "/stockcontrol/transfers", label: "Internal Transfers", icon: "bi-arrow-left-right", roles: [ROLES.PHARMACIST] },
      { to: "/stockcontrol/counts", label: "Stock Counts", icon: "bi-clipboard2-check" },
      { to: "/stockcontrol/discrepancies", label: "Discrepancy Report", icon: "bi-exclamation-triangle-fill" },
    ],
  },
  {
    label: "Insights",
    roles: [ROLES.ACCOUNTANT],
    links: [{ to: "/reports", label: "Reports", icon: "bi-bar-chart-line" }],
  },
  {
    label: "Revenue Leakage",
    roles: [ROLES.ACCOUNTANT],
    links: [
      { to: "/leakage", label: "Leakage Dashboard", icon: "bi-exclamation-diamond-fill" },
      { to: "/leakage/records", label: "All Leakage Records", icon: "bi-list-check" },
    ],
  },
  {
    // Accountants see every report; Doctors see the four major ones
    // (Daily OPD, Revenue, Drug Consumption, Disease Statistics).
    label: "Analytics Reports",
    roles: [ROLES.ACCOUNTANT, ROLES.DOCTOR],
    links: [
      { to: "/reports/opd-daily", label: "Daily OPD Report", icon: "bi-clipboard2-pulse" },
      { to: "/reports/ipd", label: "IPD Report", icon: "bi-hospital", roles: [ROLES.ACCOUNTANT] },
      { to: "/reports/mch", label: "MCH Report", icon: "bi-heart", roles: [ROLES.ACCOUNTANT] },
      { to: "/reports/revenue", label: "Revenue Report", icon: "bi-cash-coin" },
      { to: "/reports/drug-consumption", label: "Drug Consumption", icon: "bi-capsule" },
      { to: "/reports/disease-statistics", label: "Disease Statistics", icon: "bi-clipboard2-data" },
    ],
  },
  {
    label: "Insurance / SHA",
    roles: [ROLES.CASHIER],
    links: [
      { to: "/insurance/policies", label: "Patient Policies", icon: "bi-shield-check" },
      { to: "/insurance/claims", label: "Claims", icon: "bi-file-earmark-medical", roles: [ROLES.CASHIER] },
      { to: "/insurance/claims/new", label: "File Claim", icon: "bi-file-earmark-plus" },
    ],
  },
  {
    label: "eTIMS (KRA)",
    roles: [ROLES.ACCOUNTANT],
    links: [{ to: "/etims/receipts", label: "Fiscalized Receipts", icon: "bi-qr-code" }],
  },
  {
    label: "Executive Dashboard",
    roles: [ROLES.ACCOUNTANT],
    links: [
      { to: "/executive", label: "Executive Overview", icon: "bi-speedometer" },
      { to: "/executive/refunds", label: "Refunds", icon: "bi-arrow-counterclockwise" },
      { to: "/insights", label: "AI Business Insights", icon: "bi-lightbulb-fill" },
    ],
  },
  {
    label: "Asset Management",
    roles: [ROLES.SUPER_ADMIN],
    links: [
      { to: "/assets", label: "Asset Register", icon: "bi-box-seam-fill" },
      { to: "/assets/register", label: "Register Asset", icon: "bi-plus-square" },
      { to: "/assets/maintenance", label: "Maintenance", icon: "bi-tools" },
    ],
  },
  {
    label: "Procurement",
    roles: [ROLES.PROCUREMENT_OFFICER, ROLES.IT_SUPPORT_OFFICER, ROLES.ACCOUNTANT, ROLES.DOCTOR, ROLES.CASHIER, ROLES.PHARMACIST, ROLES.AMBULANCE_DISPATCHER, ROLES.MORTUARY_ATTENDANT, ROLES.NURSE, ROLES.HR_OFFICER, ROLES.RECEPTIONIST, ROLES.RADIOLOGIST, ROLES.LAB_TECHNOLOGIST, ROLES.SUPER_ADMIN],
    links: [
      { to: "/procurement/requisitions", label: "Requisitions", icon: "bi-clipboard2-check", roles: [ROLES.PROCUREMENT_OFFICER] },
      { to: "/procurement/orders", label: "Purchase Orders", icon: "bi-cart4", roles: [ROLES.PROCUREMENT_OFFICER] },
      { to: "/procurement/receipts", label: "Goods Receipts", icon: "bi-box-arrow-in-down", roles: [ROLES.PROCUREMENT_OFFICER] },
      { to: "/procurement/invoices", label: "Supplier Invoices", icon: "bi-receipt", roles: [ROLES.PROCUREMENT_OFFICER] },
      { to: "/requisitions/raise", label: "Raise Requisition", icon: "bi-clipboard2-plus" },
      { to: "/requisitions/approvals", label: "Approvals (HOD)", icon: "bi-check2-square" },
    ],
  },
  {
    label: "Human Resources",
    roles: [ROLES.HR_OFFICER],
    links: [
      { to: "/hr/employees", label: "Employees", icon: "bi-people-fill" },
      { to: "/hr/employees/register", label: "Register Employee", icon: "bi-person-plus-fill" },
      { to: "/hr/leave", label: "Leave Requests", icon: "bi-calendar2-week" },
      { to: "/hr/attendance", label: "Attendance", icon: "bi-clock-history" },
      { to: "/hr/payroll", label: "Payroll", icon: "bi-cash-coin" },
    ],
  },
  {
    label: "Doctor Management",
    roles: [ROLES.HR_OFFICER, ROLES.SUPER_ADMIN],
    links: [
      { to: "/doctors", label: "List of Doctors", icon: "bi-person-badge" },
      { to: "/doctors/create", label: "Add New", icon: "bi-person-plus" },
      { to: "/doctors/treatment-history", label: "Treatment History", icon: "bi-journal-medical" },
      { to: "/doctors/schedule", label: "Schedule", icon: "bi-calendar3" },
      { to: "/doctors/holidays", label: "Holidays", icon: "bi-calendar-x" },
      { to: "/doctors/commission", label: "Doctors Commission", icon: "bi-cash-coin" },
      { to: "/doctors/visits", label: "Doctor Visits", icon: "bi-clipboard2-pulse" },
    ],
  },
  {
    label: "Ambulance",
    roles: [ROLES.AMBULANCE_DISPATCHER, ROLES.RECEPTIONIST],
    links: [
      { to: "/ambulance", label: "Fleet & Dispatch Board", icon: "bi-truck-front-fill", roles: [ROLES.AMBULANCE_DISPATCHER] },
      { to: "/ambulance/request", label: "Request Dispatch", icon: "bi-telephone-plus-fill" },
      { to: "/ambulance/fleet", label: "Manage Fleet", icon: "bi-gear-wide-connected", roles: [ROLES.AMBULANCE_DISPATCHER] },
      { to: "/ambulance/reports", label: "My Reports", icon: "bi-graph-up", roles: [ROLES.AMBULANCE_DISPATCHER] },
      { to: "/ambulance/maintenance", label: "Maintenance History", icon: "bi-tools", roles: [ROLES.AMBULANCE_DISPATCHER] },
    ],
  },
  {
    label: "Care Coordination",
    roles: [ROLES.DOCTOR, ROLES.NURSE, ROLES.HEALTH_RECORDS_OFFICER, ROLES.MEDICAL_RECORDS_OFFICER],
    links: [
      { to: "/care-coordination", label: "Dashboard", icon: "bi-clipboard2-pulse" },
      { to: "/care-coordination/care-plans", label: "Care Plans", icon: "bi-heart-pulse" },
      { to: "/care-coordination/care-plans/new", label: "New Care Plan", icon: "bi-plus-circle" },
      { to: "/care-coordination/all-tasks", label: "All Follow-up Tasks", icon: "bi-list-task" },
    ],
  },
  {
    label: "Mortuary",
    roles: [ROLES.MORTUARY_ATTENDANT],
    links: [
      { to: "/mortuary", label: "Mortuary Register", icon: "bi-house-lock-fill", roles: [ROLES.MORTUARY_ATTENDANT] },
      { to: "/mortuary/admit", label: "Admit Deceased", icon: "bi-file-earmark-plus" },
      { to: "/mortuary/reports", label: "My Reports", icon: "bi-graph-up", roles: [ROLES.MORTUARY_ATTENDANT] },
      { to: "/mortuary/releases", label: "Release History", icon: "bi-box-arrow-right", roles: [ROLES.MORTUARY_ATTENDANT] },
    ],
  },
  {
    label: "Theatre",
    roles: [ROLES.DOCTOR, ROLES.NURSE],
    links: [
      { to: "/theatre", label: "Theatre Board", icon: "bi-hospital" },
      { to: "/theatre/book", label: "Book Surgery", icon: "bi-calendar2-plus" },
    ],
  },
  {
    label: "Finance & Accounting",
    roles: [ROLES.ACCOUNTANT],
    links: [
      { to: "/finance", label: "Financial Summary", icon: "bi-graph-up-arrow" },
      { to: "/finance/journal", label: "Journal Entries", icon: "bi-journal-text" },
      { to: "/finance/expenses", label: "Expenses", icon: "bi-receipt-cutoff" },
      { to: "/finance/budgets", label: "Budgets", icon: "bi-pie-chart" },
      { to: "/finance/variance-approvals", label: "Variance Approvals", icon: "bi-exclamation-octagon" },
    ],
  },
  {
    label: "Blood Bank",
    roles: [ROLES.NURSE, ROLES.DOCTOR],
    links: [
      { to: "/bloodbank", label: "Inventory", icon: "bi-droplet-half" },
      { to: "/bloodbank/donors", label: "Donors", icon: "bi-people-fill" },
      { to: "/bloodbank/requests", label: "Blood Requests", icon: "bi-clipboard2-pulse" },
    ],
  },
  {
    label: "Dental",
    roles: [ROLES.DOCTOR, ROLES.NURSE],
    links: [
      { to: "/dental", label: "Dental Visits", icon: "bi-heart-fill" },
      { to: "/dental/register", label: "Register Visit", icon: "bi-plus-circle" },
    ],
  },
  {
    label: "Eye Clinic",
    roles: [ROLES.DOCTOR, ROLES.NURSE],
    links: [
      { to: "/eyeclinic", label: "Eye Clinic Visits", icon: "bi-eye-fill" },
      { to: "/eyeclinic/register", label: "Register Visit", icon: "bi-plus-circle" },
    ],
  },
  {
    label: "Dialysis",
    roles: [ROLES.NURSE, ROLES.DOCTOR],
    links: [
      { to: "/dialysis", label: "Today's Sessions", icon: "bi-droplet-fill" },
      { to: "/dialysis/patients", label: "Dialysis Patients", icon: "bi-people-fill" },
      { to: "/dialysis/register", label: "Register Patient", icon: "bi-plus-circle" },
    ],
  },
  {
    label: "ICU / HDU",
    roles: [ROLES.NURSE, ROLES.DOCTOR, ROLES.RECEPTIONIST],
    links: [
      { to: "/icu", label: "ICU Board", icon: "bi-activity" },
      { to: "/icu/admit", label: "Admit to ICU", icon: "bi-plus-circle" },
    ],
  },
  {
    label: "Medical Records (HIM)",
    roles: [ROLES.HEALTH_RECORDS_OFFICER, ROLES.MEDICAL_RECORDS_OFFICER],
    links: [
      { to: "/medrecords", label: "HIM Dashboard", icon: "bi-folder2-open" },
      { to: "/medrecords/files", label: "File Tracking", icon: "bi-archive" },
      { to: "/medrecords/documents", label: "Document Upload", icon: "bi-file-earmark-arrow-up" },
      { to: "/medrecords/birth-register", label: "Birth Register", icon: "bi-file-earmark-person" },
      { to: "/medrecords/death-register", label: "Death Register", icon: "bi-file-earmark-x" },
      { to: "/medrecords/referrals", label: "Referrals", icon: "bi-arrow-left-right", roles: [ROLES.HEALTH_RECORDS_OFFICER, ROLES.MEDICAL_RECORDS_OFFICER, ROLES.DOCTOR] },
      { to: "/medrecords/discharge-summaries", label: "Discharge Summaries", icon: "bi-clipboard2-check", roles: [ROLES.HEALTH_RECORDS_OFFICER, ROLES.MEDICAL_RECORDS_OFFICER, ROLES.DOCTOR] },
      { to: "/medrecords/requests", label: "Record Requests", icon: "bi-envelope-paper" },
      { to: "/medrecords/audit-trail", label: "Audit Trail", icon: "bi-shield-lock" },
      { to: "/medrecords/coding-review", label: "ICD Coding Review", icon: "bi-clipboard2-data" },
    ],
  },
  {
    label: "Biomedical Engineering",
    roles: [ROLES.BIOMEDICAL_ENGINEER],
    links: [
      { to: "/biomed/equipment", label: "Equipment Register", icon: "bi-cpu" },
      { to: "/biomed/service-requests", label: "Service Requests", icon: "bi-tools" },
      { to: "/biomed/maintenance", label: "Maintenance", icon: "bi-wrench-adjustable" },
      { to: "/biomed/calibration", label: "Calibration Schedule", icon: "bi-speedometer2" },
      { to: "/biomed/spare-parts", label: "Spare Parts", icon: "bi-box-seam" },
      { to: "/biomed/contracts", label: "Service Contracts", icon: "bi-file-earmark-text" },
      { to: "/biomed/downtime-report", label: "Downtime Report", icon: "bi-bar-chart-line" },
    ],
  },
  {
    label: "MOH / KHIS Reports",
    roles: [ROLES.HEALTH_RECORDS_OFFICER, ROLES.MEDICAL_RECORDS_OFFICER],
    links: [
      { to: "/moh/opd", label: "OPD & Outpatient", icon: "bi-clipboard2-pulse" },
      { to: "/moh/inpatient", label: "Inpatient & Capacity", icon: "bi-hospital" },
      { to: "/moh/mch", label: "Maternal & Child Health", icon: "bi-heart" },
      { to: "/moh/mortality", label: "Mortality", icon: "bi-file-earmark-x" },
      { to: "/moh/disease-surveillance", label: "Disease Surveillance", icon: "bi-virus" },
      { to: "/moh/lab-radiology", label: "Lab & Radiology", icon: "bi-droplet-half" },
      { to: "/moh/pharmacy", label: "Pharmacy & Commodities", icon: "bi-capsule" },
      { to: "/moh/theatre-emergency", label: "Theatre, ED, Blood & Referrals", icon: "bi-activity" },
    ],
  },
  {
    label: "Administration",
    roles: [],
    links: [
      // No `roles` on this one -> inherits the group's [] -> Super Admin only.
      { to: "/settings/modules", label: "Modules (Customize HMIS)", icon: "bi-toggles" },
      { to: "/audit-logs", label: "Audit Log", icon: "bi-journal-text", roles: [ROLES.IT_SUPPORT_OFFICER] },
      { to: "/settings/sessions", label: "Device & Session Monitoring", icon: "bi-shield-lock", roles: [ROLES.IT_SUPPORT_OFFICER] },
      { to: "/settings/security-audit", label: "Security Audit Log", icon: "bi-clipboard2-pulse", roles: [ROLES.IT_SUPPORT_OFFICER] },
      { to: "/users", label: "Staff", icon: "bi-person-badge", roles: [ROLES.IT_SUPPORT_OFFICER] },
      { to: "/departments", label: "Departments", icon: "bi-building", roles: [ROLES.IT_SUPPORT_OFFICER] },
      { to: "/settings/test-catalog", label: "Test Catalog", icon: "bi-clipboard2-data", roles: [ROLES.IT_SUPPORT_OFFICER] },
      { to: "/settings/icd10-codes", label: "ICD-10 Codes", icon: "bi-clipboard2-data", roles: [ROLES.IT_SUPPORT_OFFICER] },
      { to: "/insurance/insurers", label: "Insurers", icon: "bi-shield-check" },
      { to: "/etims/config", label: "eTIMS Settings", icon: "bi-gear-fill" },
      { to: "/assets/categories", label: "Asset Categories", icon: "bi-tags" },
      { to: "/theatre/setup", label: "Theatres & Procedures", icon: "bi-gear-wide-connected" },
      { to: "/finance/accounts", label: "Chart of Accounts", icon: "bi-list-columns" },
      { to: "/settings/license", label: "License Status", icon: "bi-award" },
    ],
  },
  {
    label: "IT Support",
    links: [
      { to: "/tickets/raise", label: "Raise a Ticket", icon: "bi-headset" },
      { to: "/tickets/mine", label: "My Tickets", icon: "bi-list-task" },
      { to: "/tickets/queue", label: "Support Queue", icon: "bi-inbox-fill", roles: ["IT_SUPPORT_OFFICER"] },
    ],
  },
  {
    label: "Communication",
    roles: [ROLES.SUPER_ADMIN, ROLES.HR_OFFICER],
    links: [{ to: "/announcements/manage", label: "Send Announcement", icon: "bi-megaphone-fill" }],
  },
  {
    label: "Group Management",
    roles: [ROLES.GROUP_ADMIN],
    links: [
      { to: "/branches", label: "Branch Management", icon: "bi-diagram-3" },
      { to: "/settings/modules", label: "Modules (Customize HMIS)", icon: "bi-toggles" },
      { to: "/executive", label: "Group Executive Dashboard", icon: "bi-graph-up-arrow" },
    ],
  },
  {
    label: "Account",
    links: [
      { to: "/profile", label: "My Profile", icon: "bi-person-circle" },
      { to: "/messages", label: "Messages", icon: "bi bi-chat-left" },
      { to: "/my-leave", label: "My Leave Requests", icon: "bi-calendar2-week" },
      { to: "/announcements", label: "Announcements", icon: "bi-megaphone" },
      { to: "/biomed/service-requests", label: "Report Equipment Issue", icon: "bi-exclamation-triangle" },
      { to: "/settings", label: "Settings", icon: "bi-gear", roles: ["IT_SUPPORT_OFFICER"] },
      { to: "/tutorials", label: "Video Tutorials", icon: "bi-play-circle" },
      { to: "/help", label: "Help Center", icon: "bi-question-circle" },
      { to: "/contact-us", label: "Contact Us", icon: "bi-envelope" },
      { to: "/subscriptions", label: "Subscriptions", icon: "bi-award" },
    ],
  },
];

// Role-specific ordering of sidebar groups. Groups listed here appear first,
// in exactly this order; every other group keeps its original NAV_GROUPS
// order and follows after them. Roles not listed here use the default order.
const ROLE_GROUP_PRIORITY = {
  [ROLES.DOCTOR]: [
    "Overview",
    "Front Desk",
    "Clinical",
    "Pharmacy",
    "Analytics Reports",
    "Billing",
    "Emergency",
    "Inpatient",
  ],
};

// A group only becomes a collapsible dropdown once a given user can
// actually see more than this many links in it.
const COLLAPSE_THRESHOLD = 2;

// Swipe-to-close tuning (phone / tablet drawer)
const SWIPE_CLOSE_DISTANCE = 56;   // px dragged left before the drawer closes
const SWIPE_MAX_VERTICAL = 40;     // ignore mostly-vertical scrolling

const prefersReducedMotion = () =>
  typeof window !== "undefined" &&
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * Props
 *  - onNavigate: called when a nav link is tapped (existing behaviour)
 *  - onClose:    called by the X button, the outside-tap backdrop, a left
 *                swipe on the drawer and the Escape key. Falls back to
 *                onNavigate if not provided.
 *
 * The X button, backdrop and swipe only exist on phone/tablet (<= 960px);
 * they are hidden / inert on laptops and desktops.
 */
export default function Sidebar({ onNavigate, onClose }) {
  const { user, hasRole } = useAuth();
  const { isPathEnabled, disabledPaths } = useModules();
  const location = useLocation();
  const scrollRef = useRef(null);
  const asideRef = useRef(null);
  const touchStart = useRef(null);

  // Use onClose if the layout passes one, otherwise fall back to onNavigate
  const closeSidebar = onClose ?? onNavigate;

  const isDrawerOpen = () => !!document.querySelector(".app-shell.is-sidebar-open");

  // Escape key closes the drawer (only when it is actually open on phone/tablet)
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key !== "Escape") return;
      if (isDrawerOpen()) closeSidebar?.();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [closeSidebar]);

  // Swipe left on the drawer to close it. Listeners are passive so they never
  // block the sidebar's own vertical scrolling.
  useEffect(() => {
    const el = asideRef.current;
    if (!el) return undefined;

    const onTouchStart = (e) => {
      if (!isDrawerOpen() || e.touches.length !== 1) {
        touchStart.current = null;
        return;
      }
      const t = e.touches[0];
      touchStart.current = { x: t.clientX, y: t.clientY, done: false };
    };

    const onTouchMove = (e) => {
      const start = touchStart.current;
      if (!start || start.done) return;
      const t = e.touches[0];
      const dx = t.clientX - start.x;
      const dy = Math.abs(t.clientY - start.y);
      if (dx <= -SWIPE_CLOSE_DISTANCE && dy < SWIPE_MAX_VERTICAL) {
        start.done = true;
        closeSidebar?.();
      }
    };

    const reset = () => { touchStart.current = null; };

    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: true });
    el.addEventListener("touchend", reset, { passive: true });
    el.addEventListener("touchcancel", reset, { passive: true });
    return () => {
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", reset);
      el.removeEventListener("touchcancel", reset);
    };
  }, [closeSidebar]);

  const canSee = useCallback(
    (roles) => {
      if (roles === undefined) return true;
      if (roles.length === 0) return user?.role === ROLES.SUPER_ADMIN;
      return hasRole(...roles);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [user]
  );

  const visibleGroups = useMemo(() => {
    const groups = NAV_GROUPS.map((group) => {
      const visibleLinks = group.links.filter(
        (link) => canSee(link.roles ?? group.roles) && isPathEnabled(link.to)
      );
      return {
        label: group.label,
        visibleLinks,
        isCollapsible: visibleLinks.length > COLLAPSE_THRESHOLD,
      };
      // Groups left with zero links are dropped, so the whole section disappears.
    }).filter((group) => group.visibleLinks.length > 0);

    // Apply role-specific priority ordering (e.g. doctors). Listed groups
    // come first in the listed order; the rest keep their original order.
    const priority = ROLE_GROUP_PRIORITY[user?.role];
    if (!priority) return groups;

    const rank = (label) => {
      const i = priority.indexOf(label);
      return i === -1 ? priority.length : i;
    };
    return groups
      .map((group, originalIndex) => ({ group, originalIndex }))
      .sort((a, b) => rank(a.group.label) - rank(b.group.label) || a.originalIndex - b.originalIndex)
      .map(({ group }) => group);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, disabledPaths]);

  const activeGroupLabel = useMemo(() => {
    const isLinkActive = (to) =>
      location.pathname === to || location.pathname.startsWith(`${to}/`);
    const match = visibleGroups.find(
      (group) => group.isCollapsible && group.visibleLinks.some((link) => isLinkActive(link.to))
    );
    return match ? match.label : null;
  }, [location.pathname, visibleGroups]);

  // Every collapsible group is OPEN by default; we only track the ones
  // the user has explicitly closed.
  const [closedGroups, setClosedGroups] = useState(() => new Set());

  // Keep the group containing the current page open.
  useEffect(() => {
    if (!activeGroupLabel) return;
    setClosedGroups((prev) => {
      if (!prev.has(activeGroupLabel)) return prev;
      const next = new Set(prev);
      next.delete(activeGroupLabel);
      return next;
    });
  }, [activeGroupLabel]);

  const toggleGroup = useCallback((label) => {
    setClosedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(label)) {
        next.delete(label);
      } else {
        next.add(label);
      }
      return next;
    });
  }, []);

  // Bring the active link into view. Smooth when the user allows motion,
  // instant otherwise (also avoids janky scrolling on low-end phones).
  useEffect(() => {
    const activeLink = scrollRef.current?.querySelector(".sidebar__link.is-active");
    if (activeLink) {
      activeLink.scrollIntoView({
        block: "nearest",
        behavior: prefersReducedMotion() ? "auto" : "smooth",
      });
    }
  }, [location.pathname]);

  const renderLinks = (links) => (
    <nav className="sidebar__nav">
      {links.map((link) => (
        <NavLink
          key={link.to + link.label}
          to={link.to}
          end
          className={({ isActive }) => `sidebar__link${isActive ? " is-active" : ""}`}
          onClick={onNavigate}
        >
          <span className="sidebar__link-icon">
            <i className={`bi ${link.icon}`} aria-hidden="true" />
          </span>
          <span className="sidebar__link-text">{link.label}</span>
        </NavLink>
      ))}
    </nav>
  );

  return (
    <>
      {/* Tap anywhere outside the drawer to close it (phone/tablet only) */}
      <div className="sidebar-backdrop" onClick={closeSidebar} aria-hidden="true" />

      <aside className="sidebar" ref={asideRef} aria-label="Main navigation">
        <div className="sidebar__brand">
          <img
            src={medicoreLogo}
            alt="Medicore HMIS"
            width={34}
            height={34}
            decoding="async"
            style={{
              height: 34,
              width: "auto",
              borderRadius: "5px",
              flexShrink: 0,
            }}
          />
          <span className="sidebar__brand-text">Medicore HMIS</span>

          {/* Close (X) button — phone/tablet only */}
          <button
            type="button"
            className="sidebar__close"
            onClick={closeSidebar}
            aria-label="Close menu"
          >
            <i className="bi bi-x-lg" aria-hidden="true" />
          </button>
        </div>

        <div className="sidebar__scroll" ref={scrollRef}>
          {visibleGroups.map((group) => {
            if (!group.isCollapsible) {
              return (
                <div className="sidebar__group" key={group.label}>
                  <div className="sidebar__group-label">{group.label}</div>
                  {renderLinks(group.visibleLinks)}
                </div>
              );
            }

            const isOpen = !closedGroups.has(group.label);
            return (
              <div className="sidebar__group" key={group.label}>
                <button
                  type="button"
                  className={`sidebar__group-header${isOpen ? " is-open" : ""}`}
                  onClick={() => toggleGroup(group.label)}
                  aria-expanded={isOpen}
                >
                  <span>{group.label}</span>
                  <i className="bi bi-chevron-right sidebar__group-chevron" aria-hidden="true" />
                </button>
                <div className={`sidebar__group-collapse${isOpen ? " is-open" : ""}`}>
                  {renderLinks(group.visibleLinks)}
                </div>
              </div>
            );
          })}
        </div>

        <div className="sidebar__footer">HMIS v4.0 &middot; Wellness Medical</div>
      </aside>
    </>
  );
}