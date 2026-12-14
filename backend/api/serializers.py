# api/serializers.py
#
# DRF serializers for the Medicore hospital management API.
#
# Sections (in order):
#    1. Accounts                 - users, password change / reset
#    2. Hospital structure       - departments
#    3. Patients                 - patients, allergies, history, search
#    4. Payment-status helper    - visit_payment_summary()
#    5. Visits
#    6. Billing                  - invoices, payments, invoice edits
#    7. Queue
#    8. Triage                   - vitals
#    9. ICD-10
#   10. Consultation             - diagnoses, prescriptions, orders, procedures
#   11. Laboratory               - catalogue, results, quick-add
#   12. Radiology                - catalogue, results
#   13. Pharmacy / inventory     - medicines, batches, stock, dispensing
#   14. Walk-in / OTC sales
#   15. Audit log
#   16. Unified transactions report
#   17. Bulk payments
#   18. Bill adjustment approvals
#   19. Previous (pre-go-live) consultation records
#
# Conventions used throughout:
#   * `*_name` fields are read-only display helpers pulled from related objects.
#   * Fields set server-side (branch, created_by, status ...) are listed in
#     `read_only_fields` so the client payload can never override them.
#   * `Serializer` (not ModelSerializer) classes are request/response shapes
#     that do not map directly to a single model.
#   * Nested serializers must be defined BEFORE the serializer that uses them.


# ---------------------------------------------------------------------------
# Imports
# ---------------------------------------------------------------------------
import re
from datetime import date
from decimal import Decimal

from django.conf import settings
from django.contrib.auth.password_validation import validate_password
from django.db.models import Sum
from rest_framework import serializers

from api.models import (
    User, Department, InvoiceSourceType, Patient, Allergy, MedicalHistoryNote, Visit,
    Invoice, Payment, QueueEntry, VitalSigns, ICD10Code, Consultation,
    ConsultationDiagnosis, ConsultationProcedure, Prescription, LabTestCatalog, LabOrder,
    LabResult, RadiologyTestCatalog, RadiologyOrder, RadiologyResult, Supplier,
    Medicine, MedicineBatch, StockTransaction, PharmacyDispense, AuditLog,
    OTCSale, OTCSaleItem, BulkPayment, BulkPaymentLine, BillAdjustmentApproval,
    PreviousConsultationRecord,
)
from branches.models import Branch


# ===========================================================================
# 1. ACCOUNTS
# ===========================================================================
class UserSerializer(serializers.ModelSerializer):
    """Read/update representation of a staff user, including display names."""

    full_name = serializers.CharField(source="get_full_name", read_only=True)
    branch_name = serializers.CharField(source="branch.name", read_only=True, default=None)

    class Meta:
        model = User
        fields = [
            "id", "username", "email", "first_name", "last_name", "full_name",
            "role", "phone", "department", "profile_photo", "is_active_staff", "is_active",
            "branch", "branch_name",
        ]
        read_only_fields = ["id"]


class UserCreateSerializer(serializers.ModelSerializer):
    """Creates a staff user; the password is write-only and is hashed before saving."""

    password = serializers.CharField(write_only=True, validators=[validate_password])

    class Meta:
        model = User
        fields = [
            "id", "username", "email", "first_name", "last_name",
            "role", "phone", "department", "branch", "password",
        ]

    def create(self, validated_data):
        """Pop the raw password, hash it with set_password(), then save the user."""
        password = validated_data.pop("password")
        user = User(**validated_data)
        user.set_password(password)
        user.save()
        return user


class ChangePasswordSerializer(serializers.Serializer):
    """Self-service password change: requires the user's own current password."""

    old_password = serializers.CharField()
    new_password = serializers.CharField(validators=[validate_password])


class AdminResetPasswordSerializer(serializers.Serializer):
    """
    Admin-initiated password reset for another user. Deliberately does NOT
    require the target user's current password. Only ever called from
    UserViewSet.reset_password, which is locked down to IsSuperAdmin.
    """

    new_password = serializers.CharField(validators=[validate_password])


# ===========================================================================
# 2. HOSPITAL STRUCTURE
# ===========================================================================
class DepartmentSerializer(serializers.ModelSerializer):
    """Department with its branch and head-of-department display fields."""

    is_active = serializers.BooleanField(default=True)
    branch_name = serializers.CharField(source="branch.name", read_only=True, default=None)
    head_of_department_name = serializers.CharField(source="head_of_department.get_full_name", read_only=True)
    head_of_department_role = serializers.CharField(source="head_of_department.role", read_only=True)

    class Meta:
        model = Department
        fields = [
            "id", "name", "branch", "branch_name", "consultation_fee", "description", "is_active",
            "head_of_department", "head_of_department_name", "head_of_department_role",
        ]


# ===========================================================================
# 3. PATIENTS
# ===========================================================================
class AllergySerializer(serializers.ModelSerializer):
    """A patient's recorded allergy."""

    class Meta:
        model = Allergy
        fields = ["id", "patient", "substance", "reaction", "severity"]


class MedicalHistoryNoteSerializer(serializers.ModelSerializer):
    """A patient's past-condition / history note."""

    class Meta:
        model = MedicalHistoryNote
        fields = ["id", "patient", "condition", "notes", "diagnosed_date"]


class PatientSerializer(serializers.ModelSerializer):
    """Full patient record, with nested allergies and medical history (read-only)."""

    age = serializers.IntegerField(read_only=True)
    allergies = AllergySerializer(many=True, read_only=True)
    medical_history = MedicalHistoryNoteSerializer(many=True, read_only=True)
    home_branch_name = serializers.SerializerMethodField()

    class Meta:
        model = Patient
        fields = [
            "id", "hospital_number", "full_name", "gender", "dob", "age", "phone", "address",
            "national_id", "guardian_name", "guardian_phone", "guardian_relationship",
            "next_of_kin_name", "next_of_kin_phone", "next_of_kin_relationship",
            "allergies", "medical_history", "created_by", "created_at",
            "home_branch", "home_branch_name",
        ]
        # home_branch is set server-side from the registering user's branch.
        # Never trust the payload for this (same reasoning as UserViewSet.perform_create).
        read_only_fields = ["id", "hospital_number", "created_by", "created_at", "home_branch"]

    def get_home_branch_name(self, obj):
        """Name of the branch where the patient was first registered (or None)."""
        return obj.home_branch.name if obj.home_branch_id else None

    def validate_national_id(self, value):
        """Normalise a blank National ID to None so it doesn't clash with the unique constraint."""
        # Blank / whitespace-only means "no ID provided" (NULL), not an empty
        # string: empty strings collide with each other under the unique
        # constraint, NULLs never do.
        if not value or not value.strip():
            return None
        return value.strip()

    def validate(self, attrs):
        """Object-level validation. Currently a placeholder for the minor / National ID check (never blocks)."""
        dob = attrs.get("dob")
        national_id = attrs.get("national_id")
        guardian_name = attrs.get("guardian_name")

        is_minor = dob is not None and (dob.year > 2008)  # rough check, refined via age property elsewhere

        if not is_minor and not national_id and not self.instance:
            # Adults should generally have a National ID; kept as a soft warning, not a
            # hard block, since some adults legitimately lack one (e.g. undocumented,
            # foreign patients).
            pass

        return attrs


