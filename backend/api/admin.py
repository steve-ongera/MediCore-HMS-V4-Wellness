# api/admin.py
#
# Django admin configuration for the hospital management system.
#
# DESIGN NOTES (read first)
#   1. Soft delete
#      Every BaseModel row is soft-deleted. The default manager (`objects`)
#      hides deleted rows, so the admin uses `all_objects` instead and adds an
#      "Active only / Deleted only / Active + deleted" filter. Deleting in the
#      admin calls `soft_delete()` (never a hard DELETE) and a "Restore"
#      action brings rows back. Inlines cannot delete rows for the same reason.
#
#   2. Read-only ledgers
#      Money and stock records (Invoice, Payment, BulkPayment, OTCSale,
#      StockTransaction, PharmacyDispense, ...) are VIEW-ONLY here. Their
#      totals, statuses and stock levels are maintained by the API views
#      (e.g. Invoice.recalculate_status, FEFO stock deduction). Editing them by
#      hand would silently desync the books. To make one editable, remove
#      `ReadOnlyMixin` from its class.
#
#   3. Auto-filled fields
#      `created_by`, `registered_by`, `recorded_by`, `updated_by` are filled
#      from the logged-in admin when a row is created here.
#
# Sections (same order as models.py):
#   0. Helpers & base classes     8.  Triage / vitals           
#   1. Accounts / RBAC            9.  ICD-10 + Consultation     
#   2. Hospital structure        10.  Prescriptions             
#   3. Patients                  11.  Laboratory                
#   4. Visits                    12.  Radiology                 
#   5. Billing                   13.  Pharmacy / inventory      
#   6. Queue management          14.  Walk-in / OTC sales       
#   7. (see Visits: carry-over)  15.  Bulk payments
#                                16.  Settings / approvals

import json
from datetime import timedelta

from django.contrib import admin, messages
from django.contrib.auth.admin import UserAdmin as DjangoUserAdmin
from django.db.models import Count, Q, Sum
from django.db.models.functions import Coalesce
from django.utils import timezone
from django.utils.html import format_html

from api.models import (
    Allergy,
    AuditLog,
    BillAdjustmentApproval,
    BillAdjustmentStatus,
    BulkPayment,
    BulkPaymentLine,
    Consultation,
    ConsultationDiagnosis,
    ConsultationProcedure,
    Department,
    ICD10Code,
    Invoice,
    LabOrder,
    LabResult,
    LabTestCatalog,
    Medicine,
    MedicineBatch,
    MedicalHistoryNote,
    ModuleSetting,
    OTCSale,
    OTCSaleAmendment,
    OTCSaleItem,
    Patient,
    Payment,
    PharmacyDispense,
    PreviousConsultationRecord,
    Prescription,
    QueueEntry,
    RadiologyOrder,
    RadiologyResult,
    RadiologyTestCatalog,
    StockTransaction,
    Supplier,
    User,
    Visit,
    VitalSigns,
)

# Site-wide branding
admin.site.site_header = "Medicore HMIS Administration"
admin.site.site_title = "Medicore HMIS Admin"
admin.site.index_title = "Hospital data management"


# ===========================================================================
# 0. HELPERS & BASE CLASSES
# ===========================================================================
GREY, BLUE, GREEN, AMBER, RED, PURPLE = (
    "#6b7280", "#2563eb", "#16a34a", "#d97706", "#dc2626", "#7c3aed",
)


def money(value):
    """Format a Decimal as 'KES 1,234.50' (dash when empty)."""
    return "—" if value is None else f"KES {value:,.2f}"


def badge(label, color):
    """Small coloured pill used for statuses in list views."""
    return format_html(
        '<span style="background:{};color:#fff;padding:2px 9px;border-radius:10px;'
        'font-size:11px;font-weight:600;white-space:nowrap;">{}</span>',
        color, label,
    )


def pretty_json(data):
    """Render a JSON field as an indented, read-only block."""
    if not data:
        return "—"
    return format_html(
        '<pre style="margin:0;white-space:pre-wrap;">{}</pre>',
        json.dumps(data, indent=2, default=str, sort_keys=True),
    )


class SoftDeleteFilter(admin.SimpleListFilter):
    """Sidebar filter: hide deleted rows by default, or show only / also deleted ones."""

    title = "record status"
    parameter_name = "record_status"

    def lookups(self, request, model_admin):
        return (("deleted", "Deleted only"), ("all", "Active + deleted"))

    def queryset(self, request, queryset):
        if self.value() == "deleted":
            return queryset.filter(is_deleted=True)
        if self.value() == "all":
            return queryset
        return queryset.filter(is_deleted=False)

    def choices(self, changelist):
        # Replace Django's generic "All" with an explicit default.
        yield {
            "selected": self.value() is None,
            "query_string": changelist.get_query_string(remove=[self.parameter_name]),
            "display": "Active only",
        }
        for lookup, title in self.lookup_choices:
            yield {
                "selected": self.value() == str(lookup),
                "query_string": changelist.get_query_string({self.parameter_name: lookup}),
                "display": title,
            }


class SoftDeleteAdmin(admin.ModelAdmin):
    """
    Base admin for every BaseModel subclass.
      - lists rows through `all_objects` (so deleted rows are reachable)
      - turns every delete into a soft delete
      - adds a "Restore" action and the record-status filter
    Subclasses that add actions should write: actions = [*SoftDeleteAdmin.actions, "my_action"]
    """

    actions = ["restore_selected"]
    list_per_page = 50
    save_on_top = True

    def get_queryset(self, request):
        qs = self.model.all_objects.all()
        ordering = self.get_ordering(request)
        return qs.order_by(*ordering) if ordering else qs

    def get_list_filter(self, request):
        return (*super().get_list_filter(request), SoftDeleteFilter)

    # -- soft delete instead of DELETE ------------------------------------
    def delete_model(self, request, obj):
        obj.soft_delete()

    def delete_queryset(self, request, queryset):
        for obj in queryset:
            obj.soft_delete()

    @admin.action(description="Restore selected (undo soft delete)", permissions=["change"])
    def restore_selected(self, request, queryset):
        restored = queryset.filter(is_deleted=True).update(is_deleted=False, deleted_at=None)
        self.message_user(request, f"Restored {restored} record(s).", messages.SUCCESS)


