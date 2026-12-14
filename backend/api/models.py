# api/models.py
#
# Core data models for the hospital management system.
#
# Sections (in order):
#   1. Abstract base          - shared fields + soft delete
#   2. Accounts / RBAC        - Role, User, AuditLog
#   3. Hospital structure     - Department
#   4. Patients               - Patient, Allergy, MedicalHistoryNote
#   5. Visits                 - Visit, PreviousConsultationRecord
#   6. Billing                - Invoice, Payment
#   7. Queue management       - QueueEntry
#   8. Triage / vitals        - VitalSigns
#   9. ICD-10 + Consultation  - ICD10Code, Consultation, procedures, diagnoses
#  10. Prescriptions          - Prescription
#  11. Laboratory             - catalog, orders, results
#  12. Radiology              - catalog, orders, results
#  13. Pharmacy / inventory   - Medicine, batches, stock, dispensing
#  14. Walk-in / OTC sales    - OTCSale and related
#  15. Bulk payments          - BulkPayment, BulkPaymentLine
#  16. Settings / approvals   - ModuleSetting, BillAdjustmentApproval

import uuid

from django.contrib.auth.models import AbstractUser
from django.db import models
from django.core.validators import MinValueValidator

from api.managers import SoftDeleteManager, AllObjectsManager
from api.utils import (
    generate_hospital_number,
    generate_visit_number,
    generate_invoice_number,
    generate_receipt_number,
    generate_otc_sale_number,
    calculate_bmi,
)


# ---------------------------------------------------------------------------
# Abstract base
# ---------------------------------------------------------------------------
class BaseModel(models.Model):
    """
    Abstract parent for almost every model.
    Gives each row a UUID primary key, created/updated timestamps and
    soft-delete support (rows are flagged as deleted instead of removed).
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    is_deleted = models.BooleanField(default=False)
    deleted_at = models.DateTimeField(null=True, blank=True)

    # `objects` hides soft-deleted rows; `all_objects` returns everything.
    objects = SoftDeleteManager()
    all_objects = AllObjectsManager()

    class Meta:
        abstract = True
        ordering = ["-created_at"]

    def soft_delete(self):
        """Flag the row as deleted (and timestamp it) without removing it from the DB."""
        from django.utils import timezone

        self.is_deleted = True
        self.deleted_at = timezone.now()
        self.save(update_fields=["is_deleted", "deleted_at"])


# ---------------------------------------------------------------------------
# Accounts / RBAC
# ---------------------------------------------------------------------------
class Role(models.TextChoices):
    """Staff roles used for role-based access control (RBAC)."""

    GROUP_ADMIN = "GROUP_ADMIN", "Group Admin / Owner"  # NEW — the only cross-branch role
    SUPER_ADMIN = "SUPER_ADMIN", "Super Admin"           # unchanged, but now branch-scoped
    RECEPTIONIST = "RECEPTIONIST", "Receptionist"
    CASHIER = "CASHIER", "Cashier"
    NURSE = "NURSE", "Nurse"
    DOCTOR = "DOCTOR", "Doctor"
    LAB_TECHNOLOGIST = "LAB_TECHNOLOGIST", "Laboratory Technologist"
    RADIOLOGIST = "RADIOLOGIST", "Radiologist"
    PHARMACIST = "PHARMACIST", "Pharmacist"
    ACCOUNTANT = "ACCOUNTANT", "Accountant"
    MORTUARY_ATTENDANT = "MORTUARY_ATTENDANT", "Mortuary Attendant"
    HR_OFFICER = "HR_OFFICER", "HR Officer"
    PROCUREMENT_OFFICER = "PROCUREMENT_OFFICER", "Procurement Officer"
    AMBULANCE_DISPATCHER = "AMBULANCE_DISPATCHER", "Ambulance Dispatcher"
    HEALTH_RECORDS_OFFICER = "HEALTH_RECORDS_OFFICER", "Health Records Officer"
    MEDICAL_RECORDS_OFFICER = "MEDICAL_RECORDS_OFFICER", "Medical Records Officer"
    BIOMEDICAL_ENGINEER = "BIOMEDICAL_ENGINEER", "Biomedical Engineer"
    IT_SUPPORT_OFFICER = "IT_SUPPORT_OFFICER", "IT Support Officer"


class User(AbstractUser):
    """Staff account. Extends Django's user with a role, department and home branch."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    role = models.CharField(max_length=30, choices=Role.choices)
    phone = models.CharField(max_length=20, blank=True)
    department = models.ForeignKey(
        "Department", null=True, blank=True, on_delete=models.SET_NULL, related_name="staff"
    )
    profile_photo = models.ImageField(upload_to="staff_photos/", null=True, blank=True)
    is_active_staff = models.BooleanField(default=True)
    branch = models.ForeignKey(
        "branches.Branch", null=True, blank=True, on_delete=models.SET_NULL, related_name="staff",
        help_text="This user's primary/home branch. GROUP_ADMIN users may leave this null since they operate across all branches.",
    )
    password_changed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "users"

    def __str__(self):
        return f"{self.get_full_name() or self.username} ({self.role})"


class AuditLog(models.Model):
    """Immutable trail of who changed what, when."""

    ACTION_CHOICES = [("CREATE", "Create"), ("UPDATE", "Update"), ("DELETE", "Delete")]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(User, null=True, on_delete=models.SET_NULL, related_name="audit_logs")
    action = models.CharField(max_length=10, choices=ACTION_CHOICES)
    model_name = models.CharField(max_length=100)
    object_id = models.CharField(max_length=64)
    changes = models.JSONField(default=dict, blank=True)  # field-level before/after data
    ip_address = models.GenericIPAddressField(null=True, blank=True)
    timestamp = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "audit_logs"
        ordering = ["-timestamp"]

    def __str__(self):
        return f"{self.action} {self.model_name}#{self.object_id} by {self.user}"


# ---------------------------------------------------------------------------
# Hospital structure
# ---------------------------------------------------------------------------
class Department(BaseModel):
    """A hospital department (e.g. Outpatient, ICU). Holds the default consultation fee."""

    name = models.CharField(max_length=120)
    branch = models.ForeignKey(
        "branches.Branch", null=True, blank=True, on_delete=models.PROTECT, related_name="departments",
        help_text="Which branch this department belongs to. A department name can repeat across branches (e.g. 'ICU / HDU' exists separately at each hospital) but must be unique within one branch.",
    )
    consultation_fee = models.DecimalField(max_digits=10, decimal_places=2, validators=[MinValueValidator(0)])
    description = models.TextField(blank=True)
    is_active = models.BooleanField(default=True)
    head_of_department = models.ForeignKey(
        User, null=True, blank=True, on_delete=models.SET_NULL, related_name="departments_headed"
    )

    class Meta:
        db_table = "departments"
        unique_together = ("name", "branch")

    def __str__(self):
        return self.name