class PatientSearchResultSerializer(serializers.ModelSerializer):
    """Lightweight serializer used by the duplicate-check search endpoint."""

    age = serializers.IntegerField(read_only=True)
    home_branch_name = serializers.SerializerMethodField()
    follow_ups = serializers.SerializerMethodField()

    class Meta:
        model = Patient
        fields = [
            "id", "hospital_number", "full_name", "gender", "age", "phone",
            "national_id", "home_branch_name", "follow_ups",
        ]

    def get_home_branch_name(self, obj):
        """Name of the patient's home branch (or None)."""
        return obj.home_branch.name if obj.home_branch_id else None

    def get_follow_ups(self, obj):
        """Active follow-up windows for this patient, supplied by the view through serializer context."""
        return self.context.get("follow_ups_by_patient", {}).get(obj.id, [])


# ===========================================================================
# 4. PAYMENT-STATUS HELPER (pay-later support)
# ===========================================================================
def visit_payment_summary(visit):
    """
    Unpaid-status info for a visit, computed from its non-cancelled invoices.

    Services no longer require prior payment, so staff need to SEE whether a
    patient still owes money. Returns payment_status (UNPAID / PARTIAL / PAID /
    NO_CHARGES) and the outstanding balance.
    """
    from decimal import Decimal

    invoices = [i for i in visit.invoices.all() if i.status != "CANCELLED"]
    if not invoices:
        return {"payment_status": "NO_CHARGES", "outstanding_balance": "0.00"}

    total = sum((i.amount for i in invoices), Decimal("0"))
    paid = sum((i.amount_paid for i in invoices), Decimal("0"))
    balance = total - paid

    if balance <= 0:
        status_ = "PAID"
    elif paid > 0:
        status_ = "PARTIAL"
    else:
        status_ = "UNPAID"

    return {"payment_status": status_, "outstanding_balance": str(balance)}


# ===========================================================================
# 5. VISITS
# ===========================================================================
class VisitSerializer(serializers.ModelSerializer):
    """A patient visit, with display names and a pay-later payment summary."""

    patient_name = serializers.CharField(source="patient.full_name", read_only=True)
    department_name = serializers.CharField(source="department.name", read_only=True)
    doctor_name = serializers.CharField(source="doctor.get_full_name", read_only=True)
    branch_name = serializers.CharField(source="branch.name", read_only=True, default=None)
    payment_status = serializers.SerializerMethodField()
    outstanding_balance = serializers.SerializerMethodField()

    class Meta:
        model = Visit
        fields = [
            "id", "visit_number", "patient", "patient_name", "department", "department_name",
            "doctor", "doctor_name", "consultation_type", "consultation_fee", "status",
            "visit_date", "registered_by", "branch", "branch_name",
            "payment_status", "outstanding_balance",
            "is_follow_up", "follow_up_of", "is_carryover",
        ]
        # branch is set server-side from the registering user's branch; never
        # trust the payload for this (same reasoning as Patient/User).
        # is_follow_up / follow_up_of are decided by the backend from the
        # doctor's recorded follow-up window, never from the client.
        read_only_fields = [
            "id", "visit_number", "consultation_fee", "status", "visit_date",
            "registered_by", "branch", "is_follow_up", "follow_up_of", "is_carryover",
        ]

    def get_payment_status(self, obj):
        """UNPAID / PARTIAL / PAID / NO_CHARGES for this visit."""
        return visit_payment_summary(obj)["payment_status"]

    def get_outstanding_balance(self, obj):
        """Amount still owed across this visit's non-cancelled invoices."""
        return visit_payment_summary(obj)["outstanding_balance"]


# ===========================================================================
# 6. BILLING
# ===========================================================================

# ---- Invoices & payments ---------------------------------------------------
class InvoiceSerializer(serializers.ModelSerializer):
    """An invoice with its computed balance. Status and amount_paid are system-managed."""

    balance = serializers.DecimalField(max_digits=10, decimal_places=2, read_only=True)
    patient_name = serializers.CharField(source="patient.full_name", read_only=True)
    branch_name = serializers.SerializerMethodField()

    class Meta:
        model = Invoice
        fields = [
            "id", "invoice_number", "patient", "patient_name", "visit", "source_type",
            "description", "amount", "amount_paid", "balance", "status", "created_at",
            "branch", "branch_name",
        ]
        read_only_fields = ["id", "invoice_number", "amount_paid", "status", "created_at", "branch"]

    def get_branch_name(self, obj):
        """Name of the branch that raised the invoice (or None)."""
        return obj.branch.name if obj.branch_id else None


class PaymentSerializer(serializers.ModelSerializer):
    """A single payment against an invoice."""

    cashier_name = serializers.CharField(source="cashier.get_full_name", read_only=True)
    invoice_number = serializers.CharField(source="invoice.invoice_number", read_only=True)
    patient_name = serializers.CharField(source="invoice.patient.full_name", read_only=True)
    branch_name = serializers.SerializerMethodField()

    class Meta:
        model = Payment
        fields = [
            "id", "receipt_number", "invoice", "invoice_number", "patient_name", "amount",
            "method", "reference_number", "cashier", "cashier_name", "qr_code", "paid_at",
            "branch", "branch_name",
        ]
        read_only_fields = ["id", "receipt_number", "cashier", "qr_code", "paid_at", "branch"]

    def get_branch_name(self, obj):
        """Name of the branch where the payment was taken (or None)."""
        return obj.branch.name if obj.branch_id else None

    def validate(self, attrs):
        """Reject a payment that is larger than the invoice's outstanding balance."""
        invoice = attrs.get("invoice") or getattr(self.instance, "invoice", None)
        amount = attrs.get("amount")

        if invoice and amount and amount > invoice.balance:
            raise serializers.ValidationError(
                f"Payment amount ({amount}) exceeds outstanding balance ({invoice.balance})."
            )
        return attrs


# ---- Invoice edits (request bodies) ----------------------------------------
class InvoiceAmountEditSerializer(serializers.Serializer):
    """Body for POST /invoices/{id}/adjust-amount/."""

    amount = serializers.DecimalField(max_digits=10, decimal_places=2, min_value=Decimal("0.01"))
    description = serializers.CharField(max_length=255, required=False, allow_blank=True, default="")
    reason = serializers.CharField(max_length=255)

    def validate_reason(self, value):
        """Reason must not be blank."""
        value = value.strip()
        if not value:
            raise serializers.ValidationError("A reason is required.")
        return value


class InvoiceCancelSerializer(serializers.Serializer):
    """Body for POST /invoices/{id}/cancel/."""

    reason = serializers.CharField(max_length=255)

    def validate_reason(self, value):
        """Reason must not be blank."""
        value = value.strip()
        if not value:
            raise serializers.ValidationError("A reason is required.")
        return value