class ReadOnlyMixin:
    """Makes an admin (or inline) view-only: no add, edit or delete. Works for both."""

    def has_add_permission(self, request, obj=None):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


class BaseTabular(admin.TabularInline):
    """Default inline: no empty extra rows, no hard delete (keeps soft-delete integrity)."""

    extra = 0
    can_delete = False
    show_change_link = True


class ReadOnlyTabular(ReadOnlyMixin, BaseTabular):
    """View-only inline for related records that must only be created by the API."""


# ===========================================================================
# 1. ACCOUNTS / RBAC
# ===========================================================================
@admin.register(User)
class UserAdmin(DjangoUserAdmin):
    """Staff accounts: Django's user admin plus role, department and home branch."""

    list_display = (
        "username", "full_name", "role", "department", "branch",
        "is_active_staff", "is_active", "last_login",
    )
    list_filter = ("role", "is_active_staff", "is_active", "branch", "department", "is_staff", "is_superuser")
    search_fields = ("username", "first_name", "last_name", "email", "phone")
    ordering = ("username",)
    list_select_related = ("department", "branch")
    readonly_fields = ("password_changed_at", "last_login", "date_joined")
    actions = ["activate_staff", "deactivate_staff"]

    fieldsets = DjangoUserAdmin.fieldsets + (
        ("Hospital profile", {
            "fields": ("role", "phone", "department", "branch", "profile_photo", "is_active_staff", "password_changed_at"),
        }),
    )
    add_fieldsets = DjangoUserAdmin.add_fieldsets + (
        ("Personal info", {"fields": ("first_name", "last_name", "email")}),
        ("Hospital profile", {"fields": ("role", "phone", "department", "branch", "is_active_staff")}),
    )

    @admin.display(description="Name", ordering="first_name")
    def full_name(self, obj):
        return obj.get_full_name() or "—"

    @admin.action(description="Activate selected staff")
    def activate_staff(self, request, queryset):
        n = queryset.update(is_active=True, is_active_staff=True)
        self.message_user(request, f"Activated {n} account(s).", messages.SUCCESS)

    @admin.action(description="Deactivate selected staff (blocks login)")
    def deactivate_staff(self, request, queryset):
        # Never let an admin lock themselves out.
        n = queryset.exclude(pk=request.user.pk).update(is_active=False, is_active_staff=False)
        self.message_user(request, f"Deactivated {n} account(s).", messages.WARNING)


@admin.register(AuditLog)
class AuditLogAdmin(ReadOnlyMixin, admin.ModelAdmin):
    """Immutable trail of who changed what. View-only by design."""

    list_display = ("timestamp", "user", "action_badge", "model_name", "object_id", "ip_address")
    list_filter = ("action", "model_name", "timestamp")
    search_fields = ("user__username", "model_name", "object_id", "ip_address")
    date_hierarchy = "timestamp"
    list_select_related = ("user",)
    list_per_page = 100
    fields = ("timestamp", "user", "action", "model_name", "object_id", "ip_address", "changes_display")
    readonly_fields = fields

    @admin.display(description="Action", ordering="action")
    def action_badge(self, obj):
        return badge(obj.get_action_display(), {"CREATE": GREEN, "UPDATE": BLUE, "DELETE": RED}.get(obj.action, GREY))

    @admin.display(description="Changes")
    def changes_display(self, obj):
        return pretty_json(obj.changes)


# ===========================================================================
# 2. HOSPITAL STRUCTURE
# ===========================================================================
@admin.register(Department)
class DepartmentAdmin(SoftDeleteAdmin):
    list_display = ("name", "branch", "fee", "head_of_department", "staff_count", "is_active")
    list_filter = ("is_active", "branch")
    list_editable = ("is_active",)
    search_fields = ("name", "description")
    autocomplete_fields = ("head_of_department",)
    list_select_related = ("branch", "head_of_department")

    def get_queryset(self, request):
        return super().get_queryset(request).annotate(_staff_count=Count("staff", distinct=True))

    @admin.display(description="Consultation fee", ordering="consultation_fee")
    def fee(self, obj):
        return money(obj.consultation_fee)

    @admin.display(description="Staff", ordering="_staff_count")
    def staff_count(self, obj):
        return obj._staff_count


# ===========================================================================
# 3. PATIENTS
# ===========================================================================
class AllergyInline(BaseTabular):
    model = Allergy
    fields = ("substance", "reaction", "severity")


class MedicalHistoryInline(BaseTabular):
    model = MedicalHistoryNote
    fields = ("condition", "diagnosed_date", "notes")


@admin.register(Patient)
class PatientAdmin(SoftDeleteAdmin):
    list_display = ("hospital_number", "full_name", "gender", "age_display", "phone", "national_id", "home_branch", "created_at")
    list_filter = ("gender", "home_branch", "created_at")
    search_fields = ("hospital_number", "full_name", "phone", "national_id", "guardian_phone", "next_of_kin_phone")
    date_hierarchy = "created_at"
    list_select_related = ("home_branch",)
    autocomplete_fields = ("created_by",)
    readonly_fields = ("hospital_number", "created_at", "updated_at")
    inlines = [AllergyInline, MedicalHistoryInline]
    fieldsets = (
        ("Identity", {"fields": ("hospital_number", "full_name", "gender", "dob", "national_id")}),
        ("Contact", {"fields": ("phone", "address")}),
        ("Guardian (minors)", {"classes": ("collapse",), "fields": ("guardian_name", "guardian_phone", "guardian_relationship")}),
        ("Next of kin", {"classes": ("collapse",), "fields": ("next_of_kin_name", "next_of_kin_phone", "next_of_kin_relationship")}),
        ("Registration", {"fields": ("home_branch", "created_by", "created_at", "updated_at")}),
        ("Soft delete", {"classes": ("collapse",), "fields": ("is_deleted", "deleted_at")}),
    )

    @admin.display(description="Age")
    def age_display(self, obj):
        return obj.age if obj.dob else "—"

    def save_model(self, request, obj, form, change):
        if not change and not obj.created_by_id:
            obj.created_by = request.user
        super().save_model(request, obj, form, change)