# ---------------------------------------------------------------------------
# Patients
# ---------------------------------------------------------------------------
class Gender(models.TextChoices):
    MALE = "MALE", "Male"
    FEMALE = "FEMALE", "Female"
    OTHER = "OTHER", "Other"


class Patient(BaseModel):
    """
    A registered patient. The record is group-wide: it can be searched and
    opened at any branch (see `home_branch`, which is informational only).
    """

    hospital_number = models.CharField(max_length=20, unique=True, editable=False)  # auto-generated in save()
    full_name = models.CharField(max_length=150)
    gender = models.CharField(max_length=10, choices=Gender.choices)
    dob = models.DateField(null=True, blank=True)
    phone = models.CharField(max_length=20, blank=True, db_index=True)
    address = models.CharField(max_length=255, blank=True)
    national_id = models.CharField(max_length=30, unique=True, null=True, blank=True)

    # Guardian details (for minors)
    guardian_name = models.CharField(max_length=150, blank=True)
    guardian_phone = models.CharField(max_length=20, blank=True)
    guardian_relationship = models.CharField(max_length=50, blank=True)

    # Next of kin
    next_of_kin_name = models.CharField(max_length=150, blank=True)
    next_of_kin_phone = models.CharField(max_length=20, blank=True)
    next_of_kin_relationship = models.CharField(max_length=50, blank=True)

    home_branch = models.ForeignKey(
        "branches.Branch", null=True, blank=True, on_delete=models.SET_NULL, related_name="patients_registered",
        help_text="Where this patient was first registered. The patient RECORD is group-wide and visible/searchable at any branch — this field is informational only, not an access restriction."
    )

    created_by = models.ForeignKey(User, null=True, on_delete=models.SET_NULL, related_name="patients_registered")

    class Meta:
        db_table = "patients"
        indexes = [
            models.Index(fields=["phone"]),
            models.Index(fields=["national_id"]),
            models.Index(fields=["hospital_number"]),
        ]

    def save(self, *args, **kwargs):
        """Auto-generate the hospital number on first save."""
        if not self.hospital_number:
            self.hospital_number = generate_hospital_number()
        super().save(*args, **kwargs)

    @property
    def age(self):
        """Patient's current age, calculated from date of birth."""
        from api.utils import calculate_age

        return calculate_age(self.dob)

    def __str__(self):
        return f"{self.full_name} ({self.hospital_number})"


class Allergy(BaseModel):
    """A known allergy recorded against a patient."""

    patient = models.ForeignKey(Patient, on_delete=models.CASCADE, related_name="allergies")
    substance = models.CharField(max_length=150)
    reaction = models.CharField(max_length=255, blank=True)
    severity = models.CharField(
        max_length=20,
        choices=[("MILD", "Mild"), ("MODERATE", "Moderate"), ("SEVERE", "Severe")],
        default="MILD",
    )

    class Meta:
        db_table = "allergies"


class MedicalHistoryNote(BaseModel):
    """A past condition / history entry for a patient."""

    patient = models.ForeignKey(Patient, on_delete=models.CASCADE, related_name="medical_history")
    condition = models.CharField(max_length=255)
    notes = models.TextField(blank=True)
    diagnosed_date = models.DateField(null=True, blank=True)

    class Meta:
        db_table = "medical_history_notes"


# ---------------------------------------------------------------------------
# Visits
# ---------------------------------------------------------------------------
class ConsultationType(models.TextChoices):
    GENERAL = "GENERAL", "General Consultation"
    GYNECOLOGY = "GYNECOLOGY", "Gynecologist"
    DENTAL = "DENTAL", "Dentist"
    PEDIATRIC = "PEDIATRIC", "Pediatrician"
    OTHER = "OTHER", "Other Specialist"


class VisitStatus(models.TextChoices):
    """Lifecycle of a visit, from registration through to completion."""

    REGISTERED = "REGISTERED", "Registered"
    AWAITING_PAYMENT = "AWAITING_PAYMENT", "Awaiting Payment"
    IN_QUEUE = "IN_QUEUE", "In Queue"
    IN_CONSULTATION = "IN_CONSULTATION", "In Consultation"
    COMPLETED = "COMPLETED", "Completed"
    CANCELLED = "CANCELLED", "Cancelled"


class Visit(BaseModel):
    """
    One patient attendance at a branch. Almost everything clinical or financial
    (vitals, consultation, invoices, queue entries) hangs off a Visit.
    """

    visit_number = models.CharField(max_length=30, unique=True, editable=False)  # auto-generated in save()
    patient = models.ForeignKey(Patient, on_delete=models.CASCADE, related_name="visits")
    department = models.ForeignKey(Department, on_delete=models.PROTECT, related_name="visits")
    doctor = models.ForeignKey(
        User, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="assigned_visits", limit_choices_to={"role": Role.DOCTOR},
    )
    consultation_type = models.CharField(max_length=20, choices=ConsultationType.choices, default=ConsultationType.GENERAL)
    consultation_fee = models.DecimalField(max_digits=10, decimal_places=2)
    branch = models.ForeignKey("branches.Branch", null=True, on_delete=models.PROTECT, related_name="visits")
    status = models.CharField(max_length=20, choices=VisitStatus.choices, default=VisitStatus.REGISTERED)
    visit_date = models.DateTimeField(auto_now_add=True)
    registered_by = models.ForeignKey(User, null=True, on_delete=models.SET_NULL, related_name="visits_registered")

    # Follow-up handling
    is_follow_up = models.BooleanField(default=False)
    follow_up_of = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.SET_NULL, related_name="follow_up_visits",
        help_text="The original paid visit whose follow-up window made this visit free.",
    )

    # Carry-over from pre-go-live records
    is_carryover = models.BooleanField(
        default=False,
        help_text="Registered from a consultation billed in the previous (pre-go-live) records; no consultation fee charged.",
    )

    class Meta:
        db_table = "visits"

    def save(self, *args, **kwargs):
        """Auto-generate the visit number and default the fee to the department's fee."""
        if not self.visit_number:
            self.visit_number = generate_visit_number()
        if self.consultation_fee is None:
            self.consultation_fee = self.department.consultation_fee
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.visit_number} - {self.patient.full_name}"


