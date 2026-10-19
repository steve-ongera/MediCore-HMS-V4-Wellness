"""
Seed initial setup data for a Kenyan Level 4 hospital.

SAFE BY DESIGN
--------------
* No new models. Uses existing api models (Department, LabTestCatalog,
  RadiologyTestCatalog) and the inpatient app's Ward, Bed, ProcedureCatalog.
* Never deletes, updates or overwrites existing rows. Anything that already
  exists (matched by its natural key, including soft-deleted rows) is skipped.
* Does NOT seed medicines or ICD-10 codes.

Usage
-----
    python manage.py seed_level4                 # every existing branch
    python manage.py seed_level4 --branch 3      # one branch (id or name)
    python manage.py seed_level4 --dry-run       # report only, write nothing
    python manage.py seed_level4 --skip-beds     # wards only, no bed rows

Edit the prices below to match your hospital's tariff before running.
"""
from decimal import Decimal

from django.apps import apps
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from api.models import Department, LabTestCatalog, RadiologyTestCatalog


def _inpatient_model(name):
    """Find a model by name in whichever non-'api' app defines it (the inpatient app)."""
    for m in apps.get_models():
        if m.__name__ == name and m._meta.app_label != "api":
            return m
    raise CommandError(f"Could not find inpatient model '{name}'. Is the inpatient app installed?")


# (name, consultation_fee, description)
DEPARTMENTS = [
    ("Outpatient (OPD) / General Medicine", 500, "General outpatient consultations"),
    ("Casualty / Emergency", 1000, "Accident and emergency"),
    ("Paediatrics", 700, "Children's clinic"),
    ("Maternity / MCH", 500, "Antenatal, delivery, postnatal, family planning, immunisation"),
    ("Gynaecology / Obstetrics", 1000, "Obstetrics and gynaecology clinic"),
    ("Surgery", 1000, "General surgery clinic"),
    ("Orthopaedics", 1000, "Orthopaedic and trauma clinic"),
    ("Internal Medicine", 800, "Specialist medical clinic"),
    ("Dental", 700, "Dental clinic"),
    ("Eye (Ophthalmology)", 700, "Eye clinic"),
    ("ENT", 700, "Ear, nose and throat clinic"),
    ("Psychiatry / Mental Health", 700, "Mental health clinic"),
    ("Physiotherapy", 600, "Physiotherapy and rehabilitation"),
    ("Nutrition", 300, "Nutrition and dietetics"),
    ("Comprehensive Care Clinic (CCC)", 0, "HIV care and treatment"),
    ("TB & Leprosy Clinic", 0, "TB and leprosy care"),
    ("Theatre", 0, "Operating theatre"),
    ("ICU / HDU", 0, "Intensive and high dependency care"),
    ("Laboratory", 0, "Laboratory services"),
    ("Radiology", 0, "Imaging services"),
    ("Pharmacy", 0, "Pharmacy services"),
    ("Mortuary", 0, "Mortuary services"),
]

# (name, ward_type, gender_restriction, floor, beds, default_daily_rate, bed prefix)
# ward_type: GENERAL, MATERNITY, PEDIATRIC, ICU, HDU, SURGICAL, ISOLATION, PRIVATE
WARDS = [
    ("Male Medical Ward", "GENERAL", "MALE", "Ground", 20, 1500, "MM"),
    ("Female Medical Ward", "GENERAL", "FEMALE", "Ground", 20, 1500, "FM"),
    ("Male Surgical Ward", "SURGICAL", "MALE", "First", 15, 2000, "MS"),
    ("Female Surgical Ward", "SURGICAL", "FEMALE", "First", 15, 2000, "FS"),
    ("Paediatric Ward", "PEDIATRIC", "MIXED", "Ground", 20, 1500, "PD"),
    ("Newborn Unit (NBU)", "PEDIATRIC", "MIXED", "Ground", 10, 2500, "NB"),
    ("Labour Ward", "MATERNITY", "FEMALE", "Ground", 8, 2000, "LW"),
    ("Postnatal Ward", "MATERNITY", "FEMALE", "Ground", 20, 1500, "PN"),
    ("ICU", "ICU", "MIXED", "First", 4, 8000, "ICU"),
    ("HDU", "HDU", "MIXED", "First", 6, 5000, "HDU"),
    ("Isolation Ward", "ISOLATION", "MIXED", "Ground", 4, 2500, "ISO"),
    ("Casualty Observation", "GENERAL", "MIXED", "Ground", 6, 1000, "CO"),
    ("Private Wing", "PRIVATE", "MIXED", "First", 8, 5000, "PW"),
]