@admin.register(Allergy)
class AllergyAdmin(SoftDeleteAdmin):
    list_display = ("patient", "substance", "severity_badge", "reaction")
    list_filter = ("severity",)
    search_fields = ("patient__full_name", "patient__hospital_number", "substance")
    autocomplete_fields = ("patient",)
    list_select_related = ("patient",)

    @admin.display(description="Severity", ordering="severity")
    def severity_badge(self, obj):
        return badge(obj.get_severity_display(), {"MILD": GREEN, "MODERATE": AMBER, "SEVERE": RED}[obj.severity])


@admin.register(MedicalHistoryNote)
class MedicalHistoryNoteAdmin(SoftDeleteAdmin):
    list_display = ("patient", "condition", "diagnosed_date")
    search_fields = ("patient__full_name", "patient__hospital_number", "condition")
    autocomplete_fields = ("patient",)
    list_select_related = ("patient",)


# ===========================================================================
# 4. VISITS
# ===========================================================================
VISIT_STATUS_COLORS = {
    "REGISTERED": GREY, "AWAITING_PAYMENT": AMBER, "IN_QUEUE": BLUE,
    "IN_CONSULTATION": PURPLE, "COMPLETED": GREEN, "CANCELLED": RED,
}


class VitalSignsInline(admin.StackedInline):
    model = VitalSigns
    extra = 0
    max_num = 1
    can_delete = False
    autocomplete_fields = ("recorded_by",)
    readonly_fields = ("bmi", "recorded_at")


class VisitQueueInline(ReadOnlyTabular):
    model = QueueEntry
    fields = ("queue_type", "status", "priority", "assigned_to", "called_at", "completed_at")
    readonly_fields = fields


class VisitInvoiceInline(ReadOnlyTabular):
    model = Invoice
    fields = ("invoice_number", "source_type", "amount", "amount_paid", "status")
    readonly_fields = fields


@admin.register(Visit)
class VisitAdmin(SoftDeleteAdmin):
    list_display = (
        "visit_number", "patient", "department", "doctor", "status_badge",
        "consultation_type", "fee", "branch", "is_follow_up", "is_carryover", "visit_date",
    )
    list_filter = ("status", "consultation_type", "branch", "department", "is_follow_up", "is_carryover", "visit_date")
    search_fields = ("visit_number", "patient__full_name", "patient__hospital_number", "patient__phone")
    date_hierarchy = "visit_date"
    list_select_related = ("patient", "department", "doctor", "branch")
    autocomplete_fields = ("patient", "department", "doctor", "registered_by", "follow_up_of")
    readonly_fields = ("visit_number", "visit_date", "created_at", "updated_at")
    inlines = [VitalSignsInline, VisitQueueInline, VisitInvoiceInline]
    fieldsets = (
        ("Visit", {"fields": ("visit_number", "patient", "department", "doctor", "consultation_type", "branch", "status", "visit_date")}),
        ("Billing", {"fields": ("consultation_fee", "is_follow_up", "follow_up_of", "is_carryover")}),
        ("Registration", {"fields": ("registered_by", "created_at", "updated_at")}),
        ("Soft delete", {"classes": ("collapse",), "fields": ("is_deleted", "deleted_at")}),
    )

    @admin.display(description="Status", ordering="status")
    def status_badge(self, obj):
        return badge(obj.get_status_display(), VISIT_STATUS_COLORS.get(obj.status, GREY))

    @admin.display(description="Fee", ordering="consultation_fee")
    def fee(self, obj):
        return money(obj.consultation_fee)

    def save_model(self, request, obj, form, change):
        if not change and not obj.registered_by_id:
            obj.registered_by = request.user
        super().save_model(request, obj, form, change)


@admin.register(PreviousConsultationRecord)
class PreviousConsultationRecordAdmin(SoftDeleteAdmin):
    """Consultations carried over from the pre-go-live system (billing balance + free follow-up window)."""

    list_display = ("patient", "consultation_date", "reference_number", "doctor_name", "billed", "paid", "balance_display", "follow_up_valid_until", "branch")
    list_filter = ("branch", "consultation_date", "follow_up_valid_until")
    search_fields = ("patient__full_name", "patient__hospital_number", "reference_number", "doctor_name", "diagnosis")
    date_hierarchy = "consultation_date"
    list_select_related = ("patient", "branch")
    autocomplete_fields = ("patient", "visit", "recorded_by")

    @admin.display(description="Billed", ordering="total_billed")
    def billed(self, obj):
        return money(obj.total_billed)

    @admin.display(description="Paid", ordering="total_paid")
    def paid(self, obj):
        return money(obj.total_paid)

    @admin.display(description="Balance")
    def balance_display(self, obj):
        return badge(money(obj.balance), RED if obj.balance > 0 else GREEN)

    def save_model(self, request, obj, form, change):
        if not change and not obj.recorded_by_id:
            obj.recorded_by = request.user
        super().save_model(request, obj, form, change)


# ===========================================================================
# 5. BILLING  (view-only ledgers — see design note 2)
# ===========================================================================
INVOICE_STATUS_COLORS = {"UNPAID": RED, "PARTIAL": AMBER, "PAID": GREEN, "CANCELLED": GREY}


class InvoicePaymentInline(ReadOnlyTabular):
    model = Payment
    fields = ("receipt_number", "amount", "method", "reference_number", "cashier", "paid_at")
    readonly_fields = fields