class PreviousConsultationRecord(BaseModel):
    """
    A consultation captured from the old (pre-go-live) system. Preserves its
    billing/balance info and any remaining free follow-up window so the patient
    isn't charged twice after migration.
    """

    patient = models.ForeignKey(Patient, on_delete=models.CASCADE, related_name="previous_consultations")
    branch = models.ForeignKey("branches.Branch", null=True, on_delete=models.PROTECT, related_name="previous_consultations")
    visit = models.OneToOneField(Visit, null=True, blank=True, on_delete=models.SET_NULL, related_name="carryover_record")

    # Details copied from the old record
    consultation_date = models.DateField()
    department_name = models.CharField(max_length=120, blank=True)
    doctor_name = models.CharField(max_length=150, blank=True)
    reference_number = models.CharField(max_length=60)
    complaint = models.TextField(blank=True)
    diagnosis = models.CharField(max_length=255, blank=True)
    treatment_summary = models.TextField(blank=True)

    # Money + follow-up
    total_billed = models.DecimalField(max_digits=10, decimal_places=2, validators=[MinValueValidator(0)])
    total_paid = models.DecimalField(max_digits=10, decimal_places=2, validators=[MinValueValidator(0)])
    follow_up_valid_until = models.DateField(null=True, blank=True)

    recorded_by = models.ForeignKey(User, null=True, on_delete=models.SET_NULL, related_name="previous_consultations_recorded")

    class Meta:
        db_table = "previous_consultation_records"
        ordering = ["-consultation_date", "-created_at"]

    @property
    def balance(self):
        """Outstanding amount on the old record (never negative)."""
        return max(self.total_billed - self.total_paid, 0)

    def __str__(self):
        return f"{self.patient.full_name} - {self.consultation_date} ({self.reference_number})"


# ---------------------------------------------------------------------------
# Billing
# ---------------------------------------------------------------------------
class InvoiceSourceType(models.TextChoices):
    """Which part of the hospital raised the invoice."""

    CONSULTATION = "CONSULTATION", "Consultation"
    LAB = "LAB", "Laboratory"
    RADIOLOGY = "RADIOLOGY", "Radiology"
    PHARMACY = "PHARMACY", "Pharmacy"
    INPATIENT = "INPATIENT", "Inpatient"
    PROCEDURE = "PROCEDURE", "Procedure"
    MCH = "MCH", "Maternal & Child Health"
    EMERGENCY = "EMERGENCY", "Emergency"
    PREVIOUS_RECORDS = "PREVIOUS_RECORDS", "Previous Records Balance"


class InvoiceStatus(models.TextChoices):
    UNPAID = "UNPAID", "Unpaid"
    PARTIAL = "PARTIAL", "Partially Paid"
    PAID = "PAID", "Paid"
    CANCELLED = "CANCELLED", "Cancelled"


class Invoice(BaseModel):
    """A bill raised for a patient (optionally linked to a visit). Payments are applied against it."""

    invoice_number = models.CharField(max_length=30, unique=True, editable=False)  # auto-generated in save()
    patient = models.ForeignKey(Patient, on_delete=models.CASCADE, related_name="invoices")
    visit = models.ForeignKey(Visit, null=True, blank=True, on_delete=models.SET_NULL, related_name="invoices")
    source_type = models.CharField(max_length=20, choices=InvoiceSourceType.choices)
    description = models.CharField(max_length=255, blank=True)
    amount = models.DecimalField(max_digits=10, decimal_places=2, validators=[MinValueValidator(0)])
    amount_paid = models.DecimalField(max_digits=10, decimal_places=2, default=0)
    branch = models.ForeignKey(
        "branches.Branch",
        null=True,
        on_delete=models.PROTECT,
        related_name="invoices",
        help_text="Denormalized from visit.branch for fast revenue reporting without a join — set automatically whenever an invoice is created.",
    )
    status = models.CharField(max_length=20, choices=InvoiceStatus.choices, default=InvoiceStatus.UNPAID)

    class Meta:
        db_table = "invoices"

    def save(self, *args, **kwargs):
        """Auto-generate the invoice number and copy the branch from the visit if not set."""
        if not self.invoice_number:
            self.invoice_number = generate_invoice_number()
        if not self.branch_id and self.visit_id:
            self.branch_id = self.visit.branch_id
        super().save(*args, **kwargs)

    @property
    def balance(self):
        """Amount still owed on this invoice."""
        return self.amount - self.amount_paid

    def recalculate_status(self):
        """Set status (UNPAID / PARTIAL / PAID) from amount vs amount_paid, then save."""
        if self.amount == 0:
            self.status = InvoiceStatus.PAID
        elif self.amount_paid <= 0:
            self.status = InvoiceStatus.UNPAID
        elif self.amount_paid < self.amount:
            self.status = InvoiceStatus.PARTIAL
        else:
            self.status = InvoiceStatus.PAID
        self.save(update_fields=["status", "amount_paid"])

    def __str__(self):
        return f"{self.invoice_number} ({self.status})"


class PaymentMethod(models.TextChoices):
    CASH = "CASH", "Cash"
    MPESA = "MPESA", "M-Pesa"
    CARD = "CARD", "Card"
    INSURANCE = "INSURANCE", "Insurance"


class Payment(BaseModel):
    """A single payment received against one invoice."""

    receipt_number = models.CharField(max_length=30, unique=True, editable=False)  # auto-generated in save()
    invoice = models.ForeignKey(Invoice, on_delete=models.CASCADE, related_name="payments")
    amount = models.DecimalField(max_digits=10, decimal_places=2, validators=[MinValueValidator(0.01)])
    method = models.CharField(max_length=20, choices=PaymentMethod.choices)
    reference_number = models.CharField(max_length=100, blank=True)  # M-Pesa code, card auth, insurance claim no.
    cashier = models.ForeignKey(User, null=True, on_delete=models.SET_NULL, related_name="payments_processed")
    qr_code = models.ImageField(upload_to="receipts/qr/", null=True, blank=True)
    branch = models.ForeignKey("branches.Branch", null=True, on_delete=models.PROTECT, related_name="payments")
    paid_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "payments"

    def save(self, *args, **kwargs):
        """Auto-generate the receipt number and copy the branch from the invoice if not set."""
        if not self.receipt_number:
            self.receipt_number = generate_receipt_number()
        if not self.branch_id and self.invoice_id:
            self.branch_id = self.invoice.branch_id
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.receipt_number} - KES {self.amount}"



class InvoiceAdjustment(BaseModel):
    """Audit row for every manual change to an invoice: who, when, why, old -> new."""

    ACTION_CHOICES = [
        ("CREATED", "Created"),
        ("AMOUNT_CHANGED", "Amount changed"),
        ("CANCELLED", "Cancelled"),
    ]

    invoice = models.ForeignKey(Invoice, on_delete=models.CASCADE, related_name="adjustments")
    action = models.CharField(max_length=20, choices=ACTION_CHOICES)
    performed_by = models.ForeignKey(User, null=True, on_delete=models.SET_NULL, related_name="invoice_adjustments")
    reason = models.CharField(max_length=255)
    old_amount = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True)
    new_amount = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True)
    old_description = models.CharField(max_length=255, blank=True)
    new_description = models.CharField(max_length=255, blank=True)

    class Meta:
        db_table = "invoice_adjustments"
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.invoice.invoice_number} {self.action}"

    
# ---------------------------------------------------------------------------
# Queue Management
# ---------------------------------------------------------------------------
class QueueType(models.TextChoices):
    """Which department's queue an entry belongs to."""

    NURSE = "NURSE", "Nurse Queue"
    DOCTOR = "DOCTOR", "Doctor Queue"
    LAB = "LAB", "Lab Queue"
    RADIOLOGY = "RADIOLOGY", "Radiology Queue"
    PHARMACY = "PHARMACY", "Pharmacy Queue"