# (code, name, price)
LAB_TESTS = [
    ("CBC", "Full Blood Count (CBC)", 600),
    ("HB", "Haemoglobin", 250),
    ("ESR", "Erythrocyte Sedimentation Rate (ESR)", 300),
    ("BLDGRP", "Blood Group & Rhesus", 300),
    ("MPS", "Malaria Parasite Smear", 250),
    ("MRDT", "Malaria Rapid Test", 250),
    ("RBS", "Random Blood Sugar", 200),
    ("FBS", "Fasting Blood Sugar", 200),
    ("HBA1C", "HbA1c", 1200),
    ("UE", "Urea, Electrolytes & Creatinine (U/E/C)", 1500),
    ("LFT", "Liver Function Tests (LFT)", 1500),
    ("LIPID", "Lipid Profile", 1500),
    ("URIC", "Uric Acid", 500),
    ("UA", "Urinalysis", 250),
    ("UCS", "Urine Culture & Sensitivity", 1000),
    ("SA", "Stool Analysis / Ova & Cyst", 250),
    ("HPYL", "H. pylori Antigen/Antibody", 700),
    ("WIDAL", "Widal Test", 400),
    ("BRUC", "Brucella Test", 500),
    ("VDRL", "VDRL / Syphilis", 300),
    ("HIV", "HIV Rapid Test", 0),
    ("HBSAG", "Hepatitis B Surface Antigen", 500),
    ("HCV", "Hepatitis C Antibody", 600),
    ("PREG", "Pregnancy Test (Urine)", 200),
    ("TBGX", "TB GeneXpert", 0),
    ("AFB", "TB Sputum AFB Smear", 0),
    ("PSA", "PSA", 1500),
    ("TFT", "Thyroid Function Tests", 2500),
    ("CRP", "C-Reactive Protein", 800),
    ("BC", "Blood Culture & Sensitivity", 2000),
    ("CSF", "CSF Analysis", 1500),
    ("COAG", "PT / INR", 900),
    ("CD4", "CD4 Count", 800),
    ("SKINS", "Skin Scrapings / KOH", 300),
]

# (code, name, price)
RADIOLOGY_TESTS = [
    ("XR-CHEST", "X-Ray Chest", 1200),
    ("XR-ABD", "X-Ray Abdomen", 1500),
    ("XR-LIMB", "X-Ray Limb / Extremity", 1200),
    ("XR-SPINE", "X-Ray Spine", 1800),
    ("XR-SKULL", "X-Ray Skull", 1500),
    ("XR-PELV", "X-Ray Pelvis", 1500),
    ("US-ABD", "Ultrasound Abdomen", 2000),
    ("US-PELV", "Ultrasound Pelvis", 2000),
    ("US-OBS", "Obstetric Ultrasound", 1500),
    ("US-BRST", "Ultrasound Breast", 2500),
    ("US-THY", "Ultrasound Thyroid / Neck", 2500),
    ("ECG", "ECG", 1000),
    ("ECHO", "Echocardiogram", 5000),
]

# Inpatient / bedside procedures (code, name, price)
PROCEDURES = [
    ("DRESS-S", "Wound Dressing - Simple", 300),
    ("DRESS-L", "Wound Dressing - Large / Complex", 800),
    ("SUTURE", "Suturing (Minor Laceration)", 1500),
    ("CATH-U", "Urinary Catheterisation", 800),
    ("NGT", "Nasogastric Tube Insertion", 700),
    ("IVC", "IV Cannulation", 300),
    ("IVF", "IV Fluid Administration", 300),
    ("BT", "Blood Transfusion (per unit)", 3000),
    ("NEB", "Nebulisation", 400),
    ("OXY", "Oxygen Therapy (per day)", 1000),
    ("ECG-W", "Bedside ECG", 1000),
    ("I&D", "Incision & Drainage", 2500),
    ("CAST", "Plaster / POP Application", 2500),
    ("LP", "Lumbar Puncture", 3000),
    ("ASC", "Ascitic Tap", 2000),
    ("CHEST-D", "Chest Drain Insertion", 5000),
    ("ENEMA", "Enema", 500),
    ("PHOTO", "Phototherapy (per day)", 2000),
]