@admin.register(Invoice)
class InvoiceAdmin(ReadOnlyMixin, SoftDeleteAdmin):
    list_display = ("invoice_number", "patient", "source_type", "total", "paid", "balance_display", "status_badge", "branch", "created_at")
    list_filter = ("status", "source_type", "branch", "created_at")
    search_fields = ("invoice_number", "description", "patient__full_name", "patient__hospital_number", "visit__visit_number")
    date_hierarchy = "created_at"
    list_select_related = ("patient", "branch", "visit")
    inlines = [InvoicePaymentInline]

    @admin.display(description="Amount", ordering="amount")
    def total(self, obj):
        return money(obj.amount)

    @admin.display(description="Paid", ordering="amount_paid")
    def paid(self, obj):
        return money(obj.amount_paid)

    @admin.display(description="Balance")
    def balance_display(self, obj):
        return money(obj.balance)

    @admin.display(description="Status", ordering="status")
    def status_badge(self, obj):
        return badge(obj.get_status_display(), INVOICE_STATUS_COLORS.get(obj.status, GREY))


@admin.register(Payment)
class PaymentAdmin(ReadOnlyMixin, SoftDeleteAdmin):
    list_display = ("receipt_number", "patient", "invoice", "amount_display", "method", "reference_number", "cashier", "branch", "paid_at")
    list_filter = ("method", "branch", "paid_at")
    search_fields = ("receipt_number", "reference_number", "invoice__invoice_number", "invoice__patient__full_name", "invoice__patient__hospital_number")
    date_hierarchy = "paid_at"
    list_select_related = ("invoice", "invoice__patient", "cashier", "branch")

    @admin.display(description="Patient", ordering="invoice__patient__full_name")
    def patient(self, obj):
        return obj.invoice.patient

    @admin.display(description="Amount", ordering="amount")
    def amount_display(self, obj):
        return money(obj.amount)


# ===========================================================================
# 6. QUEUE MANAGEMENT
# ===========================================================================
QUEUE_STATUS_COLORS = {
    "WAITING": AMBER, "WITH_NURSE": BLUE, "WAITING_DOCTOR": AMBER, "CONSULTING": PURPLE,
    "PAUSED": GREY, "LAB": BLUE, "RADIOLOGY": BLUE, "PHARMACY": BLUE,
    "COMPLETED": GREEN, "CANCELLED": RED,
}


@admin.register(QueueEntry)
class QueueEntryAdmin(SoftDeleteAdmin):
    list_display = ("patient", "visit", "queue_type", "status_badge", "priority", "assigned_to", "created_at", "called_at", "completed_at")
    list_filter = ("queue_type", "status", "created_at")
    search_fields = ("patient__full_name", "patient__hospital_number", "visit__visit_number")
    date_hierarchy = "created_at"
    list_select_related = ("patient", "visit", "assigned_to")
    autocomplete_fields = ("patient", "visit", "assigned_to")

    @admin.display(description="Status", ordering="status")
    def status_badge(self, obj):
        return badge(obj.get_status_display(), QUEUE_STATUS_COLORS.get(obj.status, GREY))


# ===========================================================================
# 8. TRIAGE / VITALS
# ===========================================================================
@admin.register(VitalSigns)
class VitalSignsAdmin(SoftDeleteAdmin):
    list_display = ("visit", "patient", "weight_kg", "height_cm", "bmi", "temperature_c", "blood_pressure", "pulse_bpm", "oxygen_saturation", "recorded_by", "recorded_at")
    list_filter = ("recorded_at",)
    search_fields = ("visit__visit_number", "visit__patient__full_name", "visit__patient__hospital_number")
    date_hierarchy = "recorded_at"
    list_select_related = ("visit", "visit__patient", "recorded_by")
    autocomplete_fields = ("visit", "recorded_by")
    readonly_fields = ("bmi", "recorded_at")

    @admin.display(description="Patient", ordering="visit__patient__full_name")
    def patient(self, obj):
        return obj.visit.patient

    @admin.display(description="BP (mmHg)")
    def blood_pressure(self, obj):
        if obj.bp_systolic and obj.bp_diastolic:
            return f"{obj.bp_systolic}/{obj.bp_diastolic}"
        return "—"


# ===========================================================================
# 9. ICD-10 + CONSULTATION
# ===========================================================================
@admin.register(ICD10Code)
class ICD10CodeAdmin(admin.ModelAdmin):
    list_display = ("code", "description", "category")
    search_fields = ("code", "description", "category")
    list_per_page = 100

    def get_readonly_fields(self, request, obj=None):
        # `code` is the primary key — editable on create, locked afterwards.
        return ("code",) if obj else ()


CONSULTATION_STATUS_COLORS = {"IN_PROGRESS": BLUE, "PAUSED": AMBER, "COMPLETED": GREEN}


class ConsultationDiagnosisInline(admin.TabularInline):
    model = ConsultationDiagnosis
    extra = 0
    fields = ("icd10_code", "is_primary", "notes", "is_coding_verified", "coding_verified_by", "coding_verified_at")
    readonly_fields = ("is_coding_verified", "coding_verified_by", "coding_verified_at")
    autocomplete_fields = ("icd10_code",)


class ConsultationProcedureInline(ReadOnlyTabular):
    model = ConsultationProcedure
    fields = ("description", "amount", "performed_by", "invoice", "performed_at")
    readonly_fields = fields


class ConsultationPrescriptionInline(ReadOnlyTabular):
    model = Prescription
    fields = ("medicine", "dosage", "frequency", "duration", "quantity", "is_dispensed", "is_unavailable")
    readonly_fields = fields


class ConsultationLabOrderInline(ReadOnlyTabular):
    model = LabOrder
    fields = ("test", "status", "is_paid", "invoice", "ordered_at")
    readonly_fields = fields


class ConsultationRadiologyOrderInline(ReadOnlyTabular):
    model = RadiologyOrder
    fields = ("test", "status", "is_paid", "invoice", "ordered_at")
    readonly_fields = fields