class QueueStatus(models.TextChoices):
    """Where the patient currently is in the queue flow."""

    WAITING = "WAITING", "Waiting"
    WITH_NURSE = "WITH_NURSE", "With Nurse"
    WAITING_DOCTOR = "WAITING_DOCTOR", "Waiting Doctor"
    CONSULTING = "CONSULTING", "Consulting"
    PAUSED = "PAUSED", "Paused"
    LAB = "LAB", "Lab"
    RADIOLOGY = "RADIOLOGY", "Radiology"
    PHARMACY = "PHARMACY", "Pharmacy"
    COMPLETED = "COMPLETED", "Completed"
    CANCELLED = "CANCELLED", "Cancelled"


class QueueEntry(BaseModel):
    """A patient's place in a given queue for a visit (ordered by priority, then arrival)."""

    patient = models.ForeignKey(Patient, on_delete=models.CASCADE, related_name="queue_entries")
    visit = models.ForeignKey(Visit, on_delete=models.CASCADE, related_name="queue_entries")
    queue_type = models.CharField(max_length=20, choices=QueueType.choices)
    status = models.CharField(max_length=20, choices=QueueStatus.choices, default=QueueStatus.WAITING)
    assigned_to = models.ForeignKey(User, null=True, blank=True, on_delete=models.SET_NULL, related_name="queue_assignments")
    priority = models.PositiveSmallIntegerField(default=0)  # higher = seen sooner (emergencies)
    called_at = models.DateTimeField(null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "queue_entries"
        ordering = ["-priority", "created_at"]

    def __str__(self):
        return f"{self.patient.full_name} - {self.queue_type} ({self.status})"


# ---------------------------------------------------------------------------
# Triage / Vitals
# ---------------------------------------------------------------------------
class VitalSigns(BaseModel):
    """Vitals taken by the nurse at triage — one record per visit."""

    visit = models.OneToOneField(Visit, on_delete=models.CASCADE, related_name="vitals")
    weight_kg = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    height_cm = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    bmi = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True, editable=False)  # computed in save()
    temperature_c = models.DecimalField(max_digits=4, decimal_places=1, null=True, blank=True)
    pulse_bpm = models.PositiveSmallIntegerField(null=True, blank=True)
    respiratory_rate = models.PositiveSmallIntegerField(null=True, blank=True)
    bp_systolic = models.PositiveSmallIntegerField(null=True, blank=True)
    bp_diastolic = models.PositiveSmallIntegerField(null=True, blank=True)
    oxygen_saturation = models.PositiveSmallIntegerField(null=True, blank=True)
    recorded_by = models.ForeignKey(User, null=True, on_delete=models.SET_NULL, related_name="vitals_recorded")
    recorded_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "vital_signs"

    def save(self, *args, **kwargs):
        """Recalculate BMI from weight and height on every save."""
        self.bmi = calculate_bmi(self.weight_kg, self.height_cm)
        super().save(*args, **kwargs)


# ---------------------------------------------------------------------------
# ICD-10
# ---------------------------------------------------------------------------
class ICD10Code(models.Model):
    """Reference table of ICD-10 diagnosis codes (the code itself is the primary key)."""

    code = models.CharField(max_length=10, primary_key=True)
    description = models.CharField(max_length=500)
    category = models.CharField(max_length=255, blank=True)

    class Meta:
        db_table = "icd10_codes"
        ordering = ["code"]

    def __str__(self):
        return f"{self.code} - {self.description}"


# ---------------------------------------------------------------------------
# Consultation
# ---------------------------------------------------------------------------
class ConsultationStatus(models.TextChoices):
    IN_PROGRESS = "IN_PROGRESS", "In Progress"
    PAUSED = "PAUSED", "Paused"
    COMPLETED = "COMPLETED", "Completed"


class PauseReason(models.TextChoices):
    """Why a doctor paused a consultation."""

    WAITING_LAB = "WAITING_LAB", "Waiting Lab"
    WAITING_RADIOLOGY = "WAITING_RADIOLOGY", "Waiting Radiology"
    PATIENT_NOT_READY = "PATIENT_NOT_READY", "Patient Not Ready"
    OTHER = "OTHER", "Other"


class Consultation(BaseModel):
    """
    The doctor's clinical encounter for a visit: notes, diagnoses, orders,
    prescriptions, and the free follow-up window granted on completion.
    """

    visit = models.OneToOneField(Visit, on_delete=models.CASCADE, related_name="consultation")
    doctor = models.ForeignKey(User, on_delete=models.PROTECT, related_name="consultations")

    # Clinical notes
    chief_complaint = models.TextField(blank=True)
    history_of_present_illness = models.TextField(blank=True)
    physical_examination = models.TextField(blank=True)
    treatment_plan = models.TextField(blank=True)
    clinical_notes = models.TextField(blank=True)

    diagnoses = models.ManyToManyField(ICD10Code, through="ConsultationDiagnosis", related_name="consultations")

    # Progress / pause tracking
    status = models.CharField(max_length=20, choices=ConsultationStatus.choices, default=ConsultationStatus.IN_PROGRESS)
    pause_reason = models.CharField(max_length=30, choices=PauseReason.choices, blank=True)
    pause_notes = models.CharField(max_length=255, blank=True)

    # Free follow-up window
    follow_up_days = models.PositiveSmallIntegerField(
        default=0,
        help_text="Free follow-up window granted by the doctor when completing this consultation (0 = none).",
    )
    follow_up_valid_until = models.DateField(
        null=True, blank=True, db_index=True,
        help_text="Last date (inclusive) on which a follow-up visit to this department is consultation-free.",
    )

    started_at = models.DateTimeField(auto_now_add=True)
    completed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "consultations"

    def __str__(self):
        return f"Consultation - {self.visit.visit_number}"