class InvoiceAddChargeSerializer(serializers.Serializer):
    """Body for POST /invoices/add-charge/ (the view also reads an optional `visit`)."""

    patient = serializers.UUIDField()
    source_type = serializers.ChoiceField(choices=InvoiceSourceType.choices)
    description = serializers.CharField(max_length=255)
    amount = serializers.DecimalField(max_digits=10, decimal_places=2, min_value=Decimal("0.01"))
    reason = serializers.CharField(max_length=255)

    def validate_description(self, value):
        """Description must not be blank."""
        value = value.strip()
        if not value:
            raise serializers.ValidationError("A description is required.")
        return value

    def validate_reason(self, value):
        """Reason must not be blank."""
        value = value.strip()
        if not value:
            raise serializers.ValidationError("A reason is required.")
        return value


# ===========================================================================
# 7. QUEUE
# ===========================================================================
class QueueEntrySerializer(serializers.ModelSerializer):
    """A queue entry with patient info and the visit's payment status (so staff can see if money is owed)."""

    patient_name = serializers.CharField(source="patient.full_name", read_only=True)
    hospital_number = serializers.CharField(source="patient.hospital_number", read_only=True)
    assigned_to_name = serializers.CharField(source="assigned_to.get_full_name", read_only=True)
    branch_name = serializers.SerializerMethodField()
    payment_status = serializers.SerializerMethodField()
    outstanding_balance = serializers.SerializerMethodField()

    class Meta:
        model = QueueEntry
        fields = [
            "id", "patient", "patient_name", "hospital_number", "visit", "queue_type", "status",
            "assigned_to", "assigned_to_name", "priority", "called_at", "completed_at", "created_at",
            "branch_name", "payment_status", "outstanding_balance",
        ]
        read_only_fields = ["id", "created_at"]

    def get_branch_name(self, obj):
        """Branch name taken from the entry's visit."""
        return obj.visit.branch.name if obj.visit_id and obj.visit.branch_id else None

    def get_payment_status(self, obj):
        """Payment status of the entry's visit."""
        return visit_payment_summary(obj.visit)["payment_status"] if obj.visit_id else None

    def get_outstanding_balance(self, obj):
        """Outstanding balance of the entry's visit."""
        return visit_payment_summary(obj.visit)["outstanding_balance"] if obj.visit_id else None


# ===========================================================================
# 8. TRIAGE
# ===========================================================================
class VitalSignsSerializer(serializers.ModelSerializer):
    """Vitals recorded at triage. BMI is computed by the model, never sent by the client."""

    bmi = serializers.DecimalField(max_digits=5, decimal_places=2, read_only=True)

    class Meta:
        model = VitalSigns
        fields = [
            "id", "visit", "weight_kg", "height_cm", "bmi", "temperature_c", "pulse_bpm",
            "respiratory_rate", "bp_systolic", "bp_diastolic", "oxygen_saturation",
            "recorded_by", "recorded_at",
        ]
        read_only_fields = ["id", "bmi", "recorded_by", "recorded_at"]


# ===========================================================================
# 9. ICD-10
# ===========================================================================
class ICD10CodeSerializer(serializers.ModelSerializer):
    """An ICD-10 diagnosis code from the reference catalogue."""

    class Meta:
        model = ICD10Code
        fields = ["code", "description", "category"]


class QuickAddICD10Serializer(serializers.Serializer):
    """Lets clinical staff add an ICD-10 code that is missing from the catalogue."""

    # Matches A09, A09.0, S72.001A ...
    CODE_RE = re.compile(r"^[A-Z][0-9][0-9A-Z](\.[0-9A-Z]{1,4})?$")

    code = serializers.CharField(max_length=10)
    description = serializers.CharField(max_length=500)
    category = serializers.CharField(max_length=255, required=False, allow_blank=True, default="")

    def validate_code(self, value):
        """Uppercase the code and check it matches the ICD-10 format."""
        value = value.strip().upper()
        if not self.CODE_RE.match(value):
            raise serializers.ValidationError(
                "Use the ICD-10 format, e.g. A09 or A09.0 (a letter, two characters, optional . and up to 4 more)."
            )
        return value

    def validate_description(self, value):
        """Description must not be blank."""
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Description is required.")
        return value

    def validate_category(self, value):
        """Trim whitespace from the category."""
        return value.strip()


# ===========================================================================
# 10. CONSULTATION
# ===========================================================================
# Order matters here: ConsultationSerializer (at the end of this section)
# nests the diagnosis, prescription, lab, radiology and procedure serializers.

# ---- Diagnoses -------------------------------------------------------------
class ConsultationDiagnosisSerializer(serializers.ModelSerializer):
    """A diagnosis attached to a consultation, with the ICD-10 code and description flattened in."""

    code = serializers.CharField(source="icd10_code.code", read_only=True)
    description = serializers.CharField(source="icd10_code.description", read_only=True)

    class Meta:
        model = ConsultationDiagnosis
        fields = ["id", "consultation", "icd10_code", "code", "description", "is_primary", "notes"]


# ---- Prescriptions ---------------------------------------------------------
class PrescriptionSerializer(serializers.ModelSerializer):
    """
    A prescription with medicine, patient and branch display fields, plus
    pricing and a live branch-stock figure for the pharmacy screen.

    line_amount is writable: PATCH /prescriptions/{id}/ {"line_amount": 100}
    sets a custom total for the whole line, {"line_amount": null} goes back
    to the list price (unit price x quantity).
    """

    # Medicine display fields
    medicine_name = serializers.CharField(source="medicine.name", read_only=True)
    medicine_generic_name = serializers.CharField(source="medicine.generic_name", read_only=True)
    medicine_category = serializers.CharField(source="medicine.category", read_only=True)

    # Pricing
    unit_price = serializers.DecimalField(source="medicine.unit_price", max_digits=10, decimal_places=2, read_only=True)
    line_amount = serializers.DecimalField(
        max_digits=10, decimal_places=2, min_value=Decimal("0.01"),
        required=False, allow_null=True,
    )
    total_amount = serializers.SerializerMethodField()
    is_locked = serializers.SerializerMethodField()

    # Patient display fields
    patient = serializers.UUIDField(source="consultation.visit.patient_id", read_only=True)
    patient_name = serializers.CharField(source="consultation.visit.patient.full_name", read_only=True)
    patient_hospital_number = serializers.CharField(source="consultation.visit.patient.hospital_number", read_only=True)

    # Branch + stock
    branch = serializers.UUIDField(source="consultation.visit.branch_id", read_only=True)
    branch_name = serializers.SerializerMethodField()
    branch_stock = serializers.SerializerMethodField()

    class Meta:
        model = Prescription
        fields = [
            "id", "consultation", "medicine", "medicine_name", "medicine_generic_name", "medicine_category",
            "dosage", "frequency", "duration", "quantity", "instructions", "is_dispensed",
            "is_unavailable", "unavailable_reason",
            "unit_price", "line_amount", "total_amount", "is_locked",
            "patient", "patient_name", "patient_hospital_number",
            "branch", "branch_name", "branch_stock",
        ]
        read_only_fields = ["id", "is_dispensed", "is_unavailable", "unavailable_reason"]

    def get_total_amount(self, obj):
        """Custom line amount if one was set, otherwise list price x quantity (as a string)."""
        if obj.line_amount is not None:
            return str(obj.line_amount)
        return str((obj.medicine.unit_price or 0) * (obj.quantity or 0))

    def get_is_locked(self, obj):
        """True once the prescription has been dispensed or a dispense record exists (no more edits)."""
        return bool(obj.is_dispensed or getattr(obj, "dispense", None) is not None)

    def get_branch_name(self, obj):
        """Branch name from the visit that issued the prescription."""
        visit = obj.consultation.visit
        return visit.branch.name if visit and visit.branch_id else None

    def get_branch_stock(self, obj):
        """Unexpired stock of this medicine at the branch that issued the prescription."""
        qs = MedicineBatch.objects.filter(
            medicine_id=obj.medicine_id, quantity_remaining__gt=0, expiry_date__gte=date.today()
        )
        branch_id = obj.consultation.visit.branch_id
        if branch_id:
            qs = qs.filter(branch_id=branch_id)
        return qs.aggregate(t=Sum("quantity_remaining"))["t"] or 0