@admin.register(Consultation)
class ConsultationAdmin(SoftDeleteAdmin):
    list_display = ("visit", "patient", "doctor", "status_badge", "follow_up_days", "follow_up_valid_until", "follow_up_active", "started_at", "completed_at")
    list_filter = ("status", "doctor", "started_at", "follow_up_valid_until")
    search_fields = (
        "visit__visit_number", "visit__patient__full_name", "visit__patient__hospital_number",
        "doctor__username", "doctor__first_name", "doctor__last_name",
    )
    date_hierarchy = "started_at"
    list_select_related = ("visit", "visit__patient", "doctor")
    autocomplete_fields = ("visit", "doctor")
    readonly_fields = ("started_at", "completed_at", "created_at", "updated_at")
    inlines = [
        ConsultationDiagnosisInline, ConsultationProcedureInline, ConsultationPrescriptionInline,
        ConsultationLabOrderInline, ConsultationRadiologyOrderInline,
    ]
    fieldsets = (
        ("Encounter", {"fields": ("visit", "doctor", "status", "pause_reason", "pause_notes")}),
        ("Clinical notes", {"fields": ("chief_complaint", "history_of_present_illness", "physical_examination", "treatment_plan", "clinical_notes")}),
        ("Free follow-up window", {"fields": ("follow_up_days", "follow_up_valid_until")}),
        ("Timing", {"fields": ("started_at", "completed_at", "created_at", "updated_at")}),
        ("Soft delete", {"classes": ("collapse",), "fields": ("is_deleted", "deleted_at")}),
    )

    @admin.display(description="Patient", ordering="visit__patient__full_name")
    def patient(self, obj):
        return obj.visit.patient

    @admin.display(description="Status", ordering="status")
    def status_badge(self, obj):
        return badge(obj.get_status_display(), CONSULTATION_STATUS_COLORS.get(obj.status, GREY))

    @admin.display(description="Follow-up active?", boolean=True)
    def follow_up_active(self, obj):
        return bool(obj.follow_up_valid_until and obj.follow_up_valid_until >= timezone.localdate())


@admin.register(ConsultationProcedure)
class ConsultationProcedureAdmin(ReadOnlyMixin, SoftDeleteAdmin):
    """Billed the moment it's recorded, so view-only here (amount is tied to an invoice)."""

    list_display = ("description", "consultation", "amount_display", "performed_by", "invoice", "performed_at")
    list_filter = ("performed_at",)
    search_fields = ("description", "consultation__visit__visit_number", "consultation__visit__patient__full_name")
    date_hierarchy = "performed_at"
    list_select_related = ("consultation", "consultation__visit", "performed_by", "invoice")

    @admin.display(description="Amount", ordering="amount")
    def amount_display(self, obj):
        return money(obj.amount)


@admin.register(ConsultationDiagnosis)
class ConsultationDiagnosisAdmin(admin.ModelAdmin):
    """HIM coding-review worklist: filter by unverified and bulk-verify."""

    list_display = ("consultation", "patient", "icd10_code", "is_primary", "is_coding_verified", "coding_verified_by", "coding_verified_at")
    list_filter = ("is_coding_verified", "is_primary", "coding_verified_at")
    search_fields = (
        "icd10_code__code", "icd10_code__description",
        "consultation__visit__visit_number", "consultation__visit__patient__full_name",
    )
    list_select_related = ("consultation", "consultation__visit", "consultation__visit__patient", "icd10_code", "coding_verified_by")
    autocomplete_fields = ("consultation", "icd10_code", "coding_verified_by")
    readonly_fields = ("coding_verified_by", "coding_verified_at")
    actions = ["mark_coding_verified"]

    @admin.display(description="Patient", ordering="consultation__visit__patient__full_name")
    def patient(self, obj):
        return obj.consultation.visit.patient

    @admin.action(description="Mark selected diagnoses as coding-verified")
    def mark_coding_verified(self, request, queryset):
        n = queryset.filter(is_coding_verified=False).update(
            is_coding_verified=True, coding_verified_by=request.user, coding_verified_at=timezone.now(),
        )
        self.message_user(request, f"Verified {n} diagnosis coding(s).", messages.SUCCESS)


# ===========================================================================
# 10. PRESCRIPTIONS
# ===========================================================================
@admin.register(Prescription)
class PrescriptionAdmin(SoftDeleteAdmin):
    list_display = ("medicine", "patient", "dosage", "frequency", "duration", "quantity", "is_dispensed", "is_unavailable", "created_at")
    list_filter = ("is_dispensed", "is_unavailable", "created_at")
    search_fields = (
        "medicine__name", "medicine__generic_name",
        "consultation__visit__visit_number", "consultation__visit__patient__full_name", "consultation__visit__patient__hospital_number",
    )
    date_hierarchy = "created_at"
    list_select_related = ("medicine", "consultation", "consultation__visit", "consultation__visit__patient")
    autocomplete_fields = ("consultation", "medicine")
    readonly_fields = ("unavailable_by", "unavailable_at")

    @admin.display(description="Patient", ordering="consultation__visit__patient__full_name")
    def patient(self, obj):
        return obj.consultation.visit.patient


# ===========================================================================
# 11. LABORATORY
# ===========================================================================
ORDER_STATUS_COLORS = {
    "ORDERED": AMBER, "COLLECTED": BLUE, "PROCESSING": PURPLE, "COMPLETED": GREEN, "CANCELLED": RED,
    "PENDING": AMBER, "PAID": BLUE, "DONE": PURPLE, "REPORTED": GREEN,
}


class LabResultInline(admin.StackedInline):
    model = LabResult
    extra = 0
    max_num = 1
    can_delete = False
    autocomplete_fields = ("technologist",)


@admin.register(LabTestCatalog)
class LabTestCatalogAdmin(SoftDeleteAdmin):
    list_display = ("code", "name", "price", "is_active")
    list_editable = ("price", "is_active")
    list_filter = ("is_active",)
    search_fields = ("code", "name")