class ConsultationProcedure(BaseModel):
    """
    Ad-hoc procedure performed and billed during a consultation — e.g.
    suturing, wound dressing, minor excision, ECG. Free-text description
    with a manually entered amount, billed the instant it's recorded —
    same lightweight pattern as MCH/Mortuary ad-hoc charges.
    """

    consultation = models.ForeignKey(Consultation, on_delete=models.CASCADE, related_name="procedures")
    description = models.CharField(max_length=255)
    amount = models.DecimalField(max_digits=10, decimal_places=2, validators=[MinValueValidator(0.01)])
    performed_by = models.ForeignKey(User, null=True, on_delete=models.SET_NULL, related_name="consultation_procedures_performed")
    invoice = models.ForeignKey(Invoice, null=True, blank=True, on_delete=models.SET_NULL, related_name="consultation_procedures")
    performed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "consultation_procedures"
        ordering = ["performed_at"]

    def __str__(self):
        return f"{self.description} - {self.consultation}"


class ConsultationDiagnosis(models.Model):
    """
    Through table linking a Consultation to its ICD-10 diagnoses.
    Also tracks the Health Information Management (HIM) coding verification.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    consultation = models.ForeignKey(Consultation, on_delete=models.CASCADE)
    icd10_code = models.ForeignKey(ICD10Code, on_delete=models.PROTECT)
    is_primary = models.BooleanField(default=False)
    notes = models.CharField(max_length=255, blank=True)

    # HIM coding verification
    is_coding_verified = models.BooleanField(default=False)
    coding_verified_by = models.ForeignKey(User, null=True, blank=True, on_delete=models.SET_NULL, related_name="diagnoses_coding_verified")
    coding_verified_at = models.DateTimeField(null=True, blank=True)
    coding_correction_notes = models.TextField(blank=True, help_text="If HIM corrected the code, what changed and why.")

    class Meta:
        db_table = "consultation_diagnoses"
        unique_together = ("consultation", "icd10_code")


# ---------------------------------------------------------------------------
# Prescriptions
# ---------------------------------------------------------------------------
class Prescription(BaseModel):
    """A medicine prescribed by the doctor during a consultation."""

    consultation = models.ForeignKey(Consultation, on_delete=models.CASCADE, related_name="prescriptions")
    medicine = models.ForeignKey("Medicine", on_delete=models.PROTECT, related_name="prescriptions")
    dosage = models.CharField(max_length=100)                    # e.g. "500mg"
    frequency = models.CharField(max_length=100)                 # e.g. "3x daily"
    duration = models.CharField(max_length=100)                  # e.g. "5 days"
    quantity = models.PositiveIntegerField()
    instructions = models.CharField(max_length=255, blank=True)  # e.g. "After meals"
    is_dispensed = models.BooleanField(default=False)

    line_amount = models.DecimalField(
        max_digits=10, decimal_places=2, null=True, blank=True,
        validators=[MinValueValidator(0.01)],
        help_text="Doctor/pharmacy-agreed total for this prescription line. Overrides list price when set.",
    )

    # Set by pharmacy when the medicine is out of stock / not stocked
    is_unavailable = models.BooleanField(
        default=False,
        help_text="Pharmacy does not stock this medicine: never billed, patient buys it elsewhere. Stays on the consultation record.",
    )
    unavailable_reason = models.CharField(max_length=255, blank=True)
    unavailable_by = models.ForeignKey(
        User, null=True, blank=True, on_delete=models.SET_NULL, related_name="prescriptions_marked_unavailable"
    )
    unavailable_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "prescriptions"

    def __str__(self):
        return f"{self.medicine.name} for {self.consultation.visit.patient.full_name}"


# ---------------------------------------------------------------------------
# Laboratory
# ---------------------------------------------------------------------------
class LabTestCatalog(BaseModel):
    """Catalog of lab tests that can be ordered, with their prices."""

    code = models.CharField(max_length=20, unique=True)
    name = models.CharField(max_length=150)  # CBC, Malaria, Urinalysis, Blood Sugar, LFT, KFT...
    price = models.DecimalField(max_digits=10, decimal_places=2)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "lab_test_catalog"

    def __str__(self):
        return self.name


class LabOrderStatus(models.TextChoices):
    ORDERED = "ORDERED", "Ordered"
    COLLECTED = "COLLECTED", "Collected"
    PROCESSING = "PROCESSING", "Processing"
    COMPLETED = "COMPLETED", "Completed"
    CANCELLED = "CANCELLED", "Cancelled"


class LabOrder(BaseModel):
    """A lab test ordered by the doctor during a consultation."""

    consultation = models.ForeignKey(Consultation, on_delete=models.CASCADE, related_name="lab_orders")
    test = models.ForeignKey(LabTestCatalog, on_delete=models.PROTECT, related_name="orders")
    status = models.CharField(max_length=20, choices=LabOrderStatus.choices, default=LabOrderStatus.ORDERED)
    is_paid = models.BooleanField(default=False)
    invoice = models.ForeignKey(Invoice, null=True, blank=True, on_delete=models.SET_NULL, related_name="lab_orders")
    ordered_by = models.ForeignKey(User, null=True, on_delete=models.SET_NULL, related_name="lab_orders_placed")
    ordered_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "lab_orders"

    def __str__(self):
        return f"{self.test.name} - {self.consultation.visit.patient.full_name}"


class LabResult(BaseModel):
    """The result entered by the lab technologist for a lab order (text and/or file)."""

    lab_order = models.OneToOneField(LabOrder, on_delete=models.CASCADE, related_name="result")
    result_text = models.TextField(blank=True)
    result_file = models.FileField(upload_to="lab_results/", null=True, blank=True)
    technologist = models.ForeignKey(User, null=True, on_delete=models.SET_NULL, related_name="lab_results_entered")
    completed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "lab_results"


# ---------------------------------------------------------------------------
# Radiology
# ---------------------------------------------------------------------------
class RadiologyTestCatalog(BaseModel):
    """Catalog of imaging tests that can be ordered, with their prices."""

    code = models.CharField(max_length=20, unique=True)
    name = models.CharField(max_length=150)  # X-Ray, CT Scan, MRI, Ultrasound, ECG...
    price = models.DecimalField(max_digits=10, decimal_places=2)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "radiology_test_catalog"

    def __str__(self):
        return self.name


class RadiologyOrderStatus(models.TextChoices):
    PENDING = "PENDING", "Pending"
    PAID = "PAID", "Paid"
    DONE = "DONE", "Done"
    REPORTED = "REPORTED", "Reported"
    CANCELLED = "CANCELLED", "Cancelled"


class RadiologyOrder(BaseModel):
    """An imaging test ordered by the doctor during a consultation."""

    consultation = models.ForeignKey(Consultation, on_delete=models.CASCADE, related_name="radiology_orders")
    test = models.ForeignKey(RadiologyTestCatalog, on_delete=models.PROTECT, related_name="orders")
    status = models.CharField(max_length=20, choices=RadiologyOrderStatus.choices, default=RadiologyOrderStatus.PENDING)
    is_paid = models.BooleanField(default=False)
    invoice = models.ForeignKey(Invoice, null=True, blank=True, on_delete=models.SET_NULL, related_name="radiology_orders")
    ordered_by = models.ForeignKey(User, null=True, on_delete=models.SET_NULL, related_name="radiology_orders_placed")
    ordered_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "radiology_orders"

    def __str__(self):
        return f"{self.test.name} - {self.consultation.visit.patient.full_name}"


class RadiologyResult(BaseModel):
    """The radiologist's images, report and notes for a radiology order."""

    radiology_order = models.OneToOneField(RadiologyOrder, on_delete=models.CASCADE, related_name="result")
    image_file = models.FileField(upload_to="radiology_images/", null=True, blank=True)
    report_file = models.FileField(upload_to="radiology_reports/", null=True, blank=True)
    radiologist_notes = models.TextField(blank=True)
    radiologist = models.ForeignKey(User, null=True, on_delete=models.SET_NULL, related_name="radiology_reports")
    completed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "radiology_results"