# ---- Lab & radiology orders ------------------------------------------------
class LabOrderSerializer(serializers.ModelSerializer):
    """A lab order with test info, the amount actually billed, and its result (if entered)."""

    test_name = serializers.CharField(source="test.name", read_only=True)
    test_price = serializers.DecimalField(source="test.price", max_digits=10, decimal_places=2, read_only=True)
    amount = serializers.SerializerMethodField()
    patient_name = serializers.CharField(source="consultation.visit.patient.full_name", read_only=True)
    ordered_by_name = serializers.SerializerMethodField()
    result = serializers.SerializerMethodField()

    class Meta:
        model = LabOrder
        fields = [
            "id", "consultation", "test", "test_name", "test_price", "amount", "patient_name",
            "status", "is_paid", "invoice", "ordered_by", "ordered_by_name", "ordered_at", "result",
        ]
        read_only_fields = ["id", "status", "is_paid", "invoice", "ordered_by", "ordered_at"]

    def get_amount(self, obj):
        """What the patient is actually billed: the invoice amount, falling back to the list price."""
        if obj.invoice_id:
            return str(obj.invoice.amount)
        return str(obj.test.price)

    def get_ordered_by_name(self, obj):
        """Full name of the ordering doctor (or None)."""
        return obj.ordered_by.get_full_name() if obj.ordered_by else None

    def get_result(self, obj):
        """Inline result payload (text + absolute file URL), or None if no result exists yet."""
        result = getattr(obj, "result", None)
        if result is None:
            return None

        request = self.context.get("request")
        file_url = result.result_file.url if result.result_file else None
        if file_url and request is not None:
            file_url = request.build_absolute_uri(file_url)

        return {
            "id": str(result.id),
            "result_text": result.result_text,
            "result_file": file_url,
            "completed_at": result.completed_at,
        }


class RadiologyOrderSerializer(serializers.ModelSerializer):
    """A radiology order with test info, the amount actually billed, and its result (if entered)."""

    test_name = serializers.CharField(source="test.name", read_only=True)
    test_price = serializers.DecimalField(source="test.price", max_digits=10, decimal_places=2, read_only=True)
    amount = serializers.SerializerMethodField()
    patient_name = serializers.CharField(source="consultation.visit.patient.full_name", read_only=True)
    ordered_by_name = serializers.SerializerMethodField()
    result = serializers.SerializerMethodField()

    class Meta:
        model = RadiologyOrder
        fields = [
            "id", "consultation", "test", "test_name", "test_price", "amount", "patient_name",
            "status", "is_paid", "invoice", "ordered_by", "ordered_by_name", "ordered_at", "result",
        ]
        read_only_fields = ["id", "status", "is_paid", "invoice", "ordered_by", "ordered_at"]

    def get_amount(self, obj):
        """What the patient is actually billed: the invoice amount, falling back to the list price."""
        if obj.invoice_id:
            return str(obj.invoice.amount)
        return str(obj.test.price)

    def get_ordered_by_name(self, obj):
        """Full name of the ordering doctor (or None)."""
        return obj.ordered_by.get_full_name() if obj.ordered_by else None

    def get_result(self, obj):
        """Inline result payload (image/report URLs + notes), or None if no result exists yet."""
        result = getattr(obj, "result", None)
        if result is None:
            return None

        request = self.context.get("request")

        def url(f):
            """Return an absolute URL for a file field when a request is available, else the relative URL."""
            if not f:
                return None
            return request.build_absolute_uri(f.url) if request is not None else f.url

        return {
            "id": str(result.id),
            "image_file": url(result.image_file),
            "report_file": url(result.report_file),
            "radiologist_notes": result.radiologist_notes,
            "completed_at": result.completed_at,
        }


# ---- Procedures ------------------------------------------------------------
class ConsultationProcedureSerializer(serializers.ModelSerializer):
    """An ad-hoc procedure billed during a consultation (read shape)."""

    performed_by_name = serializers.CharField(source="performed_by.get_full_name", read_only=True)

    class Meta:
        model = ConsultationProcedure
        fields = [
            "id", "consultation", "description", "amount",
            "performed_by", "performed_by_name", "invoice", "performed_at",
        ]
        read_only_fields = ["id", "consultation", "performed_by", "invoice", "performed_at"]


class AddConsultationProcedureSerializer(serializers.Serializer):
    """Request body for adding a procedure to a consultation."""

    description = serializers.CharField(max_length=255)
    amount = serializers.DecimalField(max_digits=10, decimal_places=2, min_value=0.01)


