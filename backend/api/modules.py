def M(key, label, group, paths, api):
    return {"key": key, "label": label, "group": group, "paths": paths, "api": api}

MODULES = [
    M("mortuary", "Mortuary", "Specialty Services", ["/mortuary"],
      ["mortuary-units", "mortuary-service-catalog", "mortuary-admissions"]),
    M("ambulance", "Ambulance", "Specialty Services", ["/ambulance"],
      ["ambulances", "ambulance-crew", "ambulance-dispatches", "ambulance-maintenance"]),
    M("theatre", "Theatre / Surgery", "Specialty Services", ["/theatre"],
      ["operating-theatres", "surgical-procedure-catalog", "surgery-bookings", "surgeries"]),
    M("bloodbank", "Blood Bank", "Specialty Services", ["/bloodbank"],
      ["blood-donors", "blood-donations", "blood-units", "blood-requests"]),
    M("dental", "Dental", "Specialty Services", ["/dental"],
      ["dental-procedure-catalog", "dental-visits", "dental-treatment-plans"]),
    M("eyeclinic", "Eye Clinic", "Specialty Services", ["/eyeclinic"],
      ["eye-procedure-catalog", "eye-visits", "eye-treatment-plans"]),
    M("dialysis", "Dialysis", "Specialty Services", ["/dialysis"],
      ["dialysis-machines", "dialysis-patients", "dialysis-sessions"]),
    M("icu", "ICU / HDU", "Specialty Services", ["/icu"],
      ["icu-beds", "icu-procedure-catalog", "icu-admissions"]),
    M("pacs", "PACS Imaging", "Specialty Services", ["/pacs"], ["pacs-studies"]),

    M("inpatient", "Inpatient / Wards", "Clinical", ["/inpatient"],
      ["wards", "beds", "admissions", "bed-transfers", "ward-rounds", "nursing-notes",
       "inpatient-vitals", "medication-orders", "medication-administrations", "bed-charges",
       "procedure-catalog", "inpatient-procedures"]),
    M("emergency", "Emergency Dept", "Clinical", ["/emergency"],
      ["emergency-bays", "emergency-visits", "triage-vitals", "emergency-notes",
       "emergency-procedure-catalog", "emergency-procedures", "emergency-medication-orders",
       "emergency-medication-administrations", "emergency-lab-orders"]),
    M("mch", "Maternal & Child Health", "Clinical", ["/mch"],
      ["antenatal-profiles", "anc-visits", "delivery-records", "postnatal-visits", "children",
       "vaccine-catalog", "child-immunizations", "growth-monitoring"]),
    M("carecoord", "Care Coordination", "Clinical", ["/care-coordination"],
      ["care-plans", "follow-up-tasks"]),

    M("insurance", "Insurance / SHA", "Finance & Admin", ["/insurance"],
      ["insurers", "insurance-policies", "insurance-claims"]),
    M("etims", "eTIMS (KRA)", "Finance & Admin", ["/etims"],
      ["fiscalization-config", "fiscalized-receipts"]),
    M("finance", "Finance & Accounting", "Finance & Admin", ["/finance"],
      ["accounts", "fiscal-periods", "journal-entries", "expense-categories", "expenses", "finance"]),
    M("assets", "Asset Management", "Finance & Admin", ["/assets"],
      ["asset-categories", "assets", "asset-maintenance", "asset-transfers", "asset-disposals"]),
    M("procurement", "Procurement", "Finance & Admin", ["/procurement", "/requisitions"],
      ["purchase-requisitions", "purchase-orders", "goods-receipts", "supplier-invoices",
       "supplier-payments", "budgets"]),
    M("stockcontrol", "Stock Control", "Finance & Admin", ["/stockcontrol"],
      ["store-locations", "stock-transfers", "stock-counts"]),
    M("leakage", "Revenue Leakage", "Finance & Admin", ["/leakage"], ["revenue-leakage"]),
    M("executive", "Executive & Insights", "Finance & Admin", ["/executive", "/insights"],
      ["executive", "business-insights"]),

    M("hr", "Human Resources", "Support Services", ["/hr", "/my-leave", "/doctors"],
      ["employees", "leave-types", "leave-requests", "attendance", "payroll-runs", "payslips",
       "performance-reviews", "disciplinary-records", "doctor-profiles", "doctor-schedules",
       "doctor-holidays", "doctor-commissions"]),
    M("biomed", "Biomedical Engineering", "Support Services", ["/biomed"],
      ["equipment", "service-requests", "maintenance-records", "calibrations", "spare-parts",
       "service-contracts"]),
    M("medrecords", "Medical Records (HIM)", "Support Services", ["/medrecords"],
      ["patient-files", "document-attachments", "birth-register", "death-register", "referrals",
       "discharge-summaries", "record-requests", "record-audit-trail", "medrecords",
       "icd-coding-review"]),
    M("moh", "MOH Reports", "Support Services", ["/moh"], ["moh"]),
]

MODULE_KEYS = {m["key"] for m in MODULES}
MODULE_BY_KEY = {m["key"]: m for m in MODULES}

# first URL segment after /api/  ->  module key
API_PREFIX_TO_MODULE = {p: m["key"] for m in MODULES for p in m["api"]}


def resolve_module_state(branch):
    """Return {module_key: bool}. Group default first, branch override on top.
    No row for a module means it is enabled."""
    from api.models import ModuleSetting  # lazy: avoids import-time cycles

    state = {m["key"]: True for m in MODULES}

    for r in ModuleSetting.objects.filter(branch__isnull=True):
        if r.module_key in state:
            state[r.module_key] = r.is_enabled

    if branch:
        for r in ModuleSetting.objects.filter(branch=branch):
            if r.module_key in state:
                state[r.module_key] = r.is_enabled

    return state