# ---------------------------------------------------------------------------
# Pharmacy / Inventory
# ---------------------------------------------------------------------------
class Supplier(BaseModel):
    """A vendor that supplies medicine batches."""

    name = models.CharField(max_length=150)
    phone = models.CharField(max_length=20, blank=True)
    email = models.EmailField(blank=True)
    address = models.CharField(max_length=255, blank=True)

    class Meta:
        db_table = "suppliers"

    def __str__(self):
        return self.name


class Medicine(BaseModel):
    """A medicine in the pharmacy catalog. Stock is derived from its batches."""

    name = models.CharField(max_length=150)
    generic_name = models.CharField(max_length=150, blank=True)
    category = models.CharField(max_length=100, blank=True)
    unit = models.CharField(max_length=30, default="tablet")  # tablet, syrup, injection...
    unit_price = models.DecimalField(max_digits=10, decimal_places=2)
    reorder_level = models.PositiveIntegerField(default=20)

    insurance_price = models.DecimalField(
        max_digits=10, decimal_places=2, null=True, blank=True,
        help_text="Price billed when this dispense is paid via insurance. Falls back to unit_price if not set."
    )

    is_visible = models.BooleanField(
        default=True,
        help_text="When False, the medicine is hidden from search/pickers (still editable by clinical/pharmacy/admin roles).",
    )

    class Meta:
        db_table = "medicines"

    @property
    def current_stock(self):
        """Total quantity remaining across all non-deleted batches."""
        return sum(b.quantity_remaining for b in self.batches.filter(is_deleted=False))

    @property
    def is_low_stock(self):
        """True when current stock is at or below the reorder level."""
        return self.current_stock <= self.reorder_level

    def price_for_method(self, payment_method):
        """Return the insurance price for INSURANCE payments (if set), otherwise the normal unit price."""
        if payment_method == "INSURANCE" and self.insurance_price is not None:
            return self.insurance_price
        return self.unit_price

    def __str__(self):
        return self.name


class MedicineBatch(BaseModel):
    """A received batch of a medicine, tracked per branch with its own expiry date."""

    medicine = models.ForeignKey(Medicine, on_delete=models.CASCADE, related_name="batches")
    supplier = models.ForeignKey(Supplier, null=True, on_delete=models.SET_NULL, related_name="batches")
    branch = models.ForeignKey(
        "branches.Branch", null=True, blank=True, on_delete=models.PROTECT, related_name="medicine_batches",
        help_text="Physical stock location. Each branch's pharmacy stock is separate — a batch received at one branch is never dispensed from another.",
    )
    batch_number = models.CharField(max_length=60)
    quantity_received = models.PositiveIntegerField()
    quantity_remaining = models.PositiveIntegerField()
    expiry_date = models.DateField()
    received_date = models.DateField(auto_now_add=True)

    class Meta:
        db_table = "medicine_batches"
        unique_together = ("medicine", "batch_number")

    def __str__(self):
        return f"{self.medicine.name} - {self.batch_number}"


class StockTransactionType(models.TextChoices):
    STOCK_IN = "STOCK_IN", "Stock In"
    STOCK_OUT = "STOCK_OUT", "Stock Out"
    ADJUSTMENT = "ADJUSTMENT", "Adjustment"
    EXPIRED = "EXPIRED", "Expired / Written Off"


class StockTransaction(BaseModel):
    """Audit ledger entry for every stock movement (in, out, adjustment, write-off)."""

    medicine = models.ForeignKey(Medicine, on_delete=models.CASCADE, related_name="stock_transactions")
    batch = models.ForeignKey(MedicineBatch, null=True, blank=True, on_delete=models.SET_NULL, related_name="stock_transactions")
    transaction_type = models.CharField(max_length=20, choices=StockTransactionType.choices)
    quantity = models.IntegerField()
    reason = models.CharField(max_length=255, blank=True)
    performed_by = models.ForeignKey(User, null=True, on_delete=models.SET_NULL, related_name="stock_transactions")

    class Meta:
        db_table = "stock_transactions"


class DispenseStatus(models.TextChoices):
    PENDING_PAYMENT = "PENDING_PAYMENT", "Prepared — Awaiting Payment"
    COMPLETED = "COMPLETED", "Completed — Stock Deducted"
    CANCELLED = "CANCELLED", "Cancelled"


class PharmacyDispense(BaseModel):
    """
    Dispensing of one prescription. Works in two stages:
      Stage 1 - prepared and invoiced (PENDING_PAYMENT).
      Stage 2 - paid; a batch is chosen via FEFO and stock is deducted (COMPLETED).
    """

    prescription = models.OneToOneField(Prescription, on_delete=models.CASCADE, related_name="dispense")
    payment_method = models.CharField(
        max_length=20,
        choices=[("CASH", "Cash"), ("MPESA", "M-Pesa"), ("CARD", "Card"), ("INSURANCE", "Insurance")],
        default="CASH",
    )
    status = models.CharField(max_length=20, choices=DispenseStatus.choices, default=DispenseStatus.PENDING_PAYMENT)
    batch = models.ForeignKey(
        "MedicineBatch", null=True, blank=True, on_delete=models.SET_NULL, related_name="dispenses"
    )  # only set once Stage 2 actually picks a batch via FEFO
    quantity_dispensed = models.PositiveIntegerField()
    invoice = models.ForeignKey("Invoice", null=True, blank=True, on_delete=models.SET_NULL, related_name="pharmacy_dispenses")
    completed_at = models.DateTimeField(null=True, blank=True)
    completed_by = models.ForeignKey(User, null=True, blank=True, on_delete=models.SET_NULL, related_name="dispenses_completed")
    dispensed_by = models.ForeignKey(User, null=True, on_delete=models.SET_NULL, related_name="dispenses_made")
    dispensed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "pharmacy_dispenses"