# ---- The consultation itself ----------------------------------------------
class ConsultationSerializer(serializers.ModelSerializer):
    """
    The full consultation: clinical notes plus nested diagnoses, prescriptions,
    lab/radiology orders, procedures and the visit's vitals.
    """

    patient_name = serializers.CharField(source="visit.patient.full_name", read_only=True)
    doctor_name = serializers.SerializerMethodField()
    branch_name = serializers.SerializerMethodField()
    is_follow_up = serializers.BooleanField(source="visit.is_follow_up", read_only=True)

    # Nested records
    diagnoses = ConsultationDiagnosisSerializer(source="consultationdiagnosis_set", many=True, read_only=True)
    prescriptions = PrescriptionSerializer(many=True, read_only=True)
    lab_orders = LabOrderSerializer(many=True, read_only=True)
    radiology_orders = RadiologyOrderSerializer(many=True, read_only=True)
    procedures = ConsultationProcedureSerializer(many=True, read_only=True)
    vitals = serializers.SerializerMethodField()

    class Meta:
        model = Consultation
        fields = [
            "id", "visit", "patient_name", "doctor", "doctor_name", "chief_complaint",
            "history_of_present_illness", "physical_examination", "treatment_plan",
            "clinical_notes", "diagnoses", "prescriptions", "lab_orders", "radiology_orders",
            "procedures",
            "vitals", "status", "pause_reason", "pause_notes", "started_at", "completed_at",
            "branch_name",
            "is_follow_up", "follow_up_days", "follow_up_valid_until",
        ]
        read_only_fields = [
            "id", "doctor", "started_at", "completed_at",
            "follow_up_days", "follow_up_valid_until",
        ]

    def get_doctor_name(self, obj):
        """Full name of the consulting doctor (or None)."""
        return obj.doctor.get_full_name() if obj.doctor else None

    def get_vitals(self, obj):
        """Serialized vitals for the visit, or None if none were recorded."""
        try:
            return VitalSignsSerializer(obj.visit.vitals).data
        except Exception:
            return None

    def get_branch_name(self, obj):
        """Branch name from the consultation's visit."""
        return obj.visit.branch.name if obj.visit_id and obj.visit.branch_id else None


class ConsultationHistorySerializer(ConsultationSerializer):
    """ConsultationSerializer + the visit context a history view needs."""

    visit_number = serializers.CharField(source="visit.visit_number", read_only=True)
    visit_date = serializers.DateTimeField(source="visit.visit_date", read_only=True)
    department_name = serializers.CharField(source="visit.department.name", read_only=True)
    consultation_type = serializers.CharField(source="visit.consultation_type", read_only=True)
    follow_up_of_visit_number = serializers.CharField(
        source="visit.follow_up_of.visit_number", read_only=True, default=None
    )

    class Meta(ConsultationSerializer.Meta):
        fields = ConsultationSerializer.Meta.fields + [
            "visit_number", "visit_date", "department_name",
            "consultation_type", "follow_up_of_visit_number",
        ]


# ---- Consultation request bodies ------------------------------------------
class ConsultationPauseSerializer(serializers.Serializer):
    """Request body for pausing a consultation (reason is mandatory, notes optional)."""

    pause_reason = serializers.ChoiceField(choices=["WAITING_LAB", "WAITING_RADIOLOGY", "PATIENT_NOT_READY", "OTHER"])
    pause_notes = serializers.CharField(required=False, allow_blank=True)


class ConsultationCompleteSerializer(serializers.Serializer):
    """Optional body for POST /consultations/{id}/complete/. Omitting it means no follow-up window."""

    follow_up_days = serializers.IntegerField(
        required=False,
        default=0,
        min_value=0,
        max_value=getattr(settings, "FOLLOW_UP_MAX_DAYS", 14),  # upper limit configurable in settings
    )


# ===========================================================================
# 11. LABORATORY
# ===========================================================================
class LabTestCatalogSerializer(serializers.ModelSerializer):
    """A test in the lab catalogue (name, code, price)."""

    is_active = serializers.BooleanField(default=True)

    class Meta:
        model = LabTestCatalog
        fields = ["id", "code", "name", "price", "is_active"]


class LabResultSerializer(serializers.ModelSerializer):
    """A lab result entered by the technologist for a lab order."""

    class Meta:
        model = LabResult
        fields = ["id", "lab_order", "result_text", "result_file", "technologist", "completed_at"]
        read_only_fields = ["id", "technologist", "completed_at"]


class QuickAddLabTestSerializer(serializers.Serializer):
    """Lets clinical staff add a lab test that is missing from the catalogue."""

    name = serializers.CharField(max_length=150)
    # > 0 on purpose: a 0 price makes 0-amount invoices that auto-settle as paid.
    price = serializers.DecimalField(max_digits=10, decimal_places=2, min_value=Decimal("0.01"))
    code = serializers.CharField(max_length=20, required=False, allow_blank=True, default="")

    def validate_name(self, value):
        """Name must not be blank."""
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Name is required.")
        return value


# ===========================================================================
# 12. RADIOLOGY
# ===========================================================================
class RadiologyTestCatalogSerializer(serializers.ModelSerializer):
    """A test in the radiology catalogue (name, code, price)."""

    is_active = serializers.BooleanField(default=True)

    class Meta:
        model = RadiologyTestCatalog
        fields = ["id", "code", "name", "price", "is_active"]


class RadiologyResultSerializer(serializers.ModelSerializer):
    """A radiology result (images, report, notes) entered by the radiologist."""

    class Meta:
        model = RadiologyResult
        fields = [
            "id", "radiology_order", "image_file", "report_file", "radiologist_notes",
            "radiologist", "completed_at",
        ]
        read_only_fields = ["id", "radiologist", "completed_at"]


# ===========================================================================
# 13. PHARMACY / INVENTORY
# ===========================================================================

# ---- Suppliers & batches ---------------------------------------------------
class SupplierSerializer(serializers.ModelSerializer):
    """A medicine supplier."""

    class Meta:
        model = Supplier
        fields = ["id", "name", "phone", "email", "address"]


class MedicineBatchSerializer(serializers.ModelSerializer):
    """A stock batch of a medicine at a branch."""

    medicine_name = serializers.CharField(source="medicine.name", read_only=True)
    supplier_name = serializers.CharField(source="supplier.name", read_only=True)
    branch_name = serializers.CharField(source="branch.name", read_only=True, default=None)

    # Not required on create; the view sets it from quantity_received.
    quantity_remaining = serializers.IntegerField(required=False, min_value=0)

    class Meta:
        model = MedicineBatch
        fields = [
            "id", "medicine", "medicine_name", "supplier", "supplier_name",
            "batch_number", "quantity_received", "quantity_remaining",
            "expiry_date", "received_date", "branch", "branch_name",
        ]
        read_only_fields = ["id", "received_date", "branch"]


# ---- Medicines -------------------------------------------------------------
class MedicineSerializer(serializers.ModelSerializer):
    """A medicine with its stock figures and nested batches."""

    current_stock = serializers.IntegerField(read_only=True)
    is_low_stock = serializers.BooleanField(read_only=True)
    batches = MedicineBatchSerializer(many=True, read_only=True)

    class Meta:
        model = Medicine
        fields = [
            "id", "name", "generic_name", "category", "unit", "unit_price", "insurance_price",
            "reorder_level", "is_visible", "current_stock", "is_low_stock", "batches",
        ]
        read_only_fields = ["id"]

    def validate_unit_price(self, value):
        """Selling price must be positive."""
        if value <= 0:
            raise serializers.ValidationError("Selling price must be greater than 0.")
        return value


class MedicineAutocompleteSerializer(serializers.ModelSerializer):
    """Slim shape for pickers: no nested batches, stock comes from one annotated query (`stock_qty`)."""

    current_stock = serializers.IntegerField(source="stock_qty", read_only=True)
    is_low_stock = serializers.SerializerMethodField()

    class Meta:
        model = Medicine
        fields = [
            "id", "name", "generic_name", "category", "unit",
            "unit_price", "insurance_price", "reorder_level",
            "is_visible", "current_stock", "is_low_stock",
        ]

    def get_is_low_stock(self, obj):
        """True when the annotated stock is at or below the reorder level."""
        return obj.stock_qty <= obj.reorder_level