@admin.register(LabOrder)
class LabOrderAdmin(SoftDeleteAdmin):
    """Technologists may update the status/result here; ordering and billing stay API-driven."""

    list_display = ("test", "patient", "status_badge", "is_paid", "invoice", "ordered_by", "ordered_at")
    list_filter = ("status", "is_paid", "test", "ordered_at")
    search_fields = ("test__name", "test__code", "consultation__visit__visit_number", "consultation__visit__patient__full_name", "consultation__visit__patient__hospital_number")
    date_hierarchy = "ordered_at"
    list_select_related = ("test", "consultation", "consultation__visit", "consultation__visit__patient", "invoice", "ordered_by")
    readonly_fields = ("consultation", "test", "is_paid", "invoice", "ordered_by", "ordered_at")
    inlines = [LabResultInline]

    def has_add_permission(self, request):
        return False  # orders are raised from a consultation

    @admin.display(description="Patient", ordering="consultation__visit__patient__full_name")
    def patient(self, obj):
        return obj.consultation.visit.patient

    @admin.display(description="Status", ordering="status")
    def status_badge(self, obj):
        return badge(obj.get_status_display(), ORDER_STATUS_COLORS.get(obj.status, GREY))


@admin.register(LabResult)
class LabResultAdmin(SoftDeleteAdmin):
    list_display = ("lab_order", "patient", "technologist", "has_file", "completed_at")
    list_filter = ("completed_at",)
    search_fields = ("lab_order__test__name", "lab_order__consultation__visit__patient__full_name", "lab_order__consultation__visit__patient__hospital_number")
    list_select_related = ("lab_order", "lab_order__test", "lab_order__consultation__visit__patient", "technologist")
    autocomplete_fields = ("technologist",)

    @admin.display(description="Patient")
    def patient(self, obj):
        return obj.lab_order.consultation.visit.patient

    @admin.display(description="File attached", boolean=True)
    def has_file(self, obj):
        return bool(obj.result_file)


# ===========================================================================
# 12. RADIOLOGY
# ===========================================================================
class RadiologyResultInline(admin.StackedInline):
    model = RadiologyResult
    extra = 0
    max_num = 1
    can_delete = False
    autocomplete_fields = ("radiologist",)


@admin.register(RadiologyTestCatalog)
class RadiologyTestCatalogAdmin(SoftDeleteAdmin):
    list_display = ("code", "name", "price", "is_active")
    list_editable = ("price", "is_active")
    list_filter = ("is_active",)
    search_fields = ("code", "name")


@admin.register(RadiologyOrder)
class RadiologyOrderAdmin(SoftDeleteAdmin):
    list_display = ("test", "patient", "status_badge", "is_paid", "invoice", "ordered_by", "ordered_at")
    list_filter = ("status", "is_paid", "test", "ordered_at")
    search_fields = ("test__name", "test__code", "consultation__visit__visit_number", "consultation__visit__patient__full_name", "consultation__visit__patient__hospital_number")
    date_hierarchy = "ordered_at"
    list_select_related = ("test", "consultation", "consultation__visit", "consultation__visit__patient", "invoice", "ordered_by")
    readonly_fields = ("consultation", "test", "is_paid", "invoice", "ordered_by", "ordered_at")
    inlines = [RadiologyResultInline]

    def has_add_permission(self, request):
        return False

    @admin.display(description="Patient", ordering="consultation__visit__patient__full_name")
    def patient(self, obj):
        return obj.consultation.visit.patient

    @admin.display(description="Status", ordering="status")
    def status_badge(self, obj):
        return badge(obj.get_status_display(), ORDER_STATUS_COLORS.get(obj.status, GREY))


@admin.register(RadiologyResult)
class RadiologyResultAdmin(SoftDeleteAdmin):
    list_display = ("radiology_order", "patient", "radiologist", "has_image", "has_report", "completed_at")
    list_filter = ("completed_at",)
    search_fields = ("radiology_order__test__name", "radiology_order__consultation__visit__patient__full_name", "radiology_order__consultation__visit__patient__hospital_number")
    list_select_related = ("radiology_order", "radiology_order__test", "radiology_order__consultation__visit__patient", "radiologist")
    autocomplete_fields = ("radiologist",)

    @admin.display(description="Patient")
    def patient(self, obj):
        return obj.radiology_order.consultation.visit.patient

    @admin.display(description="Image", boolean=True)
    def has_image(self, obj):
        return bool(obj.image_file)

    @admin.display(description="Report", boolean=True)
    def has_report(self, obj):
        return bool(obj.report_file)


# ===========================================================================
# 13. PHARMACY / INVENTORY
# ===========================================================================
class ExpiryFilter(admin.SimpleListFilter):
    """Batches still on the shelf, grouped by how close they are to expiry."""

    title = "expiry (batches with stock)"
    parameter_name = "expiry"

    def lookups(self, request, model_admin):
        return (("expired", "Expired"), ("30", "Expires within 30 days"), ("90", "Expires within 90 days"))

    def queryset(self, request, queryset):
        today = timezone.localdate()
        in_stock = queryset.filter(quantity_remaining__gt=0)
        if self.value() == "expired":
            return in_stock.filter(expiry_date__lt=today)
        if self.value() in ("30", "90"):
            return in_stock.filter(expiry_date__gte=today, expiry_date__lte=today + timedelta(days=int(self.value())))
        return queryset


class LowStockFilter(admin.SimpleListFilter):
    """Medicines at or below their reorder level (uses the annotated `_stock`)."""

    title = "stock level"
    parameter_name = "stock"

    def lookups(self, request, model_admin):
        return (("low", "Low stock (≤ reorder level)"), ("out", "Out of stock"))

    def queryset(self, request, queryset):
        from django.db.models import F
        if self.value() == "low":
            return queryset.filter(_stock__lte=F("reorder_level"))
        if self.value() == "out":
            return queryset.filter(_stock=0)
        return queryset


class MedicineBatchInline(ReadOnlyTabular):
    model = MedicineBatch
    fields = ("batch_number", "branch", "supplier", "quantity_remaining", "expiry_date")
    readonly_fields = fields


@admin.register(Supplier)
class SupplierAdmin(SoftDeleteAdmin):
    list_display = ("name", "phone", "email", "address")
    search_fields = ("name", "phone", "email")