# ---------------------------------------------------------------------------
# Walk-in / OTC Pharmacy Sales (POS)
# ---------------------------------------------------------------------------
# Level 3-5 facilities routinely sell over-the-counter medicine to people who
# are not, and never will be, a registered Patient — someone buying
# paracetamol doesn't need a hospital number. OTCSale is deliberately
# independent of Patient/Visit/Invoice: it's a self-contained retail ledger
# that still uses the same MedicineBatch/StockTransaction stock machinery as
# PharmacyDispense (FEFO batch selection, stock deduction, audit trail).
class OTCSale(BaseModel):
    """A walk-in over-the-counter pharmacy sale (header). Line items live in OTCSaleItem."""

    sale_number = models.CharField(max_length=30, unique=True, editable=False)  # auto-generated in save()

    # Optional customer details (walk-ins are not registered patients)
    customer_name = models.CharField(max_length=150, blank=True)
    customer_phone = models.CharField(max_length=20, blank=True)

    # Money (subtotal / total are computed by recalculate_totals())
    subtotal = models.DecimalField(max_digits=10, decimal_places=2, default=0, editable=False)
    discount = models.DecimalField(max_digits=10, decimal_places=2, default=0, validators=[MinValueValidator(0)])
    total_amount = models.DecimalField(max_digits=10, decimal_places=2, default=0, editable=False)
    amount_paid = models.DecimalField(max_digits=10, decimal_places=2, default=0)

    payment_method = models.CharField(max_length=20, choices=PaymentMethod.choices, default=PaymentMethod.CASH)
    reference_number = models.CharField(max_length=100, blank=True)

    branch = models.ForeignKey(
        "branches.Branch", null=True, on_delete=models.PROTECT, related_name="otc_sales",
        help_text="Set automatically from the serving cashier's branch — walk-in stock is drawn from this branch's batches.",
    )
    served_by = models.ForeignKey(User, null=True, on_delete=models.SET_NULL, related_name="otc_sales")
    qr_code = models.ImageField(upload_to="otc_receipts/qr/", null=True, blank=True)
    sold_at = models.DateTimeField(auto_now_add=True)
    amended_at = models.DateTimeField(
        null=True, blank=True,
        help_text="Set when the sale was corrected after it was processed. See OTCSaleAmendment for the history.",
    )

    class Meta:
        db_table = "otc_sales"

    def save(self, *args, **kwargs):
        """Auto-generate the sale number on first save."""
        if not self.sale_number:
            self.sale_number = generate_otc_sale_number()
        super().save(*args, **kwargs)

    def recalculate_totals(self):
        """Recompute subtotal from the line items, apply the discount, and save the totals."""
        self.subtotal = sum(item.subtotal for item in self.items.all())
        self.total_amount = self.subtotal - self.discount
        self.save(update_fields=["subtotal", "total_amount"])

    @property
    def balance(self):
        """Amount still owed on this sale."""
        return self.total_amount - self.amount_paid

    def __str__(self):
        return f"{self.sale_number} - KES {self.total_amount}"


class OTCSaleAmendment(BaseModel):
    """One row per correction made to a processed OTC sale: who, why, before and after."""

    sale = models.ForeignKey(OTCSale, on_delete=models.CASCADE, related_name="amendments")
    amended_by = models.ForeignKey(User, null=True, on_delete=models.SET_NULL, related_name="otc_amendments")
    reason = models.CharField(max_length=255)
    before = models.JSONField(default=dict, blank=True)  # snapshot before the correction
    after = models.JSONField(default=dict, blank=True)   # snapshot after the correction

    class Meta:
        db_table = "otc_sale_amendments"
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.sale.sale_number} corrected by {self.amended_by}"


class OTCSaleItem(BaseModel):
    """A single medicine line on an OTC sale."""

    sale = models.ForeignKey(OTCSale, on_delete=models.CASCADE, related_name="items")
    medicine = models.ForeignKey(Medicine, on_delete=models.PROTECT, related_name="otc_sale_items")
    batch = models.ForeignKey(MedicineBatch, null=True, on_delete=models.SET_NULL, related_name="otc_sale_items")
    quantity = models.PositiveIntegerField()
    unit_price = models.DecimalField(max_digits=10, decimal_places=2)
    subtotal = models.DecimalField(max_digits=10, decimal_places=2, editable=False)

    class Meta:
        db_table = "otc_sale_items"

    def save(self, *args, **kwargs):
        # A custom line amount (passed in by the view) wins; otherwise compute from list price.
        if self.subtotal is None:
            self.subtotal = self.unit_price * self.quantity
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.medicine.name} x{self.quantity}"


# ---------------------------------------------------------------------------
# Bulk payments
# ---------------------------------------------------------------------------

class BulkPayment(BaseModel):
    """
    Wraps multiple Payment rows created in a single bulk-payment transaction,
    so the combined receipt can show "patient paid KES 50,000 across N
    invoices" in one place. Doesn't replace or modify Payment/Invoice —
    every underlying Payment row still exists exactly as it always has,
    still shows on that invoice's own history, and still supports its own
    individual receipt exactly as before. This model is purely an
    aggregation wrapper for the combined view.
 
    Installments, discounts and waivers
    -----------------------------------
    total_amount       -> money actually received in THIS transaction (cash/M-Pesa/card).
    original_total     -> what the selected invoices owed before this transaction.
    discount_amount    -> reduction agreed up front.
    waiver_amount      -> balance forgiven by the hospital.
    adjustment_reason  -> mandatory whenever a discount or waiver is given.
    balance_remaining  -> what is STILL owed on the selected invoices afterwards
                          (non-zero = an installment; the rest is paid later).
 
    Corrections
    -----------
    amended_at         -> set when the payment was corrected after it was processed.
                          The full before/after history lives in BulkPaymentAmendment.
    """
 
    receipt_number = models.CharField(max_length=30, unique=True, editable=False)  # auto-generated in save()
    patient = models.ForeignKey(Patient, on_delete=models.CASCADE, related_name="bulk_payments")
    total_amount = models.DecimalField(max_digits=12, decimal_places=2)
    method = models.CharField(max_length=20, choices=PaymentMethod.choices)
    reference_number = models.CharField(max_length=100, blank=True)
    branch = models.ForeignKey(
        "branches.Branch", null=True, on_delete=models.PROTECT, related_name="bulk_payments",
        help_text="Denormalized from the invoices being paid — every invoice in a single bulk payment belongs to the same branch.",
    )
    cashier = models.ForeignKey(User, null=True, on_delete=models.SET_NULL, related_name="bulk_payments_processed")
    qr_code = models.ImageField(upload_to="receipts/bulk_qr/", null=True, blank=True)
    paid_at = models.DateTimeField(auto_now_add=True)
 
    # Discount / waiver / installment tracking (see class docstring)
    original_total = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    discount_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    waiver_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    adjustment_reason = models.CharField(max_length=255, blank=True)
    balance_remaining = models.DecimalField(max_digits=12, decimal_places=2, default=0)
 
    approval = models.ForeignKey(
        "BillAdjustmentApproval", null=True, blank=True, on_delete=models.SET_NULL, related_name="bulk_payments",
        help_text="The doctor/admin approval this payment's discount/waiver was taken from, if any.",
    )
 
    amended_at = models.DateTimeField(
        null=True, blank=True,
        help_text="Set when the payment was corrected after it was processed. See BulkPaymentAmendment for the history.",
    )
 
    class Meta:
        db_table = "bulk_payments"
        ordering = ["-paid_at"]
 
    def save(self, *args, **kwargs):
        """Auto-generate a receipt number like BULK-YYYYMMDD-XXXXXX on first save."""
        if not self.receipt_number:
            import uuid
            from django.utils import timezone
            self.receipt_number = f"BULK-{timezone.now().strftime('%Y%m%d')}-{uuid.uuid4().hex[:6].upper()}"
        super().save(*args, **kwargs)
 
    def __str__(self):
        return f"{self.receipt_number} - {self.patient.full_name} (KES {self.total_amount})"
 
 