class QuickAddMedicineSerializer(serializers.Serializer):
    """Medicine + its first stock batch, created together by clinical staff."""

    name = serializers.CharField(max_length=150)
    generic_name = serializers.CharField(max_length=150, required=False, allow_blank=True, default="")
    category = serializers.CharField(max_length=100, required=False, allow_blank=True, default="")
    unit = serializers.CharField(max_length=30, required=False, allow_blank=True, default="tablet")

    # > 0 on purpose: a 0 price makes 0-amount invoices that auto-settle as paid.
    unit_price = serializers.DecimalField(max_digits=10, decimal_places=2, min_value=Decimal("0.01"))
    insurance_price = serializers.DecimalField(
        max_digits=10, decimal_places=2, min_value=Decimal("0"), required=False, allow_null=True,
    )
    reorder_level = serializers.IntegerField(min_value=0, required=False, default=20)

    # First stock batch
    quantity = serializers.IntegerField(min_value=1)
    expiry_date = serializers.DateField(required=False, allow_null=True)
    batch_number = serializers.CharField(max_length=60, required=False, allow_blank=True, default="")

    def validate_name(self, value):
        """Name must not be blank."""
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Name is required.")
        return value

    def validate_expiry_date(self, value):
        """Expiry date, if given, must not be in the past."""
        if value and value < date.today():
            raise serializers.ValidationError("Expiry date is in the past.")
        return value


class SetMedicineStockSerializer(serializers.Serializer):
    """Request body for setting a medicine's stock to an exact quantity, with an optional reason."""

    quantity = serializers.IntegerField(min_value=0)
    reason = serializers.CharField(max_length=200, required=False, allow_blank=True, default="")


# ---- Stock ledger ----------------------------------------------------------
class StockTransactionSerializer(serializers.ModelSerializer):
    """A stock movement (in / out / adjustment / write-off) for the audit ledger."""

    medicine_name = serializers.CharField(source="medicine.name", read_only=True)
    branch_name = serializers.SerializerMethodField()

    class Meta:
        model = StockTransaction
        fields = [
            "id", "medicine", "medicine_name", "batch", "transaction_type",
            "quantity", "reason", "performed_by", "created_at", "branch_name",
        ]
        read_only_fields = ["id", "performed_by", "created_at"]

    def get_branch_name(self, obj):
        """Branch name taken from the transaction's batch (or None)."""
        return obj.batch.branch.name if obj.batch_id and obj.batch.branch_id else None


# ---- Dispensing ------------------------------------------------------------
class PharmacyDispenseSerializer(serializers.ModelSerializer):
    """A pharmacy dispense record with prescription, patient and invoice display fields."""

    # Prescription / medicine
    medicine_name = serializers.CharField(source="prescription.medicine.name", read_only=True)
    medicine_category = serializers.CharField(source="prescription.medicine.category", read_only=True)
    dosage = serializers.CharField(source="prescription.dosage", read_only=True)

    # Patient
    patient = serializers.UUIDField(source="prescription.consultation.visit.patient_id", read_only=True)
    patient_name = serializers.CharField(source="prescription.consultation.visit.patient.full_name", read_only=True)
    patient_hospital_number = serializers.CharField(source="prescription.consultation.visit.patient.hospital_number", read_only=True)

    # Invoice / branch
    invoice_status = serializers.CharField(source="invoice.status", read_only=True)
    invoice_balance = serializers.DecimalField(source="invoice.balance", max_digits=10, decimal_places=2, read_only=True)
    branch_name = serializers.SerializerMethodField()

    class Meta:
        model = PharmacyDispense
        fields = [
            "id", "prescription", "medicine_name", "patient", "patient_name", "quantity_dispensed",
            "payment_method", "status", "invoice", "invoice_status", "invoice_balance",
            "batch", "dispensed_by", "dispensed_at", "completed_by", "completed_at", "branch_name",
            "patient_hospital_number", "medicine_category", "dosage",
        ]
        read_only_fields = [
            "id", "status", "invoice", "batch", "dispensed_by", "dispensed_at",
            "completed_by", "completed_at",
        ]

    def get_branch_name(self, obj):
        """Branch name from the prescription's visit."""
        visit = obj.prescription.consultation.visit
        return visit.branch.name if visit and visit.branch_id else None


class PrepareDispenseSerializer(serializers.Serializer):
    """Request body for Stage 1 of dispensing: prepare a prescription and raise its invoice."""

    prescription = serializers.UUIDField()
    quantity_dispensed = serializers.IntegerField(min_value=1)
    payment_method = serializers.ChoiceField(choices=["CASH", "MPESA", "CARD", "INSURANCE"])


# ===========================================================================
# 14. WALK-IN / OTC PHARMACY SALES (POS)
# ===========================================================================
class OTCSaleItemSerializer(serializers.ModelSerializer):
    """A line item on an OTC sale (read shape)."""

    medicine_name = serializers.CharField(source="medicine.name", read_only=True)
    medicine_unit = serializers.CharField(source="medicine.unit", read_only=True)

    class Meta:
        model = OTCSaleItem
        fields = ["id", "sale", "medicine", "medicine_name", "medicine_unit", "batch", "quantity", "unit_price", "subtotal"]
        read_only_fields = ["id", "sale", "batch", "unit_price", "subtotal"]


class OTCSaleItemInputSerializer(serializers.Serializer):
    """Nested-write shape used only inside OTCSaleCreateSerializer's cart payload."""

    medicine = serializers.PrimaryKeyRelatedField(queryset=Medicine.objects.all())
    quantity = serializers.IntegerField(min_value=1)

    # Optional: the cashier's agreed TOTAL for this line (e.g. 6 x APC sold for KES 100).
    # When omitted, the normal list price (unit_price x quantity) is used.
    line_amount = serializers.DecimalField(
        max_digits=10, decimal_places=2, min_value=Decimal("0"),
        required=False, allow_null=True,
    )


class OTCSaleSerializer(serializers.ModelSerializer):
    """An OTC sale with its line items and totals (read shape)."""

    items = OTCSaleItemSerializer(many=True, read_only=True)
    served_by_name = serializers.CharField(source="served_by.get_full_name", read_only=True)
    balance = serializers.DecimalField(max_digits=10, decimal_places=2, read_only=True)
    branch_name = serializers.CharField(source="branch.name", read_only=True, default=None)

    class Meta:
        model = OTCSale
        fields = [
            "id", "sale_number", "customer_name", "customer_phone", "items",
            "subtotal", "discount", "total_amount", "amount_paid", "balance",
            "payment_method", "reference_number", "served_by", "served_by_name",
            "qr_code", "sold_at", "amended_at", "branch", "branch_name",
        ]
        read_only_fields = [
            "id", "sale_number", "items", "subtotal", "total_amount", "served_by",
            "qr_code", "sold_at", "amended_at", "branch",
        ]