class Command(BaseCommand):
    help = "Seed Level 4 hospital setup data (departments, wards, beds, lab/radiology/procedure catalogues). Additive only."

    def add_arguments(self, parser):
        parser.add_argument("--branch", help="Branch id or name. Default: all existing branches.")
        parser.add_argument("--dry-run", action="store_true", help="Report what would be created; write nothing.")
        parser.add_argument("--skip-beds", action="store_true", help="Create wards but not individual bed rows.")

    def _branches(self, ident):
        Branch = apps.get_model("branches", "Branch")
        branches = list(Branch.objects.all())
        if ident:
            branches = [
                b for b in branches
                if str(b.pk) == str(ident) or str(getattr(b, "name", "")).lower() == ident.lower()
            ]
            if not branches:
                raise CommandError(f"No branch matches '{ident}'.")
        return branches or [None]  # no branches yet -> branch-less rows (branch is nullable)

    def handle(self, *args, **opts):
        Ward = _inpatient_model("Ward")
        Bed = _inpatient_model("Bed")
        ProcedureCatalog = _inpatient_model("ProcedureCatalog")

        dry = opts["dry_run"]
        created = {"departments": 0, "wards": 0, "beds": 0, "lab": 0, "radiology": 0, "procedures": 0}
        branches = self._branches(opts["branch"])
        multi = len(branches) > 1

        with transaction.atomic():
            for branch in branches:
                label = str(branch) if branch else "(no branch)"
                self.stdout.write(self.style.MIGRATE_HEADING(f"Branch: {label}"))

                # Departments
                for name, fee, desc in DEPARTMENTS:
                    if Department.all_objects.filter(name=name, branch=branch).exists():
                        continue
                    created["departments"] += 1
                    if not dry:
                        Department.objects.create(
                            name=name, branch=branch, consultation_fee=Decimal(fee), description=desc,
                        )

                # Wards + beds. Ward.name is globally unique in the inpatient app,
                # so with several branches the branch name is appended.
                for base, wtype, gender, floor, beds, rate, prefix in WARDS:
                    name = f"{base} - {getattr(branch, 'name', branch)}" if (multi and branch) else base
                    ward = Ward.all_objects.filter(name=name).first()
                    if ward is None:
                        created["wards"] += 1
                        if dry:
                            continue
                        ward = Ward.objects.create(
                            name=name, ward_type=wtype, gender_restriction=gender, floor=floor,
                            default_daily_rate=Decimal(rate), branch=branch,
                        )
                    if opts["skip_beds"] or dry:
                        continue
                    have = set(Bed.all_objects.filter(ward=ward).values_list("bed_number", flat=True))
                    for i in range(1, beds + 1):
                        num = f"{prefix}-{i:02d}"
                        if num not in have:
                            Bed.objects.create(ward=ward, bed_number=num)
                            created["beds"] += 1

            # Catalogues are global (unique code, no branch)
            for code, name, price in LAB_TESTS:
                if not LabTestCatalog.all_objects.filter(code=code).exists():
                    created["lab"] += 1
                    if not dry:
                        LabTestCatalog.objects.create(code=code, name=name, price=Decimal(price))
            for code, name, price in RADIOLOGY_TESTS:
                if not RadiologyTestCatalog.all_objects.filter(code=code).exists():
                    created["radiology"] += 1
                    if not dry:
                        RadiologyTestCatalog.objects.create(code=code, name=name, price=Decimal(price))
            for code, name, price in PROCEDURES:
                if not ProcedureCatalog.all_objects.filter(code=code).exists():
                    created["procedures"] += 1
                    if not dry:
                        ProcedureCatalog.objects.create(code=code, name=name, price=Decimal(price))

            if dry:
                transaction.set_rollback(True)

        verb = "Would create" if dry else "Created"
        extra = " (beds not counted in dry-run)" if dry else ""
        self.stdout.write(self.style.SUCCESS(
            f"{verb}: {created['departments']} departments, {created['wards']} wards, "
            f"{created['beds']} beds{extra}, {created['lab']} lab tests, "
            f"{created['radiology']} radiology tests, {created['procedures']} procedures. "
            f"Nothing existing was changed or deleted."
        ))