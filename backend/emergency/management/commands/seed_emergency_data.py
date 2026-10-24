"""
Seeds initial Emergency Department data: bays and the procedure catalog.

Safe to re-run: records are matched on their unique key (bay_number for bays,
code for procedures). Existing records are left untouched, so any prices or
rates you have already changed in the system are NOT overwritten. Use
--update to deliberately overwrite zone/rate/name/price on existing records.

Place this file at:
    emergency/management/commands/seed_emergency_data.py
(make sure emergency/management/__init__.py and
 emergency/management/commands/__init__.py exist)

Usage:
    python manage.py seed_emergency_data
    python manage.py seed_emergency_data --dry-run
    python manage.py seed_emergency_data --update
    python manage.py seed_emergency_data --only bays
    python manage.py seed_emergency_data --only procedures

NOTE: all prices/rates below are KES placeholders - adjust to your hospital's
tariff before going live (or edit them in the admin afterwards).
"""
from django.core.management.base import BaseCommand
from django.db import transaction

from emergency.models import BayZone, EmergencyBay, EmergencyProcedureCatalog

# (bay_number, zone, hourly_rate)
BAYS = [
    # Triage
    ("TR-01", BayZone.TRIAGE, 0),
    ("TR-02", BayZone.TRIAGE, 0),
    # Resuscitation
    ("RS-01", BayZone.RESUSCITATION, 5000),
    ("RS-02", BayZone.RESUSCITATION, 5000),
    ("RS-03", BayZone.RESUSCITATION, 5000),
    # General ED
    ("GN-01", BayZone.GENERAL, 1500),
    ("GN-02", BayZone.GENERAL, 1500),
    ("GN-03", BayZone.GENERAL, 1500),
    ("GN-04", BayZone.GENERAL, 1500),
    ("GN-05", BayZone.GENERAL, 1500),
    ("GN-06", BayZone.GENERAL, 1500),
    ("GN-07", BayZone.GENERAL, 1500),
    ("GN-08", BayZone.GENERAL, 1500),
    # Observation
    ("OB-01", BayZone.OBSERVATION, 1000),
    ("OB-02", BayZone.OBSERVATION, 1000),
    ("OB-03", BayZone.OBSERVATION, 1000),
    ("OB-04", BayZone.OBSERVATION, 1000),
]

# (code, name, price)
PROCEDURES = [
    # Resuscitation & airway
    ("ED-001", "Cardiopulmonary Resuscitation (CPR)", 5000),
    ("ED-002", "Endotracheal Intubation", 6000),
    ("ED-003", "Bag-Valve-Mask Ventilation", 1500),
    ("ED-004", "Defibrillation / Cardioversion", 5000),
    ("ED-005", "Oxygen Therapy (per session)", 1000),
    ("ED-006", "Nebulization", 800),
    ("ED-007", "Chest Tube Insertion", 8000),
    ("ED-008", "Pleural Aspiration (Thoracentesis)", 3500),
    # Access, fluids, monitoring
    ("ED-009", "IV Cannulation", 500),
    ("ED-010", "IV Fluid Administration", 600),
    ("ED-011", "Blood Transfusion Set-up & Monitoring", 2500),
    ("ED-012", "ECG (12-lead)", 1000),
    ("ED-013", "Continuous Cardiac Monitoring (per session)", 1500),
    ("ED-014", "Random Blood Sugar (Point-of-Care)", 300),
    # Wounds & burns
    ("ED-015", "Wound Dressing", 800),
    ("ED-016", "Wound Suturing - Simple", 1500),
    ("ED-017", "Wound Suturing - Complex", 3500),
    ("ED-018", "Wound Cleaning / Debridement", 2000),
    ("ED-019", "Burn Dressing", 2000),
    ("ED-020", "Incision & Drainage of Abscess", 2500),
    ("ED-021", "Foreign Body Removal (Skin / Soft Tissue)", 2000),
    # Orthopaedic
    ("ED-022", "Splinting / Back Slab", 2500),
    ("ED-023", "Plaster of Paris Cast Application", 3000),
    ("ED-024", "Fracture Reduction", 5000),
    ("ED-025", "Joint Dislocation Reduction", 4500),
    ("ED-026", "Cervical Collar Application", 1500),
    # ENT / Eye
    ("ED-027", "Foreign Body Removal - Ear / Nose", 2000),
    ("ED-028", "Epistaxis Management (Nasal Packing)", 2000),
    ("ED-029", "Eye Irrigation", 1000),
    # GI / GU
    ("ED-030", "Nasogastric Tube Insertion", 1500),
    ("ED-031", "Gastric Lavage", 2500),
    ("ED-032", "Urinary Catheterization", 1500),
    ("ED-033", "Ascitic Tap (Paracentesis)", 3500),
    # Neuro
    ("ED-034", "Lumbar Puncture", 4000),
    # Obstetric / other
    ("ED-035", "Emergency Delivery (Normal)", 8000),
    ("ED-036", "Snake Bite / Envenomation Management", 3000),
    ("ED-037", "Tetanus Prophylaxis Administration", 500),
    ("ED-038", "Intramuscular / Subcutaneous Injection", 300),
]


class Command(BaseCommand):
    help = "Seed Emergency Department bays and procedure catalog (idempotent)."

    def add_arguments(self, parser):
        parser.add_argument("--dry-run", action="store_true",
                            help="Show what would be created/updated without writing.")
        parser.add_argument("--update", action="store_true",
                            help="Overwrite zone/rate/name/price of records that already exist.")
        parser.add_argument("--only", choices=["bays", "procedures"], default=None,
                            help="Seed only bays or only the procedure catalog.")

    def handle(self, *args, **options):
        dry_run = options["dry_run"]
        update = options["update"]
        only = options["only"]

        with transaction.atomic():
            if only in (None, "bays"):
                self._seed_bays(dry_run, update)
            if only in (None, "procedures"):
                self._seed_procedures(dry_run, update)
            if dry_run:
                transaction.set_rollback(True)

        if dry_run:
            self.stdout.write(self.style.WARNING("Dry run - no changes written."))
        else:
            self.stdout.write(self.style.SUCCESS("Emergency seed data complete."))

    def _seed_bays(self, dry_run, update):
        created = updated = skipped = 0
        for bay_number, zone, rate in BAYS:
            obj = EmergencyBay.objects.filter(bay_number=bay_number).first()
            if obj is None:
                EmergencyBay.objects.create(bay_number=bay_number, zone=zone, hourly_rate=rate)
                created += 1
            elif update:
                obj.zone, obj.hourly_rate = zone, rate
                obj.save(update_fields=["zone", "hourly_rate"])
                updated += 1
            else:
                skipped += 1
        self.stdout.write(f"Bays: {created} created, {updated} updated, {skipped} already existed")

    def _seed_procedures(self, dry_run, update):
        created = updated = skipped = 0
        for code, name, price in PROCEDURES:
            obj = EmergencyProcedureCatalog.objects.filter(code=code).first()
            if obj is None:
                EmergencyProcedureCatalog.objects.create(code=code, name=name, price=price)
                created += 1
            elif update:
                obj.name, obj.price = name, price
                obj.save(update_fields=["name", "price"])
                updated += 1
            else:
                skipped += 1
        self.stdout.write(f"Procedures: {created} created, {updated} updated, {skipped} already existed")