class BulkPaymentLine(BaseModel):
    """One row per underlying Payment created as part of a BulkPayment — links the wrapper to the real Payment rows."""
 
    bulk_payment = models.ForeignKey(BulkPayment, on_delete=models.CASCADE, related_name="lines")
    invoice = models.ForeignKey(Invoice, on_delete=models.PROTECT, related_name="bulk_payment_lines")
    payment = models.OneToOneField(Payment, on_delete=models.CASCADE, related_name="bulk_payment_line")
    amount_applied = models.DecimalField(max_digits=12, decimal_places=2)
    discount_applied = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    waiver_applied = models.DecimalField(max_digits=12, decimal_places=2, default=0)
 
    class Meta:
        db_table = "bulk_payment_lines"
 
    def __str__(self):
        return f"{self.invoice.invoice_number} - KES {self.amount_applied}"
 
 
class BulkPaymentAmendment(BaseModel):
    """
    One row per correction made to a processed bulk payment:
    who corrected it, why, and a before / after snapshot of the figures.
    """
 
    bulk_payment = models.ForeignKey(BulkPayment, on_delete=models.CASCADE, related_name="amendments")
    amended_by = models.ForeignKey(User, null=True, on_delete=models.SET_NULL, related_name="bulk_payment_amendments")
    reason = models.CharField(max_length=255)
    before = models.JSONField(default=dict, blank=True)  # snapshot before the correction
    after = models.JSONField(default=dict, blank=True)   # snapshot after the correction
 
    class Meta:
        db_table = "bulk_payment_amendments"
        ordering = ["-created_at"]
 
    def __str__(self):
        return f"{self.bulk_payment.receipt_number} corrected by {self.amended_by}"

# ---------------------------------------------------------------------------
# Module settings
# ---------------------------------------------------------------------------
class ModuleSetting(models.Model):
    """
    Feature/module on-off switch.

    branch=NULL  -> group-wide default
    branch=<id>  -> override for that branch
    Absence of a row means "enabled".
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    branch = models.ForeignKey("branches.Branch", null=True, blank=True,
                               on_delete=models.CASCADE, related_name="module_settings")
    module_key = models.CharField(max_length=50)
    is_enabled = models.BooleanField(default=True)
    updated_by = models.ForeignKey(User, null=True, on_delete=models.SET_NULL, related_name="+")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "module_settings"
        unique_together = ("branch", "module_key")


# ---------------------------------------------------------------------------
# Bill adjustment approvals (discounts / waivers)
# ---------------------------------------------------------------------------
class BillAdjustmentStatus(models.TextChoices):
    ACTIVE = "ACTIVE", "Active"
    USED = "USED", "Fully Used"
    CANCELLED = "CANCELLED", "Cancelled"


class BillAdjustmentApproval(BaseModel):
    """
    A discount / waiver APPROVED in advance (by a doctor, accountant or admin)
    for a patient. The cashier does not decide it: the Bulk Payment screen picks
    the approval up and the amounts are consumed when the payment is processed.
    Patient-level (not tied to specific invoices), capped at what the patient
    actually owes at that branch when it is approved. Expires automatically.
    """

    reference = models.CharField(max_length=30, unique=True, editable=False)  # auto-generated in save()
    patient = models.ForeignKey(Patient, on_delete=models.CASCADE, related_name="bill_adjustments")
    branch = models.ForeignKey(
        "branches.Branch", null=True, on_delete=models.PROTECT, related_name="bill_adjustments",
    )
    approved_by = models.ForeignKey(User, null=True, on_delete=models.SET_NULL, related_name="bill_adjustments_approved")

    # Amounts approved vs. amounts already consumed
    discount_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0, validators=[MinValueValidator(0)])
    waiver_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0, validators=[MinValueValidator(0)])
    discount_used = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    waiver_used = models.DecimalField(max_digits=12, decimal_places=2, default=0)

    reason = models.CharField(max_length=255)
    status = models.CharField(max_length=20, choices=BillAdjustmentStatus.choices, default=BillAdjustmentStatus.ACTIVE)
    expires_at = models.DateTimeField()  # defaults in save() to now + BILL_ADJUSTMENT_VALID_DAYS (7 if unset)

    cancelled_by = models.ForeignKey(User, null=True, blank=True, on_delete=models.SET_NULL, related_name="bill_adjustments_cancelled")
    cancelled_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "bill_adjustment_approvals"
        ordering = ["-created_at"]

    def save(self, *args, **kwargs):
        """Auto-generate the reference (ADJ-YYYYMMDD-XXXXXX) and default the expiry date on first save."""
        if not self.reference:
            from django.utils import timezone
            self.reference = f"ADJ-{timezone.now().strftime('%Y%m%d')}-{uuid.uuid4().hex[:6].upper()}"
        if not self.expires_at:
            from datetime import timedelta
            from django.conf import settings
            from django.utils import timezone
            self.expires_at = timezone.now() + timedelta(days=getattr(settings, "BILL_ADJUSTMENT_VALID_DAYS", 7))
        super().save(*args, **kwargs)

    @property
    def discount_remaining(self):
        """Approved discount not yet consumed."""
        return self.discount_amount - self.discount_used

    @property
    def waiver_remaining(self):
        """Approved waiver not yet consumed."""
        return self.waiver_amount - self.waiver_used

    @property
    def is_usable(self):
        """True if the approval is ACTIVE, not expired, and still has discount or waiver left."""
        from django.utils import timezone
        return (
            self.status == BillAdjustmentStatus.ACTIVE
            and self.expires_at >= timezone.now()
            and (self.discount_remaining > 0 or self.waiver_remaining > 0)
        )

    def __str__(self):
        return f"{self.reference} - {self.patient.full_name}"