class OTCSaleCreateSerializer(serializers.Serializer):
    """
    Accepts a full POS cart in one shot: optional walk-in customer info,
    payment details, and a list of {medicine, quantity} line items. The view
    resolves stock (FEFO), computes totals, and creates OTCSale + OTCSaleItem
    rows inside a single transaction, mirroring PharmacyDispenseViewSet.
    """

    customer_name = serializers.CharField(required=False, allow_blank=True, default="")
    customer_phone = serializers.CharField(required=False, allow_blank=True, default="")
    discount = serializers.DecimalField(max_digits=10, decimal_places=2, required=False, default=0)
    payment_method = serializers.ChoiceField(choices=["CASH", "MPESA", "CARD", "INSURANCE"])
    reference_number = serializers.CharField(required=False, allow_blank=True, default="")
    amount_paid = serializers.DecimalField(max_digits=10, decimal_places=2)
    items = OTCSaleItemInputSerializer(many=True)

    def validate_items(self, value):
        """A sale must contain at least one item."""
        if not value:
            raise serializers.ValidationError("A sale must have at least one item.")
        return value


class OTCSaleAmendSerializer(OTCSaleCreateSerializer):
    """Same cart payload as a new sale, plus a mandatory reason for the correction."""

    reason = serializers.CharField(max_length=255)

    def validate_reason(self, value):
        """Reason must not be blank."""
        value = value.strip()
        if not value:
            raise serializers.ValidationError("A reason is required.")
        return value


# ===========================================================================
# 15. AUDIT LOG (read-only)
# ===========================================================================
class AuditLogSerializer(serializers.ModelSerializer):
    """Read-only view of an audit-trail entry."""

    user_name = serializers.CharField(source="user.get_full_name", read_only=True)

    class Meta:
        model = AuditLog
        fields = ["id", "user", "user_name", "action", "model_name", "object_id", "changes", "ip_address", "timestamp"]


# ===========================================================================
# 16. UNIFIED TRANSACTIONS REPORT
# ===========================================================================
class TransactionSerializer(serializers.Serializer):
    """
    Read-only, unified view over Payment (hospital billing) and OTCSale
    (walk-in pharmacy). Purely a reporting shape: it doesn't map to a
    model and nothing writes through it.
    """

    id = serializers.UUIDField()
    source = serializers.CharField()  # "HOSPITAL" | "OTC"
    reference_number = serializers.CharField()
    payer_name = serializers.CharField()
    amount = serializers.DecimalField(max_digits=10, decimal_places=2)
    method = serializers.CharField()
    served_by = serializers.CharField(allow_null=True)
    occurred_at = serializers.DateTimeField()


# ===========================================================================
# 17. BULK PAYMENTS
# ===========================================================================
class BulkPaymentLineSerializer(serializers.ModelSerializer):
    """One invoice's share of a bulk payment, with invoice and receipt display fields."""
 
    invoice_number = serializers.CharField(source="invoice.invoice_number", read_only=True)
    invoice_description = serializers.CharField(source="invoice.description", read_only=True)
    invoice_source_type = serializers.CharField(source="invoice.source_type", read_only=True)
    receipt_number = serializers.CharField(source="payment.receipt_number", read_only=True, default=None)
 
    class Meta:
        model = BulkPaymentLine
        fields = [
            "id", "invoice", "invoice_number", "invoice_description", "invoice_source_type",
            "payment", "receipt_number", "amount_applied", "discount_applied", "waiver_applied",
        ]
 
 
class BulkPaymentSerializer(serializers.ModelSerializer):
    """A bulk payment (combined receipt) with its per-invoice lines."""
 
    patient_name = serializers.CharField(source="patient.full_name", read_only=True)
    hospital_number = serializers.CharField(source="patient.hospital_number", read_only=True)
    cashier_name = serializers.CharField(source="cashier.get_full_name", read_only=True)
    branch_name = serializers.CharField(source="branch.name", read_only=True, default=None)
    lines = BulkPaymentLineSerializer(many=True, read_only=True)
    qr_code_url = serializers.SerializerMethodField()
 
    # Reference of the pre-approval the discount / waiver was taken from (None if none was used).
    # The edit screen uses it to lock the discount / waiver fields.
    approval_reference = serializers.CharField(source="approval.reference", read_only=True, default=None)
 
    class Meta:
        model = BulkPayment
        fields = [
            "id", "receipt_number", "patient", "patient_name", "hospital_number",
            "total_amount", "method", "reference_number", "cashier", "cashier_name",
            "paid_at", "lines", "branch", "branch_name", "qr_code_url",
            "original_total", "discount_amount", "waiver_amount", "adjustment_reason", "balance_remaining",
            "amended_at", "approval_reference",
        ]
        read_only_fields = ["id", "receipt_number", "cashier", "paid_at", "branch", "amended_at"]
 
    def get_qr_code_url(self, obj):
        """Absolute URL of the receipt QR code when a request is available, otherwise the relative URL (or None)."""
        request = self.context.get("request")
        if getattr(obj, "qr_code", None):
            if request:
                return request.build_absolute_uri(obj.qr_code.url)
            return obj.qr_code.url
        return None
 
 
class CreateBulkPaymentSerializer(serializers.Serializer):
    """
    Patient-search-first bulk payment.
 
    invoice_ids : the invoices the cashier selected from that patient's outstanding list.
    amount      : cash/M-Pesa/card actually received NOW. May be less than the total owed
                  (installment: the rest simply stays outstanding) or 0 when the whole
                  amount is being waived.
    discount    : a reduction agreed up front (owed 10,000, discount 4,000 -> pay 6,000).
    waiver      : balance the hospital forgives (owed 10,000, patient pays 2,000, waiver 8,000
                  -> settled completely).
 
    Discount, then payment, then waiver are applied oldest-invoice-first. Whatever is not
    covered by amount + discount + waiver stays as an open balance on those invoices.
    """
 
    patient = serializers.UUIDField()
    invoice_ids = serializers.ListField(child=serializers.UUIDField(), min_length=1)
 
    amount = serializers.DecimalField(max_digits=12, decimal_places=2, min_value=0, default=0)
    discount = serializers.DecimalField(max_digits=12, decimal_places=2, min_value=0, default=0)
    waiver = serializers.DecimalField(max_digits=12, decimal_places=2, min_value=0, default=0)
    adjustment_reason = serializers.CharField(required=False, allow_blank=True, default="", max_length=255)
 
    method = serializers.ChoiceField(choices=["CASH", "MPESA", "CARD", "INSURANCE"])
    reference_number = serializers.CharField(required=False, allow_blank=True, default="")
    apply_approvals = serializers.BooleanField(required=False, default=False)
 
    def validate(self, attrs):
        """Require at least one of amount/discount/waiver, and a reason whenever a discount or waiver is given."""
        amount, discount, waiver = attrs["amount"], attrs["discount"], attrs["waiver"]
 
        if amount + discount + waiver <= 0:
            raise serializers.ValidationError("Enter a payment amount, a discount, or a waiver.")
 
        if (discount > 0 or waiver > 0) and not attrs.get("adjustment_reason", "").strip():
            raise serializers.ValidationError({"adjustment_reason": "A reason is required for any discount or waiver."})
 
        return attrs
 
 