@admin.register(Medicine)
class MedicineAdmin(SoftDeleteAdmin):
    list_display = ("name", "generic_name", "category", "unit", "price", "insurance", "stock", "stock_badge", "reorder_level", "is_visible")
    list_filter = ("category", "is_visible", LowStockFilter)
    list_editable = ("reorder_level", "is_visible")
    search_fields = ("name", "generic_name", "category")
    inlines = [MedicineBatchInline]
    fieldsets = (
        ("Medicine", {"fields": ("name", "generic_name", "category", "unit", "is_visible")}),
        ("Pricing", {"fields": ("unit_price", "insurance_price")}),
        ("Stock control", {"fields": ("reorder_level",), "description": "Stock itself comes from batches — receive stock via Medicine batches."}),
        ("Soft delete", {"classes": ("collapse",), "fields": ("is_deleted", "deleted_at")}),
    )

    def get_queryset(self, request):
        # Total stock across non-deleted batches, computed in SQL (avoids one query per row).
        return super().get_queryset(request).annotate(
            _stock=Coalesce(Sum("batches__quantity_remaining", filter=Q(batches__is_deleted=False)), 0)
        )

    @admin.display(description="Unit price", ordering="unit_price")
    def price(self, obj):
        return money(obj.unit_price)

    @admin.display(description="Insurance price", ordering="insurance_price")
    def insurance(self, obj):
        return money(obj.insurance_price)

    @admin.display(description="In stock", ordering="_stock")
    def stock(self, obj):
        return obj._stock

    @admin.display(description="Level")
    def stock_badge(self, obj):
        if obj._stock == 0:
            return badge("Out", RED)
        if obj._stock <= obj.reorder_level:
            return badge("Low", AMBER)
        return badge("OK", GREEN)


@admin.register(MedicineBatch)
class MedicineBatchAdmin(SoftDeleteAdmin):
    """
    Receive a new batch here (set both quantities). After creation the quantities
    lock: stock changes must go through the stock ledger so it stays auditable.
    """

    list_display = ("medicine", "batch_number", "branch", "supplier", "quantity_received", "quantity_remaining", "expiry_date", "expiry_badge", "received_date")
    list_filter = (ExpiryFilter, "branch", "supplier")
    search_fields = ("medicine__name", "medicine__generic_name", "batch_number", "supplier__name")
    date_hierarchy = "expiry_date"
    list_select_related = ("medicine", "branch", "supplier")
    autocomplete_fields = ("medicine", "supplier")

    def get_readonly_fields(self, request, obj=None):
        return ("quantity_received", "quantity_remaining", "received_date") if obj else ("received_date",)

    @admin.display(description="Expiry", ordering="expiry_date")
    def expiry_badge(self, obj):
        if obj.quantity_remaining == 0:
            return badge("Empty", GREY)
        today = timezone.localdate()
        if obj.expiry_date < today:
            return badge("Expired", RED)
        if obj.expiry_date <= today + timedelta(days=90):
            return badge("Expiring soon", AMBER)
        return badge("OK", GREEN)


@admin.register(StockTransaction)
class StockTransactionAdmin(ReadOnlyMixin, SoftDeleteAdmin):
    """Audit ledger of every stock movement. View-only."""

    list_display = ("created_at", "medicine", "batch", "type_badge", "quantity", "reason", "performed_by")
    list_filter = ("transaction_type", "created_at")
    search_fields = ("medicine__name", "batch__batch_number", "reason", "performed_by__username")
    date_hierarchy = "created_at"
    list_select_related = ("medicine", "batch", "performed_by")

    @admin.display(description="Type", ordering="transaction_type")
    def type_badge(self, obj):
        colors = {"STOCK_IN": GREEN, "STOCK_OUT": BLUE, "ADJUSTMENT": AMBER, "EXPIRED": RED}
        return badge(obj.get_transaction_type_display(), colors.get(obj.transaction_type, GREY))


@admin.register(PharmacyDispense)
class PharmacyDispenseAdmin(ReadOnlyMixin, SoftDeleteAdmin):
    """Two-stage dispensing (prepared → paid & stock deducted). View-only."""

    list_display = ("prescription", "patient", "medicine", "quantity_dispensed", "status_badge", "payment_method", "invoice", "batch", "dispensed_by", "dispensed_at")
    list_filter = ("status", "payment_method", "dispensed_at")
    search_fields = (
        "prescription__medicine__name", "invoice__invoice_number", "batch__batch_number",
        "prescription__consultation__visit__patient__full_name", "prescription__consultation__visit__patient__hospital_number",
    )
    date_hierarchy = "dispensed_at"
    list_select_related = ("prescription", "prescription__medicine", "prescription__consultation__visit__patient", "invoice", "batch", "dispensed_by")

    @admin.display(description="Patient")
    def patient(self, obj):
        return obj.prescription.consultation.visit.patient

    @admin.display(description="Medicine", ordering="prescription__medicine__name")
    def medicine(self, obj):
        return obj.prescription.medicine

    @admin.display(description="Status", ordering="status")
    def status_badge(self, obj):
        colors = {"PENDING_PAYMENT": AMBER, "COMPLETED": GREEN, "CANCELLED": RED}
        return badge(obj.get_status_display(), colors.get(obj.status, GREY))


# ===========================================================================
# 14. WALK-IN / OTC SALES  (view-only — stock + money are API-managed)
# ===========================================================================
class OTCSaleItemInline(ReadOnlyTabular):
    model = OTCSaleItem
    fields = ("medicine", "batch", "quantity", "unit_price", "subtotal")
    readonly_fields = fields


class OTCSaleAmendmentInline(ReadOnlyTabular):
    model = OTCSaleAmendment
    fields = ("created_at", "amended_by", "reason")
    readonly_fields = fields