class AmendBulkPaymentSerializer(serializers.Serializer):
    """
    Body for POST /bulk-payments/{id}/amend/ (correcting a payment that was already processed).
 
    The invoices stay the same; only the money figures, method and reference change.
    `reason` (why the correction is being made) is mandatory and goes into the audit trail.
    `adjustment_reason` is the reason for the discount / waiver itself; the view keeps the
    original wording when the discount / waiver are unchanged and this is left blank.
    """
 
    amount = serializers.DecimalField(max_digits=12, decimal_places=2, min_value=0, default=0)
    discount = serializers.DecimalField(max_digits=12, decimal_places=2, min_value=0, default=0)
    waiver = serializers.DecimalField(max_digits=12, decimal_places=2, min_value=0, default=0)
    adjustment_reason = serializers.CharField(required=False, allow_blank=True, default="", max_length=255)
 
    method = serializers.ChoiceField(choices=["CASH", "MPESA", "CARD", "INSURANCE"])
    reference_number = serializers.CharField(required=False, allow_blank=True, default="")
    reason = serializers.CharField(max_length=255)
 
    def validate_reason(self, value):
        """The correction reason must not be blank."""
        value = value.strip()
        if not value:
            raise serializers.ValidationError("A reason is required.")
        return value
 
    def validate(self, attrs):
        """At least one of amount / discount / waiver must be greater than zero."""
        if attrs["amount"] + attrs["discount"] + attrs["waiver"] <= 0:
            raise serializers.ValidationError("Enter a payment amount, a discount, or a waiver.")
        return attrs


# ===========================================================================
# 18. BILL ADJUSTMENT APPROVALS (discounts / waivers)
# ===========================================================================
class BillAdjustmentApprovalSerializer(serializers.ModelSerializer):
    """Read-only view of a pre-approved discount / waiver, including how much is still usable."""

    patient_name = serializers.CharField(source="patient.full_name", read_only=True)
    hospital_number = serializers.CharField(source="patient.hospital_number", read_only=True)
    approved_by_name = serializers.CharField(source="approved_by.get_full_name", read_only=True, default=None)
    approved_by_role = serializers.CharField(source="approved_by.role", read_only=True, default=None)
    branch_name = serializers.CharField(source="branch.name", read_only=True, default=None)

    discount_remaining = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    waiver_remaining = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    is_usable = serializers.BooleanField(read_only=True)

    class Meta:
        model = BillAdjustmentApproval
        fields = [
            "id", "reference", "patient", "patient_name", "hospital_number",
            "branch", "branch_name", "approved_by", "approved_by_name", "approved_by_role",
            "discount_amount", "waiver_amount", "discount_used", "waiver_used",
            "discount_remaining", "waiver_remaining", "reason", "status", "is_usable",
            "expires_at", "created_at",
        ]
        read_only_fields = fields  # fully read-only; created via CreateBillAdjustmentSerializer


class CreateBillAdjustmentSerializer(serializers.Serializer):
    """Request body for approving a discount and/or waiver for a patient."""

    patient = serializers.UUIDField()
    discount = serializers.DecimalField(max_digits=12, decimal_places=2, min_value=0, default=0)
    waiver = serializers.DecimalField(max_digits=12, decimal_places=2, min_value=0, default=0)
    reason = serializers.CharField(max_length=255)

    def validate_reason(self, value):
        """Reason must not be blank."""
        value = value.strip()
        if not value:
            raise serializers.ValidationError("A reason is required.")
        return value

    def validate(self, attrs):
        """At least one of discount or waiver must be greater than zero."""
        if attrs["discount"] + attrs["waiver"] <= 0:
            raise serializers.ValidationError("Enter a discount amount, a waiver amount, or both.")
        return attrs


# ===========================================================================
# 19. PREVIOUS (PRE-GO-LIVE) CONSULTATION RECORDS
# ===========================================================================
class PreviousConsultationRecordSerializer(serializers.ModelSerializer):
    """Read-only view of a consultation carried over from the old system."""

    balance = serializers.DecimalField(max_digits=10, decimal_places=2, read_only=True)
    recorded_by_name = serializers.CharField(source="recorded_by.get_full_name", read_only=True, default=None)

    class Meta:
        model = PreviousConsultationRecord
        fields = [
            "id", "patient", "visit", "consultation_date", "department_name", "doctor_name",
            "reference_number", "complaint", "diagnosis", "treatment_summary",
            "total_billed", "total_paid", "balance", "follow_up_valid_until",
            "recorded_by_name", "created_at",
        ]
        read_only_fields = fields  # fully read-only; created via CarryoverInputSerializer


class CarryoverInputSerializer(serializers.Serializer):
    """Request body for registering a carry-over consultation from the previous records."""

    consultation_date = serializers.DateField()
    department_name = serializers.CharField(max_length=120, required=False, allow_blank=True, default="")
    doctor_name = serializers.CharField(max_length=150, required=False, allow_blank=True, default="")
    reference_number = serializers.CharField(max_length=60)

    complaint = serializers.CharField(required=False, allow_blank=True, default="")
    diagnosis = serializers.CharField(max_length=255, required=False, allow_blank=True, default="")
    treatment_summary = serializers.CharField(required=False, allow_blank=True, default="")

    total_billed = serializers.DecimalField(max_digits=10, decimal_places=2, min_value=Decimal("0"))
    total_paid = serializers.DecimalField(max_digits=10, decimal_places=2, min_value=Decimal("0"))
    follow_up_valid_until = serializers.DateField()

    def validate(self, attrs):
        """Sanity-check dates and amounts: no future consultation, follow-up window still valid, paid <= billed, and a complaint or diagnosis present."""
        from django.utils import timezone

        today = timezone.localdate()

        if attrs["consultation_date"] > today:
            raise serializers.ValidationError({"consultation_date": "Cannot be in the future."})

        if attrs["follow_up_valid_until"] < today:
            raise serializers.ValidationError({"follow_up_valid_until": "This follow-up window has already expired."})

        if attrs["follow_up_valid_until"] < attrs["consultation_date"]:
            raise serializers.ValidationError({"follow_up_valid_until": "Cannot be before the consultation date."})

        if attrs["total_paid"] > attrs["total_billed"]:
            raise serializers.ValidationError({"total_paid": "Paid cannot exceed billed."})

        if not attrs.get("diagnosis", "").strip() and not attrs.get("complaint", "").strip():
            raise serializers.ValidationError({"diagnosis": "Enter the complaint or the diagnosis."})

        return attrs