@admin.register(OTCSale)
class OTCSaleAdmin(ReadOnlyMixin, SoftDeleteAdmin):
    list_display = ("sale_number", "customer_name", "customer_phone", "total", "paid", "payment_method", "branch", "served_by", "sold_at", "was_amended")
    list_filter = ("payment_method", "branch", "sold_at")
    search_fields = ("sale_number", "customer_name", "customer_phone", "reference_number", "served_by__username")
    date_hierarchy = "sold_at"
    list_select_related = ("branch", "served_by")
    inlines = [OTCSaleItemInline, OTCSaleAmendmentInline]

    @admin.display(description="Total", ordering="total_amount")
    def total(self, obj):
        return money(obj.total_amount)

    @admin.display(description="Paid", ordering="amount_paid")
    def paid(self, obj):
        return money(obj.amount_paid)

    @admin.display(description="Amended", boolean=True)
    def was_amended(self, obj):
        return obj.amended_at is not None


@admin.register(OTCSaleAmendment)
class OTCSaleAmendmentAdmin(ReadOnlyMixin, SoftDeleteAdmin):
    list_display = ("sale", "amended_by", "reason", "created_at")
    list_filter = ("created_at",)
    search_fields = ("sale__sale_number", "reason", "amended_by__username")
    date_hierarchy = "created_at"
    list_select_related = ("sale", "amended_by")
    fields = ("sale", "amended_by", "reason", "created_at", "before_display", "after_display")
    readonly_fields = fields

    @admin.display(description="Before")
    def before_display(self, obj):
        return pretty_json(obj.before)

    @admin.display(description="After")
    def after_display(self, obj):
        return pretty_json(obj.after)


# ===========================================================================
# 15. BULK PAYMENTS  (view-only)
# ===========================================================================
class BulkPaymentLineInline(ReadOnlyTabular):
    model = BulkPaymentLine
    fields = ("invoice", "payment", "amount_applied", "discount_applied", "waiver_applied")
    readonly_fields = fields


@admin.register(BulkPayment)
class BulkPaymentAdmin(ReadOnlyMixin, SoftDeleteAdmin):
    list_display = ("receipt_number", "patient", "received", "original", "discount", "waiver", "remaining", "method", "branch", "cashier", "paid_at")
    list_filter = ("method", "branch", "paid_at")
    search_fields = ("receipt_number", "reference_number", "patient__full_name", "patient__hospital_number", "adjustment_reason")
    date_hierarchy = "paid_at"
    list_select_related = ("patient", "branch", "cashier")
    inlines = [BulkPaymentLineInline]

    @admin.display(description="Received", ordering="total_amount")
    def received(self, obj):
        return money(obj.total_amount)

    @admin.display(description="Owed before", ordering="original_total")
    def original(self, obj):
        return money(obj.original_total)

    @admin.display(description="Discount", ordering="discount_amount")
    def discount(self, obj):
        return money(obj.discount_amount)

    @admin.display(description="Waiver", ordering="waiver_amount")
    def waiver(self, obj):
        return money(obj.waiver_amount)

    @admin.display(description="Still owed", ordering="balance_remaining")
    def remaining(self, obj):
        return badge(money(obj.balance_remaining), AMBER if obj.balance_remaining > 0 else GREEN)


@admin.register(BulkPaymentLine)
class BulkPaymentLineAdmin(ReadOnlyMixin, SoftDeleteAdmin):
    list_display = ("bulk_payment", "invoice", "payment", "amount_applied", "discount_applied", "waiver_applied")
    search_fields = ("bulk_payment__receipt_number", "invoice__invoice_number", "payment__receipt_number")
    list_select_related = ("bulk_payment", "invoice", "payment")


# ===========================================================================
# 16. SETTINGS / APPROVALS
# ===========================================================================
@admin.register(ModuleSetting)
class ModuleSettingAdmin(admin.ModelAdmin):
    """Feature switches. A missing row means 'enabled'; branch empty = group-wide default."""

    list_display = ("module_key", "scope", "is_enabled", "updated_by", "updated_at")
    list_editable = ("is_enabled",)
    list_filter = ("is_enabled", "branch", "module_key")
    search_fields = ("module_key",)
    list_select_related = ("branch", "updated_by")
    readonly_fields = ("updated_by", "updated_at")

    @admin.display(description="Scope", ordering="branch")
    def scope(self, obj):
        return obj.branch or badge("Group-wide", PURPLE)

    def save_model(self, request, obj, form, change):
        obj.updated_by = request.user
        super().save_model(request, obj, form, change)


@admin.register(BillAdjustmentApproval)
class BillAdjustmentApprovalAdmin(ReadOnlyMixin, SoftDeleteAdmin):
    """
    Pre-approved discounts / waivers. View-only: amounts are consumed by the
    Bulk Payment flow. The only change allowed here is cancelling an approval.
    """

    list_display = ("reference", "patient", "branch", "discount_col", "waiver_col", "status_badge", "usable", "expires_at", "approved_by")
    list_filter = ("status", "branch", "expires_at")
    search_fields = ("reference", "patient__full_name", "patient__hospital_number", "reason")
    date_hierarchy = "created_at"
    list_select_related = ("patient", "branch", "approved_by")
    actions = [*SoftDeleteAdmin.actions, "cancel_approvals"]

    @admin.display(description="Discount (used / approved)")
    def discount_col(self, obj):
        return f"{money(obj.discount_used)} / {money(obj.discount_amount)}"

    @admin.display(description="Waiver (used / approved)")
    def waiver_col(self, obj):
        return f"{money(obj.waiver_used)} / {money(obj.waiver_amount)}"

    @admin.display(description="Status", ordering="status")
    def status_badge(self, obj):
        colors = {"ACTIVE": GREEN, "USED": GREY, "CANCELLED": RED}
        return badge(obj.get_status_display(), colors.get(obj.status, GREY))

    @admin.display(description="Usable now", boolean=True)
    def usable(self, obj):
        return obj.is_usable

    @admin.action(description="Cancel selected ACTIVE approvals", permissions=["view"])
    def cancel_approvals(self, request, queryset):
        n = queryset.filter(status=BillAdjustmentStatus.ACTIVE).update(
            status=BillAdjustmentStatus.CANCELLED, cancelled_by=request.user, cancelled_at=timezone.now(),
        )
        self.message_user(request, f"Cancelled {n} approval(s).", messages.WARNING)