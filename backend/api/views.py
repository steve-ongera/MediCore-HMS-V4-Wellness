# api/views.py
#
# DRF views / viewsets for the Medicore hospital management API.
#
# Sections (in order):
#    1. Imports
#    2. Role constants          - which roles may do what
#    3. Shared helpers          - invoice cancel / adjust helpers
#    4. BaseModelViewSet        - parent of almost every viewset
#    5. Auth                    - login, OTP, logout, me, change password
#    6. Users + Departments
#    7. Follow-up helpers       - free follow-up window logic
#    8. Patients                - patients, allergies, medical history
#    9. Visits
#   10. Billing                 - invoices, payments, unified payments feed
#   11. Queue
#   12. Triage                  - vitals
#   13. ICD-10
#   14. Consultation
#   15. Prescriptions + previous (carry-over) records
#   16. Laboratory
#   17. Radiology
#   18. Pharmacy / inventory    - suppliers, medicines, batches, stock, dispensing
#   19. Walk-in / OTC sales
#   20. Audit log + unified transactions
#   21. Dashboard & Reports
#   22. Bill adjustments        - discount / waiver approvals
#   23. Bulk payments + QR verification
#   24. IT support dashboard
#   25. Owner view              - revenue generated today, per staff member
#
# Conventions used throughout:
#   * `get_accessible_branch_ids(user)` returns None for GROUP_ADMIN / superuser
#     (can see every branch) or a list of branch ids the user may access.
#     Querysets are filtered with it so staff only see their own branch's data.
#   * Deletes are soft deletes (see BaseModel.soft_delete) - nothing clinical
#     or financial is ever hard-deleted.
#   * Imports are grouped at the top of the file (duplicates merged). A few
#     imported names are currently unused; they are kept on purpose.


# ===========================================================================
# 1. IMPORTS
# ===========================================================================

# ---- Standard library ------------------------------------------------------
import uuid
from datetime import date, timedelta
from decimal import Decimal

# ---- Django ----------------------------------------------------------------
from django.conf import settings
from django.contrib.auth import authenticate
from django.db import transaction
from django.db.models import Count, F, Q, Sum
from django.db.models.functions import Coalesce
from django.shortcuts import get_object_or_404
from django.utils import timezone

# ---- Django REST framework -------------------------------------------------
from rest_framework import generics, mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError
from rest_framework.permissions import AllowAny, BasePermission, IsAuthenticated, SAFE_METHODS
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.tokens import RefreshToken
from rest_framework_simplejwt.views import TokenRefreshView  # noqa: F401 (re-exported via urls)

# ---- Project: api app ------------------------------------------------------
from api.billing import settle_zero_invoice
from api.filters import (
    PatientFilter, VisitFilter, InvoiceFilter, PaymentFilter, QueueEntryFilter,
    LabOrderFilter, RadiologyOrderFilter, MedicineFilter, MedicineBatchFilter,
)
from api.middleware import set_current_user
from api.models import (
    User, Role, Department, Patient, Allergy, MedicalHistoryNote, Visit,
    VisitStatus, Invoice, InvoiceStatus, InvoiceSourceType, Payment,
    QueueEntry, QueueType, QueueStatus, VitalSigns, ICD10Code, BulkPaymentAmendment,
    Consultation, ConsultationStatus, ConsultationDiagnosis, ConsultationProcedure,
    Prescription, LabTestCatalog, LabOrder, LabOrderStatus, LabResult,
    RadiologyTestCatalog, RadiologyOrder, RadiologyOrderStatus, RadiologyResult,
    Supplier, Medicine, MedicineBatch, StockTransaction, StockTransactionType,
    PharmacyDispense, AuditLog, OTCSale, OTCSaleItem, BulkPayment, BulkPaymentLine,
    BillAdjustmentApproval, BillAdjustmentStatus, PreviousConsultationRecord,
)
from api.pagination import AllOrPaginated
from api.permissions import (
    HasRole, IsReceptionist, IsCashierOrAccountant, IsNurse, IsDoctor,
    IsLabTechnologist, IsRadiologist, IsPharmacist, ReadOnlyOrSuperAdmin,
    IsSuperAdmin, IsITSupportOrSuperAdmin,
)
from api.serializers import (
    UserSerializer, UserCreateSerializer, ChangePasswordSerializer, AdminResetPasswordSerializer,
    DepartmentSerializer, AmendBulkPaymentSerializer,
    PatientSerializer, PatientSearchResultSerializer, AllergySerializer, MedicalHistoryNoteSerializer,
    VisitSerializer, CarryoverInputSerializer, PreviousConsultationRecordSerializer,
    InvoiceSerializer, PaymentSerializer, QueueEntrySerializer, VitalSignsSerializer,
    ICD10CodeSerializer, QuickAddICD10Serializer,
    ConsultationSerializer, ConsultationHistorySerializer, ConsultationPauseSerializer,
    ConsultationCompleteSerializer, ConsultationDiagnosisSerializer,
    ConsultationProcedureSerializer, AddConsultationProcedureSerializer,
    PrescriptionSerializer,
    LabTestCatalogSerializer, LabOrderSerializer, LabResultSerializer, QuickAddLabTestSerializer,
    RadiologyTestCatalogSerializer, RadiologyOrderSerializer, RadiologyResultSerializer,
    SupplierSerializer, MedicineSerializer, MedicineAutocompleteSerializer, MedicineBatchSerializer,
    StockTransactionSerializer, QuickAddMedicineSerializer, SetMedicineStockSerializer,
    PharmacyDispenseSerializer, PrepareDispenseSerializer,
    OTCSaleSerializer, OTCSaleCreateSerializer,
    AuditLogSerializer, TransactionSerializer,
    CreateBulkPaymentSerializer, BulkPaymentLineSerializer, BulkPaymentSerializer,
    BillAdjustmentApprovalSerializer, CreateBillAdjustmentSerializer,
)
from api.utils import generate_qr_code

# ---- Project: other apps ---------------------------------------------------
from branches.mixins import BranchScopedViewSetMixin
from branches.models import Branch
from finance.permissions import RequiresOpenTill
from licensing.permissions import WithinPatientLimit, WithinUserLimit
from security.models import (
    AccountLockout, AuditEventType, LoginAttempt, LoginAttemptStatus, SecurityAuditLog,
)
from security.services import (
    record_failed_attempt, reset_lockout, create_and_send_otp, verify_otp,
    start_session, log_audit_event,
)
from security.utils import get_client_ip
from tickets.models import Ticket, TicketStatus


# ===========================================================================
# 2. ROLE CONSTANTS
# ===========================================================================
# Which roles may perform which actions. Used by the permission checks in the
# viewsets below.

# ---- Consultation & prescriptions -----------------------------------------
# Roles allowed to read a patient's full past consultation notes.
CONSULTATION_HISTORY_ROLES = (
    Role.DOCTOR, Role.NURSE, Role.SUPER_ADMIN, Role.GROUP_ADMIN,
    Role.HEALTH_RECORDS_OFFICER, Role.MEDICAL_RECORDS_OFFICER, Role.PHARMACIST,
)

# Roles allowed to edit the contents of a consultation, delete prescriptions,
# or mark a prescribed medicine as available / unavailable.
CONSULTATION_EDIT_ROLES = (Role.DOCTOR, Role.SUPER_ADMIN, Role.GROUP_ADMIN)
PRESCRIPTION_DELETE_ROLES = (Role.DOCTOR, Role.SUPER_ADMIN, Role.GROUP_ADMIN)
PRESCRIPTION_AVAILABILITY_ROLES = (Role.PHARMACIST, Role.DOCTOR, Role.SUPER_ADMIN, Role.GROUP_ADMIN)

# Roles allowed to change a prescription.
PRESCRIPTION_EDIT_ROLES = (Role.DOCTOR, Role.SUPER_ADMIN, Role.GROUP_ADMIN)

# Roles allowed to add a missing ICD-10 code to the catalogue.
ICD10_ADD_ROLES = (
    Role.DOCTOR, Role.NURSE, Role.SUPER_ADMIN, Role.GROUP_ADMIN,
    Role.HEALTH_RECORDS_OFFICER, Role.MEDICAL_RECORDS_OFFICER,
)

# ---- Laboratory & pharmacy -------------------------------------------------
# Roles allowed to add / edit lab tests in the lab catalogue.
LAB_CATALOG_EDIT_ROLES = (
    Role.DOCTOR, Role.NURSE, Role.LAB_TECHNOLOGIST, Role.SUPER_ADMIN, Role.GROUP_ADMIN,
)

# Roles allowed to edit medicine details (price, name, visibility).
MEDICINE_EDIT_ROLES = (
    Role.DOCTOR, Role.NURSE, Role.PHARMACIST, Role.SUPER_ADMIN, Role.GROUP_ADMIN,
)

# Roles that may correct ANY walk-in (OTC) sale at their branch, at any time.
# A CASHIER may only correct a sale they processed themselves, on the same day.
OTC_AMEND_ANY_ROLES = (Role.ACCOUNTANT, Role.SUPER_ADMIN, Role.GROUP_ADMIN)

# ---- Billing ---------------------------------------------------------------
# Roles allowed to see a patient's full billing summary from the consultation screen.
PATIENT_BILLING_ROLES = (
    Role.DOCTOR, Role.NURSE, Role.CASHIER, Role.ACCOUNTANT, Role.SUPER_ADMIN, Role.GROUP_ADMIN,
)

# Roles allowed to edit / delete / add invoices. Tighten this tuple if you want
# only e.g. accountants and admins to be able to do it.
INVOICE_ADJUST_ROLES = (
    Role.DOCTOR, Role.CASHIER, Role.ACCOUNTANT, Role.PHARMACIST, Role.SUPER_ADMIN, Role.GROUP_ADMIN,
)

# Roles that may take part in a discount / waiver at the till.
BULK_ADJUSTMENT_ROLES = (
    Role.CASHIER, Role.PHARMACIST, Role.ACCOUNTANT, Role.DOCTOR, Role.SUPER_ADMIN, Role.GROUP_ADMIN,
)

# Roles that may approve (create / cancel) a discount or waiver in advance.
ADJUSTMENT_APPROVER_ROLES = (
    Role.DOCTOR, Role.ACCOUNTANT, Role.SUPER_ADMIN, Role.GROUP_ADMIN, Role.DOCTOR,
)

# Roles that may grant a discount/waiver straight at the till WITHOUT a prior approval.
# Cashiers are deliberately NOT here: they can only apply what has been approved.
BULK_DIRECT_ADJUSTMENT_ROLES = (
    Role.ACCOUNTANT, Role.SUPER_ADMIN, Role.GROUP_ADMIN, Role.DOCTOR,
)


# ===========================================================================
# 3. SHARED HELPERS
# ===========================================================================
def cancel_invoice_for_removal(invoice):
    """
    Used when a billed item (procedure / lab / radiology order) is removed.
    Refuses if the patient has already paid something towards it, so money
    is never silently orphaned: a refund has to go through the refund flow.
    """
    if invoice is None:
        return

    if invoice.amount_paid > 0:
        raise ValidationError({
            "detail": (
                f"Invoice {invoice.invoice_number} already has KES {invoice.amount_paid} paid towards it. "
                "Refund the payment first, then remove this item."
            )
        })

    invoice.status = "CANCELLED"
    invoice.save(update_fields=["status"])


def adjust_order_invoice_amount(request, order):
    """
    A doctor / admin changes the billed amount of a lab or radiology order.
    The order's invoice is updated and the change is written to InvoiceAdjustment
    (who / when / why / old -> new). Never allowed below what has already been paid.
    """
    from api.models import InvoiceAdjustment

    if request.user.role not in CONSULTATION_EDIT_ROLES:
        raise PermissionDenied("Only a doctor or administrator can change a billed amount.")
    if not order.invoice_id:
        raise ValidationError({"detail": "This order has no invoice to adjust."})

    try:
        amount = Decimal(str(request.data.get("amount")))
    except Exception:
        raise ValidationError({"amount": "Enter a valid amount."})
    if amount <= 0:
        raise ValidationError({"amount": "Amount must be greater than 0."})

    reason = (request.data.get("reason") or "").strip() or "Amount edited from consultation"

    with transaction.atomic():
        # Lock the row so two people can't edit the same invoice at once.
        invoice = Invoice.objects.select_for_update().get(pk=order.invoice_id)

        if invoice.status == InvoiceStatus.CANCELLED:
            raise ValidationError({"detail": "This invoice has been cancelled and can't be edited."})
        if amount < invoice.amount_paid:
            raise ValidationError({"amount": (
                f"KES {invoice.amount_paid} has already been paid, so the amount can't be set lower "
                f"than that. Refund the payment first."
            )})

        old_amount = invoice.amount
        invoice.amount = amount
        invoice.save(update_fields=["amount"])
        invoice.recalculate_status()

        InvoiceAdjustment.objects.create(
            invoice=invoice, action="AMOUNT_CHANGED", performed_by=request.user, reason=reason,
            old_amount=old_amount, new_amount=amount,
            old_description=invoice.description, new_description=invoice.description,
        )

    return invoice


# ===========================================================================
# 4. BASE VIEWSET
# ===========================================================================
# Keeps the thread-local user in sync (for audit signals) and gives every
# subclass search + ordering + pagination + filtering for free.
class BaseModelViewSet(viewsets.ModelViewSet):
    """Parent of almost every viewset: authenticated by default, audit-aware, soft-delete only."""

    permission_classes = [IsAuthenticated]

    def initial(self, request, *args, **kwargs):
        """Run DRF's usual checks, then store the current user in thread-local storage for the audit-log signals."""
        super().initial(request, *args, **kwargs)
        set_current_user(request.user)

    def perform_destroy(self, instance):
        """Soft-delete instead of removing the row."""
        # Global soft-delete: never hard-delete clinical/financial records.
        instance.soft_delete()


# ===========================================================================
# 5. AUTH
# ===========================================================================
class LoginView(APIView):
    """
    POST /api/auth/login/  { username, password }
    Step 1 of login. On success:
      - if settings.DEBUG is True: bypasses OTP, returns tokens immediately (matches existing behavior).
      - otherwise: sends an OTP to the user's email and returns {"otp_required": true, "user_id": ...}
        without issuing tokens yet; tokens are only issued after /api/auth/verify-otp/.
    """

    permission_classes = []
    authentication_classes = []

    def post(self, request):
        username = request.data.get("username", "")
        password = request.data.get("password", "")

        user = authenticate(request, username=username, password=password)

        # Wrong credentials: record the failed attempt (may lock the account) and log it.
        if user is None:
            from api.models import User
            existing_user = User.objects.filter(username=username).first()
            lockout = record_failed_attempt(existing_user, request, reason=LoginAttemptStatus.FAILED_PASSWORD)
            log_audit_event(
                AuditEventType.FAILED_LOGIN, user=existing_user, request=request,
                description="Failed login — incorrect password.",
            )
            return Response(
                {"success": False, "errors": {"detail": "Invalid username or password."}},
                status=status.HTTP_401_UNAUTHORIZED,
            )

        # Correct credentials, but the account is locked from earlier failed attempts.
        lockout = AccountLockout.objects.filter(user=user).first()
        if lockout and lockout.is_locked:
            log_audit_event(
                AuditEventType.FAILED_LOGIN, user=user, request=request,
                description="Login blocked — account locked.",
            )
            return Response(
                {"success": False, "errors": {"detail": "This account is locked due to repeated failed login attempts. Contact your administrator."}},
                status=status.HTTP_403_FORBIDDEN,
            )

        # Successful password check clears any previous failed-attempt counter.
        reset_lockout(user)

        # Development mode: skip the OTP step and issue tokens straight away.
        if settings.DEBUG:
            refresh = RefreshToken.for_user(user)
            session = start_session(user, request, refresh_jti=str(refresh["jti"]))
            return Response({
                "success": True,
                "access": str(refresh.access_token),
                "refresh": str(refresh),
                "user": UserSerializer(user).data,
            })

        # Production: send an OTP; tokens are issued later by VerifyOTPView.
        create_and_send_otp(user, request)
        return Response({"success": True, "otp_required": True, "user_id": str(user.id)})


class VerifyOTPView(APIView):
    """POST /api/auth/verify-otp/  { user_id, code } — Step 2 of login. Issues tokens on success."""

    permission_classes = []
    authentication_classes = []

    def post(self, request):
        from api.models import User

        user_id = request.data.get("user_id")
        code = request.data.get("code", "")

        user = User.objects.filter(pk=user_id).first()
        if not user:
            return Response(
                {"success": False, "errors": {"detail": "Invalid session — please log in again."}},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Wrong / expired code: count it as a failed attempt and log it.
        if not verify_otp(user, code):
            record_failed_attempt(user, request, reason=LoginAttemptStatus.FAILED_OTP)
            log_audit_event(
                AuditEventType.FAILED_LOGIN, user=user, request=request,
                description="Failed login — incorrect or expired OTP.",
            )
            return Response(
                {"success": False, "errors": {"detail": "Invalid or expired code."}},
                status=status.HTTP_400_BAD_REQUEST,
            )

        refresh = RefreshToken.for_user(user)
        start_session(user, request, refresh_jti=str(refresh["jti"]))

        return Response({
            "success": True,
            "access": str(refresh.access_token),
            "refresh": str(refresh),
            "user": UserSerializer(user).data,
        })


class ResendOTPView(APIView):
    """POST /api/auth/resend-otp/  { user_id } — sends a fresh login OTP to the user."""

    permission_classes = []
    authentication_classes = []

    def post(self, request):
        from api.models import User

        user = User.objects.filter(pk=request.data.get("user_id")).first()
        if not user:
            return Response(
                {"success": False, "errors": {"detail": "Invalid session."}},
                status=status.HTTP_400_BAD_REQUEST,
            )

        create_and_send_otp(user, request)
        return Response({"success": True, "detail": "A new code has been sent."})


class LogoutView(APIView):
    """POST /api/auth/logout/  { refresh } — blacklists the refresh token and closes the user's active session."""

    def post(self, request):
        from security.models import UserSession
        from security.services import end_session

        # Blacklist the refresh token; ignore errors (already expired / invalid).
        refresh_token = request.data.get("refresh")
        try:
            RefreshToken(refresh_token).blacklist()
        except Exception:
            pass

        # Close the user's most recent active session record.
        session = UserSession.objects.filter(user=request.user, is_active=True).order_by("-login_at").first()
        if session:
            end_session(session, request=request)

        return Response({"success": True})


class MeView(APIView):
    """GET /api/auth/me/ — returns the currently logged-in user."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response(UserSerializer(request.user).data)


class ChangePasswordView(APIView):
    """Self-service password change: requires the caller's own current password."""

    permission_classes = [IsAuthenticated]

    def post(self, request):
        serializer = ChangePasswordSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        user = request.user
        if not user.check_password(serializer.validated_data["old_password"]):
            return Response({"old_password": "Incorrect password."}, status=status.HTTP_400_BAD_REQUEST)

        user.set_password(serializer.validated_data["new_password"])
        user.save()
        return Response({"detail": "Password updated."})


# ===========================================================================
# 6. USERS + DEPARTMENTS
# ===========================================================================

# ---- Users (Super Admin manages staff) -------------------------------------
class UserViewSet(BaseModelViewSet):
    """
    Locked to Super Admin only: listing, creating, editing, and deleting
    staff accounts (and resetting their passwords) is an administrative
    action, not something every authenticated staff member should be able
    to do.
    """

    permission_classes = [WithinUserLimit]
    queryset = User.objects.all().order_by("first_name")
    filterset_fields = ["role", "department", "is_active_staff", "branch"]
    search_fields = ["username", "first_name", "last_name", "email", "phone"]
    ordering_fields = ["first_name", "date_joined"]

    def get_serializer_class(self):
        """Use the password-aware serializer when creating a user."""
        if self.action == "create":
            return UserCreateSerializer
        return UserSerializer

    def get_queryset(self):
        """Branch-scoped: staff only see users from their accessible branches."""
        qs = super().get_queryset()

        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)

        if accessible is None:
            return qs  # GROUP_ADMIN / superuser: see staff across every branch
        return qs.filter(branch_id__in=accessible)

    def perform_create(self, serializer):
        """Set the new user's branch server-side (GROUP_ADMIN must pick one; others get their own)."""
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)

        if accessible is None:
            # GROUP_ADMIN can create a user in any branch, but must say which one.
            branch_id = self.request.data.get("branch")
            if not branch_id:
                raise ValidationError({"branch": "As a Group Admin, you must specify which branch this user belongs to."})
            serializer.save(branch_id=branch_id)
            return

        # Everyone else: always their own branch, never trusting the payload.
        serializer.save(branch_id=self.request.user.branch_id)

    def perform_update(self, serializer):
        """Update a user; branch-scoped admins can never move a user to another branch."""
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)

        if accessible is None:
            serializer.save()  # GROUP_ADMIN can move a user between branches freely
            return

        # A branch-scoped Super Admin can edit a user's other fields, but
        # can never reassign them to a different branch via this endpoint.
        serializer.save(branch_id=self.request.user.branch_id)

    @action(detail=True, methods=["post"], url_path="reset-password")
    def reset_password(self, request, pk=None):
        """Admin-initiated password reset (no old password required). IT Support or Super Admin only."""
        user = self.get_object()

        serializer = AdminResetPasswordSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        user.set_password(serializer.validated_data["new_password"])
        user.password_changed_at = timezone.now()
        user.save(update_fields=["password", "password_changed_at"])

        log_audit_event(
            AuditEventType.PASSWORD_CHANGE, user=user, actor=request.user, request=request,
            description=f"Password reset by {request.user.get_full_name()} ({request.user.role}).",
        )
        return Response({"success": True, "detail": f"Password reset for {user.username}."})

    @action(detail=True, methods=["post"], url_path="toggle-active")
    def toggle_active(self, request, pk=None):
        """Activate/deactivate a staff account: the technical mechanics of account management."""
        user = self.get_object()
        user.is_active_staff = not user.is_active_staff
        user.save(update_fields=["is_active_staff"])

        log_audit_event(
            AuditEventType.ROLE_CHANGE, user=user, actor=request.user, request=request,
            description=f"Account {'activated' if user.is_active_staff else 'deactivated'} by {request.user.get_full_name()}.",
        )
        return Response({"success": True, "is_active_staff": user.is_active_staff})


# ---- Departments (lookup table) --------------------------------------------
class DepartmentViewSet(BaseModelViewSet):
    """Departments. Read access is open (feeds dropdowns); changes need authentication and are branch-checked."""

    queryset = Department.objects.select_related("branch", "head_of_department").filter(is_active=True)
    serializer_class = DepartmentSerializer
    search_fields = ["name"]

    def get_permissions(self):
        # Department lookup (list/retrieve) feeds many dropdowns across the
        # app and stays open, matching existing behavior. But create/update/
        # delete (including assigning a Head of Department, which affects
        # who can approve that department's requisitions) is an
        # administrative action and must require auth.
        if self.action in ("list", "retrieve"):
            return []
        return [IsAuthenticated()]

    def get_queryset(self):
        """Branch-scoped department list."""
        qs = super().get_queryset()

        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)

        if accessible is not None:
            qs = qs.filter(branch_id__in=accessible)
        return qs

    def perform_create(self, serializer):
        """Set the department's branch server-side (GROUP_ADMIN must provide one)."""
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)

        if accessible is None:
            branch_id = self.request.data.get("branch") or self.request.user.branch_id
            if not branch_id:
                raise ValidationError({"branch": "As a Group Admin, you must specify which branch this department belongs to."})
        else:
            branch_id = self.request.user.branch_id

        serializer.save(branch_id=branch_id)

    def perform_update(self, serializer):
        """Block edits to a department that belongs to a branch the user can't access."""
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)

        if accessible is not None and serializer.instance.branch_id and serializer.instance.branch_id not in accessible:
            raise PermissionDenied("This department belongs to a different branch.")

        serializer.save()


# ===========================================================================
# 7. FOLLOW-UP (FREE CONSULTATION) HELPERS
# ===========================================================================
def _active_follow_up_windows(branch_id):
    """Base queryset of completed, PAID consultations whose free follow-up window is still open at a branch."""
    return (
        Consultation.objects.filter(
            visit__branch_id=branch_id,
            visit__is_follow_up=False,
            status=ConsultationStatus.COMPLETED,
            follow_up_valid_until__gte=timezone.localdate(),
        )
        .exclude(visit__status=VisitStatus.CANCELLED)
        .select_related("visit__department", "doctor")
        .order_by("-completed_at")
    )


def follow_up_windows(patient, branch_id, department=None):
    """
    Consultations that currently grant this patient a free follow-up visit.

    A window is valid when the consultation was COMPLETED, the doctor granted
    follow-up days, and today is on or before follow_up_valid_until. Rules:
      * only a PAID consultation opens a window (visit__is_follow_up=False),
        so follow-ups can't be chained to keep a patient free indefinitely;
      * same branch (and same department when `department` is given);
      * cancelled visits never count.
    Newest first, so callers can take .first() per department.
    """
    qs = _active_follow_up_windows(branch_id).filter(visit__patient=patient)
    if department is not None:
        qs = qs.filter(visit__department=department)
    return qs


def follow_up_payload(consultation, today):
    """Turn a consultation into the small dict the frontend shows for a follow-up window."""
    dept = consultation.visit.department
    return {
        "department": str(dept.id),
        "department_name": dept.name,
        "valid_until": consultation.follow_up_valid_until,
        "days_left": (consultation.follow_up_valid_until - today).days,
        "original_visit_number": consultation.visit.visit_number,
        "doctor_name": consultation.doctor.get_full_name() if consultation.doctor else None,
    }


def follow_up_windows_by_patient(patients, branch_id):
    """
    One query for a whole set of patients: {patient_id: [window, ...]}.
    Used by the patient search so every result can show its follow-up status
    without an extra request per patient. Newest window per department wins.

    `patients` may be a queryset OR a plain list of patient ids / Patient objects.
    Passing a list avoids building a subquery, which is faster for the picker.
    """
    today = timezone.localdate()

    if hasattr(patients, "values"):  # a queryset
        id_filter = patients.values("id")
    else:  # a list of ids or Patient objects
        id_filter = [getattr(p, "id", p) for p in patients]

    consultations = _active_follow_up_windows(branch_id).filter(visit__patient_id__in=id_filter)

    result = {}
    seen = set()
    for c in consultations:
        key = (c.visit.patient_id, c.visit.department_id)
        if key in seen:
            continue
        seen.add(key)
        result.setdefault(c.visit.patient_id, []).append(follow_up_payload(c, today))

    return result


def follow_up_branch_id(request):
    """Branch to check follow-up windows against: GROUP_ADMIN may pass ?branch=, others use their own."""
    from branches.permissions import get_accessible_branch_ids
    accessible = get_accessible_branch_ids(request.user)

    if accessible is None:
        return request.query_params.get("branch") or request.user.branch_id
    return request.user.branch_id


# ===========================================================================
# 8. PATIENTS
# ===========================================================================
# NOTE: PatientViewSet relies on the follow-up helpers defined just above
# (follow_up_windows, follow_up_windows_by_patient, follow_up_payload,
# follow_up_branch_id) and on the serializers imported at the top of the file.
class PatientViewSet(BaseModelViewSet):
    """
    Patient records. The record itself is group-wide (any branch can search
    and open it); only the day-to-day LIST is branch-scoped, and only the
    patient's home branch can edit or delete them.
    """

    permission_classes = [IsAuthenticated]
    queryset = Patient.objects.all().order_by("-created_at")
    serializer_class = PatientSerializer
    filterset_class = PatientFilter
    search_fields = ["full_name", "phone", "national_id", "hospital_number"]
    ordering_fields = ["full_name", "created_at"]

    # Max patients returned by /patients/search/ (click-to-browse AND typed searches).
    # Keep in sync with BROWSE_LIMIT in PatientSearch.jsx.
    PATIENT_BROWSE_LIMIT = 200

    # -- queryset / write rules ---------------------------------------------
    def get_queryset(self):
        # select_related / prefetch_related: PatientSerializer shows home_branch_name,
        # allergies and medical_history for every row, which used to cost extra
        # queries PER patient on the list page. Now it is a fixed 3 queries.
        qs = super().get_queryset().select_related("home_branch").prefetch_related(
            "allergies", "medical_history"
        )

        # Only the LIST view is branch-scoped. Retrieve, search, visits, and
        # summary deliberately stay unfiltered: the patient record is
        # group-wide (Patient.home_branch is informational only, per the
        # model's own docstring), and reception at any branch needs to be
        # able to pull up / attach a visit to a patient who first registered
        # elsewhere. Only the day-to-day patient list is scoped down to
        # "patients that belong to my branch".
        if self.action == "list":
            from branches.permissions import get_accessible_branch_ids
            accessible = get_accessible_branch_ids(self.request.user)
            if accessible is not None:  # None = GROUP_ADMIN/superuser, sees everyone
                qs = qs.filter(home_branch_id__in=accessible)

        return qs

    def perform_create(self, serializer):
        """Register a patient, setting created_by and home_branch server-side."""
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)

        if accessible is None:
            # GROUP_ADMIN registering directly: respect an explicit branch
            # if sent, never silently guess one.
            branch_id = self.request.data.get("home_branch") or self.request.user.branch_id
            serializer.save(created_by=self.request.user, home_branch_id=branch_id)
            return

        # Everyone else: always their own branch, never trusting the payload.
        serializer.save(created_by=self.request.user, home_branch_id=self.request.user.branch_id)

    def _check_branch_write_access(self, patient):
        """
        A user can only EDIT or DELETE a patient whose home_branch is
        within their accessible branches. GROUP_ADMIN/superuser bypass this
        (accessible=None), same convention as everywhere else in the app
        (UserViewSet, get_accessible_branch_ids). This never touches read
        access: retrieve/search/visits/summary stay open to any branch,
        only writes are locked down.
        """
        from branches.permissions import get_accessible_branch_ids
        from rest_framework.exceptions import PermissionDenied

        accessible = get_accessible_branch_ids(self.request.user)
        if accessible is None:
            return

        if patient.home_branch_id and patient.home_branch_id not in accessible:
            raise PermissionDenied(
                "This patient is registered at a different branch. "
                "You can view their record, but only staff at their home branch can edit it."
            )

    def perform_update(self, serializer):
        """Update a patient after checking branch write access."""
        self._check_branch_write_access(serializer.instance)
        serializer.save()

    def perform_destroy(self, instance):
        """Soft-delete a patient after checking branch write access."""
        # Branch check first, then the usual global soft-delete pattern.
        self._check_branch_write_access(instance)
        instance.soft_delete()

    # -- search --------------------------------------------------------------
    @action(detail=False, methods=["get"], url_path="search")
    def search(self, request):
        """
        Group-wide patient search: deliberately unfiltered by branch so
        reception can catch a patient who already exists under a different
        branch before creating a duplicate record.

          * ?q=<text>             matches full name, phone, national_id or
                                  hospital_number (same matching as before).
          * ?browse=true (no q)   returns the first PATIENT_BROWSE_LIMIT patients
                                  A-Z. Used by the click-to-browse patient picker.
                                  Without browse=true an empty q is still a 400,
                                  so existing callers behave exactly as before.

        Each result also carries `follow_ups`: the departments in which that
        patient currently has a free follow-up window at the caller's branch.

        Speed: only the columns the picker shows are loaded, the result is
        fetched ONCE (no separate exists() query), and the follow-up lookup
        uses the list of ids instead of a subquery. Total: 2 queries.
        """
        query = request.query_params.get("q", "").strip()
        browse = request.query_params.get("browse", "").lower() in ("1", "true", "yes")

        if not query and not browse:
            return Response({"detail": "Provide a search query (?q=)."}, status=status.HTTP_400_BAD_REQUEST)

        base = (
            Patient.objects.select_related("home_branch")
            .only(
                "id", "hospital_number", "full_name", "gender", "dob", "phone",
                "national_id", "home_branch", "home_branch__name",
            )
        )

        if query:
            base = base.filter(
                Q(full_name__icontains=query)
                | Q(phone__icontains=query)
                | Q(national_id__iexact=query)
                | Q(hospital_number__iexact=query)
            )

        # Evaluate once. Truthiness / looping the list does not hit the database again.
        matches = list(base.order_by("full_name")[: self.PATIENT_BROWSE_LIMIT])

        if matches:
            follow_ups_by_patient = follow_up_windows_by_patient(matches, follow_up_branch_id(request))
            return Response({
                "found": True,
                "message": "Patient Found",
                "patients": PatientSearchResultSerializer(
                    matches, many=True, context={"follow_ups_by_patient": follow_ups_by_patient}
                ).data,
            })

        return Response({"found": False, "message": "No matching patient. You may register a new one."})

    # -- patient detail views ------------------------------------------------
    @action(detail=True, methods=["get"], url_path="visits")
    def visits(self, request, pk=None):
        """All of this patient's visits, newest first."""
        # No branch filtering: a patient's visit history is group-wide,
        # same reasoning as retrieve/search/summary above.
        patient = self.get_object()
        visits = (
            patient.visits.select_related("patient", "department", "doctor", "branch")
            .prefetch_related("invoices")
            .order_by("-visit_date")
        )
        return Response(VisitSerializer(visits, many=True).data)

    @action(detail=True, methods=["get"], url_path="follow-up-status")
    def follow_up_status(self, request, pk=None):
        """
        GET /patients/{id}/follow-up-status/
        Every department in which this patient currently has a free follow-up
        window at the caller's branch. Display only: the backend re-checks the
        same rule when the visit is actually created.
        """
        patient = self.get_object()
        today = timezone.localdate()

        by_department = {}
        for c in follow_up_windows(patient, follow_up_branch_id(request)):
            dept_id = c.visit.department_id
            if dept_id in by_department:
                continue  # newest window per department wins
            by_department[dept_id] = follow_up_payload(c, today)

        return Response({"follow_ups": list(by_department.values())})

    @action(detail=True, methods=["get"], url_path="summary")
    def summary(self, request, pk=None):
        """Full clinical snapshot shown on the doctor's consultation screen. No branch filtering: same reasoning as above."""
        patient = self.get_object()
        return Response({
            "patient": PatientSerializer(patient).data,
            "previous_visits": VisitSerializer(patient.visits.exclude(status=VisitStatus.REGISTERED)[:10], many=True).data,
            "allergies": AllergySerializer(patient.allergies.all(), many=True).data,
            "medical_history": MedicalHistoryNoteSerializer(patient.medical_history.all(), many=True).data,
            "current_medications": PrescriptionSerializer(
                Prescription.objects.filter(consultation__visit__patient=patient, is_dispensed=False).order_by("-created_at"),
                many=True,
            ).data,
        })

    @action(detail=True, methods=["get"], url_path="consultation-history")
    def consultation_history(self, request, pk=None):
        """
        GET /patients/{id}/consultation-history/?exclude_visit=<uuid>&limit=<n>

        Every past consultation for this patient, newest first, with full detail
        (notes, vitals, diagnoses, prescriptions, procedures, lab + radiology
        orders with results/files). Like the rest of the patient record this is
        group-wide, so history from other branches is included and each entry
        carries its branch_name.
        """
        if request.user.role not in CONSULTATION_HISTORY_ROLES:
            raise PermissionDenied("You are not permitted to view consultation history.")

        patient = self.get_object()

        # select_related / prefetch_related keep this to a handful of queries.
        qs = (
            Consultation.objects.filter(visit__patient=patient)
            .select_related("visit__patient", "visit__branch", "visit__department",
                            "visit__follow_up_of", "visit__vitals", "doctor")
            .prefetch_related(
                "consultationdiagnosis_set__icd10_code",
                "prescriptions__medicine",
                "lab_orders__test", "lab_orders__result", "lab_orders__ordered_by",
                "radiology_orders__test", "radiology_orders__result", "radiology_orders__ordered_by",
                "procedures__performed_by",
            )
            .order_by("-started_at")
        )

        # Optional: leave out the visit currently being worked on.
        exclude_visit = request.query_params.get("exclude_visit")
        if exclude_visit:
            qs = qs.exclude(visit_id=exclude_visit)

        # Optional: cap the number of consultations returned.
        try:
            limit = int(request.query_params.get("limit", 0))
        except (TypeError, ValueError):
            limit = 0
        if limit > 0:
            qs = qs[:limit]

        consultations = ConsultationHistorySerializer(qs, many=True, context={"request": request}).data

        return Response({
            "patient": PatientSerializer(patient).data,
            "allergies": AllergySerializer(patient.allergies.all(), many=True).data,
            "medical_history": MedicalHistoryNoteSerializer(patient.medical_history.all(), many=True).data,
            "count": len(consultations),
            "consultations": consultations,
        })

    @action(detail=True, methods=["get"], url_path="billing")
    def billing(self, request, pk=None):
        """
        GET /patients/{id}/billing/
        Every non-cancelled invoice for this patient (all visits), newest first, so
        the doctor can see what was billed, how much, and whether it has been paid.
        Branch-scoped like the rest of billing: only invoices raised at the caller's
        accessible branch(es) are returned.
        """
        if request.user.role not in PATIENT_BILLING_ROLES:
            raise PermissionDenied("You are not permitted to view patient billing.")

        patient = self.get_object()

        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(request.user)

        invoices = (
            Invoice.objects.filter(patient=patient)
            .exclude(status="CANCELLED")
            .select_related("visit")
            .order_by("-created_at")
        )
        if accessible is not None:
            invoices = invoices.filter(branch_id__in=accessible)

        rows = [
            {
                "id": str(inv.id),
                "invoice_number": inv.invoice_number,
                "source_type": inv.source_type,
                "source_type_display": inv.get_source_type_display(),
                "description": inv.description,
                "amount": str(inv.amount),
                "amount_paid": str(inv.amount_paid),
                "balance": str(inv.balance),
                "status": inv.status,
                "visit": str(inv.visit_id) if inv.visit_id else None,
                "visit_number": inv.visit.visit_number if inv.visit_id else None,
                "created_at": inv.created_at,
            }
            for inv in invoices
        ]
        return Response({"patient": str(patient.id), "invoices": rows})


class AllergyViewSet(BaseModelViewSet):
    """CRUD for patient allergies (filter with ?patient=)."""

    queryset = Allergy.objects.all()
    serializer_class = AllergySerializer
    filterset_fields = ["patient"]


class MedicalHistoryNoteViewSet(BaseModelViewSet):
    """CRUD for patient medical-history notes (filter with ?patient=)."""

    queryset = MedicalHistoryNote.objects.all()
    serializer_class = MedicalHistoryNoteSerializer
    filterset_fields = ["patient"]


# ===========================================================================
# 9. VISITS
# ===========================================================================
class VisitViewSet(BranchScopedViewSetMixin, BaseModelViewSet):
    """
    Patient visits (branch-scoped). Creating a visit also: decides whether it
    is a free follow-up or a carry-over from the old system, auto-settles a
    free consultation invoice, and puts the patient in the nurse queue.
    """

    queryset = (
        Visit.objects.select_related("patient", "department", "doctor", "branch")
        .prefetch_related("invoices")
        .all()
        .order_by("-visit_date")
    )
    serializer_class = VisitSerializer
    filterset_class = VisitFilter
    search_fields = ["visit_number", "patient__full_name", "patient__hospital_number"]
    ordering_fields = ["visit_date"]

    http_method_names = ["get", "post", "patch", "delete", "head", "options"]

    def perform_create(self, serializer):
        """Register a visit: resolve branch, follow-up / carry-over rules, billing and queue entry."""
        from decimal import Decimal
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)

        # Branch is set server-side (GROUP_ADMIN may specify one).
        if accessible is None:
            branch_id = self.request.data.get("branch") or self.request.user.branch_id
        else:
            branch_id = self.request.user.branch_id

        # Look for an open free follow-up window for this patient + department.
        patient = serializer.validated_data["patient"]
        department = serializer.validated_data["department"]
        original = follow_up_windows(patient, branch_id, department=department).first()

        # --- Visit from the PREVIOUS (pre-go-live) records ----------------------
        carryover_raw = self.request.data.get("carryover")
        carryover = None
        if carryover_raw:
            if self.request.user.role not in (Role.RECEPTIONIST, Role.DOCTOR, Role.SUPER_ADMIN, Role.GROUP_ADMIN):
                raise PermissionDenied("You are not permitted to register visits from previous records.")

            if original:
                raise ValidationError({
                    "carryover": "This patient already has a free follow-up in this system for this department. "
                                 "Untick 'previous records' and register it as a normal follow-up."
                })

            co = CarryoverInputSerializer(data=carryover_raw)
            co.is_valid(raise_exception=True)
            carryover = co.validated_data

            if PreviousConsultationRecord.objects.filter(
                patient=patient, reference_number__iexact=carryover["reference_number"]
            ).exists():
                raise ValidationError({"carryover": "This previous consultation was already carried over."})

        # Free visits get a frozen KES 0 consultation fee.
        follow_up_fields = {}
        if original:
            follow_up_fields = {
                "consultation_fee": Decimal("0.00"),
                "is_follow_up": True,
                "follow_up_of": original.visit,
            }
        elif carryover:
            # Fee frozen at 0 (so no consultation charge is raised) - NOT a system follow-up.
            follow_up_fields = {
                "consultation_fee": Decimal("0.00"),
                "is_carryover": True,
            }

        with transaction.atomic():
            visit = serializer.save(
                registered_by=self.request.user,
                status=VisitStatus.IN_QUEUE,
                branch_id=branch_id,
                **follow_up_fields,
            )

            # Free consultation (fee = 0): auto-pay it with a KES 0 receipt.
            for invoice in Invoice.objects.filter(
                visit=visit, source_type=InvoiceSourceType.CONSULTATION, amount=0
            ):
                settle_zero_invoice(invoice, cashier=self.request.user)

            # Record the old bill: one "previous records" invoice (e.g. billed
            # 10,500, paid 500 -> balance 10,000). No Payment row for the old 500.
            if carryover:
                record = PreviousConsultationRecord.objects.create(
                    patient=patient, branch_id=branch_id, visit=visit,
                    recorded_by=self.request.user, **carryover,
                )
                create_previous_records_invoice(patient, visit, record)

            # Every new visit starts in the nurse queue.
            QueueEntry.objects.get_or_create(
                visit=visit, queue_type=QueueType.NURSE,
                defaults={"patient": visit.patient, "status": QueueStatus.WAITING},
            )

        return visit

    def perform_destroy(self, instance):
        """Soft-delete the visit."""
        # Soft-delete via BaseModel's existing pattern, not a hard delete:
        # matches every other module's destroy behavior in this system.
        instance.soft_delete()

    @action(detail=True, methods=["get"], url_path="bill")
    def bill(self, request, pk=None):
        """All charges for this visit (consultation, lab, radiology, pharmacy, procedures...) compiled with totals."""
        from decimal import Decimal

        visit = self.get_object()
        invoices = list(visit.invoices.exclude(status="CANCELLED").order_by("created_at"))
        total = sum((i.amount for i in invoices), Decimal("0"))
        paid = sum((i.amount_paid for i in invoices), Decimal("0"))

        return Response({
            "visit": visit.visit_number,
            "patient": visit.patient.full_name,
            "total_billed": str(total),
            "total_paid": str(paid),
            "outstanding_balance": str(total - paid),
            "invoices": InvoiceSerializer(invoices, many=True).data,
        })


# ===========================================================================
# 10. BILLING
# ===========================================================================

# ---- Invoices ---------------------------------------------------------------
# Used by the Bulk Payment screen:
#   POST /invoices/{id}/adjust-amount/  { amount, description?, reason }
#   POST /invoices/{id}/cancel/         { reason }                (the "Delete" button)
#   POST /invoices/add-charge/          { patient, description, amount, source_type, reason }
#
# Every change is written to InvoiceAdjustment (who / when / why / old -> new),
# and the two integrity rules below keep the books consistent:
#   * an invoice can't be set lower than what has already been paid on it
#   * an invoice with money paid on it can't be deleted (refund it first)
class InvoiceViewSet(BranchScopedViewSetMixin, BaseModelViewSet):
    """
    Invoices (branch-scoped). Invoices are system-generated, so the list is
    read-only; changes go through the adjust-amount / cancel / add-charge actions.
    """

    queryset = Invoice.objects.select_related("patient", "visit").all().order_by("-created_at")
    serializer_class = InvoiceSerializer
    filterset_class = InvoiceFilter
    search_fields = ["invoice_number", "patient__full_name"]
    http_method_names = ["get", "post", "head", "options"]  # invoices are system-generated; changes go through the actions below

    @action(detail=False, methods=["get"])
    def summary(self, request):
        """Totals (count, billed, paid, outstanding, per-status counts) for the current filters."""
        # Same filtering/search DRF already applies to the list endpoint,
        # so stats always match whatever search/status filter is active,
        # aggregated over ALL matching rows, not just the current page.
        queryset = self.filter_queryset(self.get_queryset())
        zero = Decimal("0.00")

        aggregates = queryset.aggregate(
            total_invoices=Count("id"),
            total_amount=Coalesce(Sum("amount"), zero),
            total_paid=Coalesce(Sum("amount_paid"), zero),
            total_outstanding=Coalesce(Sum(F("amount") - F("amount_paid")), zero),
            unpaid_count=Count("id", filter=Q(status="UNPAID")),
            partial_count=Count("id", filter=Q(status="PARTIAL")),
            paid_count=Count("id", filter=Q(status="PAID")),
            cancelled_count=Count("id", filter=Q(status="CANCELLED")),
        )
        return Response(aggregates)

    # -- helpers -----------------------------------------------------------------
    def _require_adjuster(self, request):
        """Only roles in INVOICE_ADJUST_ROLES may change invoices."""
        if request.user.role not in INVOICE_ADJUST_ROLES:
            raise PermissionDenied("You are not permitted to change invoices.")

    def _get_invoice_for_change(self, request, pk):
        """
        Finds an invoice the user is allowed to work on. An invoice counts as
        accessible when its own branch OR its visit's branch is one of the
        user's branches. Emergency (and other system-raised) invoices can end up
        with an empty / different branch of their own while their visit is
        correctly at the user's branch; the normal branch filter would 404 them.
        """
        from branches.permissions import get_accessible_branch_ids

        qs = Invoice.objects.select_related("patient", "visit")
        accessible = get_accessible_branch_ids(request.user)
        if accessible is not None:  # None = GROUP_ADMIN / superuser, sees every branch
            qs = qs.filter(Q(branch_id__in=accessible) | Q(visit__branch_id__in=accessible))

        invoice = get_object_or_404(qs, pk=pk)
        self.check_object_permissions(request, invoice)
        return invoice

    # -- edit the amount (and optionally the description) -------------------------
    @action(detail=True, methods=["post"], url_path="adjust-amount")
    def adjust_amount(self, request, pk=None):
        """Change an invoice's amount (and optionally description), with a mandatory reason and audit record."""
        from api.models import InvoiceAdjustment
        from api.serializers import InvoiceAmountEditSerializer

        self._require_adjuster(request)
        invoice = self._get_invoice_for_change(request, pk)

        serializer = InvoiceAmountEditSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        d = serializer.validated_data

        with transaction.atomic():
            # Lock the row so two people can't edit the same invoice at once.
            invoice = Invoice.objects.select_for_update().get(pk=invoice.pk)

            if invoice.status == InvoiceStatus.CANCELLED:
                raise ValidationError({"detail": "This invoice has been deleted and can't be edited."})
            if d["amount"] < invoice.amount_paid:
                raise ValidationError({"amount": (
                    f"KES {invoice.amount_paid} has already been paid on this invoice, so the "
                    f"amount can't be set lower than that. Refund the payment first."
                )})

            old_amount, old_description = invoice.amount, invoice.description
            invoice.amount = d["amount"]
            invoice.description = (d.get("description") or "").strip() or invoice.description
            invoice.save(update_fields=["amount", "description"])
            invoice.recalculate_status()

            InvoiceAdjustment.objects.create(
                invoice=invoice, action="AMOUNT_CHANGED", performed_by=request.user, reason=d["reason"],
                old_amount=old_amount, new_amount=invoice.amount,
                old_description=old_description, new_description=invoice.description,
            )

        return Response(InvoiceSerializer(invoice, context={"request": request}).data)

    # -- delete (cancel) an invoice -----------------------------------------------
    @action(detail=True, methods=["post"], url_path="cancel")
    def cancel(self, request, pk=None):
        """Cancel ("delete") an invoice that has no payments on it, with a mandatory reason and audit record."""
        from api.models import InvoiceAdjustment
        from api.serializers import InvoiceCancelSerializer

        self._require_adjuster(request)
        invoice = self._get_invoice_for_change(request, pk)

        serializer = InvoiceCancelSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        d = serializer.validated_data

        with transaction.atomic():
            invoice = Invoice.objects.select_for_update().get(pk=invoice.pk)

            if invoice.status == InvoiceStatus.CANCELLED:
                raise ValidationError({"detail": "This invoice has already been deleted."})
            if invoice.amount_paid > 0:
                raise ValidationError({"detail": (
                    f"Invoice {invoice.invoice_number} already has KES {invoice.amount_paid} paid towards it. "
                    f"Refund the payment first, then delete the invoice."
                )})

            invoice.status = InvoiceStatus.CANCELLED
            invoice.save(update_fields=["status"])

            InvoiceAdjustment.objects.create(
                invoice=invoice, action="CANCELLED", performed_by=request.user, reason=d["reason"],
                old_amount=invoice.amount, new_amount=None,
                old_description=invoice.description, new_description=invoice.description,
            )

        return Response(InvoiceSerializer(invoice, context={"request": request}).data)

    # -- bill something that is missing -------------------------------------------
    @action(detail=False, methods=["post"], url_path="add-charge")
    def add_charge(self, request):
        """
        POST /invoices/add-charge/
        { patient, visit?, description, amount, source_type, reason }
        Raise a new invoice (optionally on a specific visit), with a mandatory
        reason and an audit record.
        """
        from api.models import InvoiceAdjustment
        from api.serializers import InvoiceAddChargeSerializer
        from branches.permissions import get_accessible_branch_ids

        self._require_adjuster(request)

        serializer = InvoiceAddChargeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        d = serializer.validated_data

        patient = Patient.objects.filter(pk=d["patient"]).first()
        if not patient:
            raise ValidationError({"patient": "Patient not found."})

        visit = None
        visit_id = request.data.get("visit")
        if visit_id:
            visit = Visit.objects.filter(pk=visit_id, patient=patient).first()
            if not visit:
                raise ValidationError({"visit": "Visit not found for this patient."})

            accessible = get_accessible_branch_ids(request.user)
            if accessible is not None and visit.branch_id not in accessible:
                raise PermissionDenied("This visit belongs to a different branch.")

            branch_id = visit.branch_id
        else:
            branch_id = adjustment_branch_id(request)

        with transaction.atomic():
            invoice = Invoice.objects.create(
                patient=patient, visit=visit, branch_id=branch_id, source_type=d["source_type"],
                description=d["description"], amount=d["amount"],
            )
            InvoiceAdjustment.objects.create(
                invoice=invoice, action="CREATED", performed_by=request.user, reason=d["reason"],
                old_amount=None, new_amount=invoice.amount,
                old_description="", new_description=invoice.description,
            )

        return Response(InvoiceSerializer(invoice, context={"request": request}).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["get"], url_path="adjustments")
    def adjustments(self, request, pk=None):
        """Change history for one invoice (who, when, why, old -> new)."""
        invoice = self._get_invoice_for_change(request, pk)
        return Response([
            {
                "id": str(a.id),
                "action": a.action,
                "old_amount": str(a.old_amount) if a.old_amount is not None else None,
                "new_amount": str(a.new_amount) if a.new_amount is not None else None,
                "old_description": a.old_description,
                "new_description": a.new_description,
                "reason": a.reason,
                "performed_by": a.performed_by.get_full_name() if a.performed_by else None,
                "performed_at": a.created_at,
            }
            for a in invoice.adjustments.select_related("performed_by")
        ])


# ---- Payments ---------------------------------------------------------------
class PaymentViewSet(BranchScopedViewSetMixin, BaseModelViewSet):
    """Single-invoice payments (branch-scoped, immutable once made). Requires an open till."""

    permission_classes = [IsCashierOrAccountant, RequiresOpenTill]
    queryset = Payment.objects.select_related("invoice", "cashier", "branch").order_by("-paid_at", "-id").all()
    serializer_class = PaymentSerializer
    filterset_class = PaymentFilter
    search_fields = ["receipt_number", "invoice__invoice_number", "invoice__patient__full_name"]
    http_method_names = ["get", "post", "head", "options"]  # payments are immutable once made

    def perform_create(self, serializer):
        """Record the payment, attach a receipt QR code, and notify the cashier."""
        payment = serializer.save(cashier=self.request.user)

        # Generate a printable QR code encoding the receipt number + amount,
        # for verification at pickup / audit time.
        qr_payload = f"RECEIPT:{payment.receipt_number}|AMOUNT:{payment.amount}|INVOICE:{payment.invoice.invoice_number}"
        payment.qr_code = generate_qr_code(qr_payload, f"receipt_{payment.receipt_number}")
        payment.save(update_fields=["qr_code"])

        from notifications.services import notify
        from notifications.models import NotificationType, NotificationCategory

        notify(
            payment.cashier,
            NotificationType.PAYMENT_RECEIVED,
            f"Payment received: KES {payment.amount}",
            f"Receipt {payment.receipt_number} for {payment.invoice.patient.full_name}",
            link="/billing/payments",
            category=NotificationCategory.BILLING,
        )

    @action(detail=True, methods=["get"], url_path="receipt")
    def receipt(self, request, pk=None):
        """Structured receipt payload for the frontend to render/print."""
        payment = self.get_object()
        invoice = payment.invoice

        qr_code_url = None
        if payment.qr_code:
            qr_code_url = request.build_absolute_uri(payment.qr_code.url)

        # Prefer the payment's own branch (set at creation from invoice.branch,
        # see Payment.save()); fall back to the invoice's branch directly in
        # case an older payment predates that denormalization.
        branch = payment.branch or invoice.branch
        hospital_name = branch.name if branch else "Medicore Hospital"

        return Response({
            "hospital_name": hospital_name,
            "receipt_number": payment.receipt_number,
            "patient_name": invoice.patient.full_name,
            "visit_number": invoice.visit.visit_number if invoice.visit else None,
            "cashier": payment.cashier.get_full_name() if payment.cashier else None,
            "payment_method": payment.method,
            "amount_paid": str(payment.amount),
            "invoice_balance": str(invoice.balance),
            "qr_code_url": qr_code_url,
            "paid_at": payment.paid_at,
        })


# ---- Unified payments feed: hospital Payments + walk-in OTC sales in ONE list
class PaymentsFeedView(APIView):
    """
    GET /api/payments-feed/ (see urls): a single, paginated, newest-first list
    merging hospital Payments and walk-in OTC sales, with totals for the active
    filters (source, method, date range, search). Branch-scoped.
    """

    permission_classes = [IsAuthenticated]

    def get(self, request):
        from django.utils.dateparse import parse_date
        from rest_framework.exceptions import ValidationError
        from branches.permissions import get_accessible_branch_ids

        accessible = get_accessible_branch_ids(request.user)
        params = request.query_params

        source = (params.get("source") or "").upper()
        method = (params.get("method") or "").upper()
        search = (params.get("search") or "").strip()

        def parse_day(name):
            """Parse a YYYY-MM-DD query param into a date (None if absent, 400 if malformed)."""
            raw = params.get(name)
            if not raw:
                return None
            day = parse_date(raw)
            if day is None:
                raise ValidationError({name: "Use the date format YYYY-MM-DD."})
            return day

        date_from = parse_day("date_from")
        date_to = parse_day("date_to")
        if date_from and date_to and date_from > date_to:
            raise ValidationError({"date_to": "The 'To' date cannot be before the 'From' date."})

        # Pagination params (page_size capped at 200).
        try:
            page = max(int(params.get("page", 1)), 1)
            page_size = min(max(int(params.get("page_size", 20)), 1), 200)
        except (TypeError, ValueError):
            page, page_size = 1, 20

        # Which sources to include (an unknown ?source= value includes both).
        include_hospital = source in ("", "HOSPITAL") or source not in ("HOSPITAL", "OTC")
        include_otc = source in ("", "OTC") or source not in ("HOSPITAL", "OTC")

        # Hospital payments. Zero-amount rows (created for discount/waiver-only
        # settlements) are not money received, so they are left out.
        payments = (
            Payment.objects.filter(amount__gt=0)
            .select_related("invoice__patient", "cashier", "branch")
            if include_hospital else Payment.objects.none()
        )
        sales = (
            OTCSale.objects.select_related("served_by", "branch")
            if include_otc else OTCSale.objects.none()
        )

        # Apply branch scope + filters to both sources.
        if accessible is not None:
            payments = payments.filter(branch_id__in=accessible)
            sales = sales.filter(branch_id__in=accessible)
        if date_from:
            payments = payments.filter(paid_at__date__gte=date_from)
            sales = sales.filter(sold_at__date__gte=date_from)
        if date_to:
            payments = payments.filter(paid_at__date__lte=date_to)
            sales = sales.filter(sold_at__date__lte=date_to)
        if method:
            payments = payments.filter(method=method)
            sales = sales.filter(payment_method=method)
        if search:
            payments = payments.filter(
                Q(receipt_number__icontains=search)
                | Q(invoice__invoice_number__icontains=search)
                | Q(invoice__patient__full_name__icontains=search)
                | Q(reference_number__icontains=search)
            )
            sales = sales.filter(
                Q(sale_number__icontains=search)
                | Q(customer_name__icontains=search)
                | Q(customer_phone__icontains=search)
                | Q(reference_number__icontains=search)
            )

        # ---- totals for the active filters (all pages, not just this one) ----
        zero = Decimal("0")
        h = payments.order_by().aggregate(t=Sum("amount"), c=Count("id"))
        o = sales.order_by().aggregate(t=Sum("amount_paid"), c=Count("id"))
        hospital_total, hospital_count = h["t"] or zero, h["c"] or 0
        otc_total, otc_count = o["t"] or zero, o["c"] or 0

        by_method = {}
        for qs, method_field, amount_field in (
            (payments, "method", "amount"),
            (sales, "payment_method", "amount_paid"),
        ):
            for row in qs.order_by().values(method_field).annotate(t=Sum(amount_field)):
                key = row[method_field]
                by_method[key] = by_method.get(key, zero) + (row["t"] or zero)

        # ---- one page of the merged, newest-first list ----------------------
        # Fetch enough rows from each source to fill the requested page,
        # merge them, sort by time, then slice out just this page.
        needed = page * page_size
        rows = []

        for pay in payments.order_by("-paid_at", "-id")[:needed]:
            rows.append({
                "id": str(pay.id),
                "source": "HOSPITAL",
                "receipt_number": pay.receipt_number,
                "invoice_number": pay.invoice.invoice_number if pay.invoice_id else None,
                "party_name": pay.invoice.patient.full_name if pay.invoice_id else None,
                "branch_name": pay.branch.name if pay.branch_id else None,
                "amount": str(pay.amount),
                "method": pay.method,
                "reference_number": pay.reference_number,
                "served_by": pay.cashier.get_full_name() if pay.cashier else None,
                "occurred_at": pay.paid_at,
            })

        for sale in sales.order_by("-sold_at", "-id")[:needed]:
            rows.append({
                "id": str(sale.id),
                "source": "OTC",
                "receipt_number": sale.sale_number,
                "invoice_number": None,
                "party_name": sale.customer_name or "Walk-in Customer",
                "branch_name": sale.branch.name if sale.branch_id else None,
                "amount": str(sale.amount_paid),
                "method": sale.payment_method,
                "reference_number": sale.reference_number,
                "served_by": sale.served_by.get_full_name() if sale.served_by else None,
                "occurred_at": sale.sold_at,
            })

        rows.sort(key=lambda r: r["occurred_at"], reverse=True)
        start = (page - 1) * page_size
        rows = rows[start:start + page_size]

        return Response({
            "count": hospital_count + otc_count,
            "page": page,
            "page_size": page_size,
            "results": rows,
            "summary": {
                "total_amount": str(hospital_total + otc_total),
                "total_count": hospital_count + otc_count,
                "by_source": {
                    "HOSPITAL": {"amount": str(hospital_total), "count": hospital_count},
                    "OTC": {"amount": str(otc_total), "count": otc_count},
                },
                "by_method": {k: str(v) for k, v in by_method.items()},
            },
        })


# ===========================================================================
# 11. QUEUE MANAGEMENT
# ===========================================================================
class QueueEntryViewSet(BaseModelViewSet):
    """Active queue entries (completed / cancelled are hidden), scoped to the user's branch."""

    queryset = (
        QueueEntry.objects.select_related("patient", "visit", "visit__branch", "assigned_to")
        .prefetch_related("visit__invoices")
        .exclude(status__in=[QueueStatus.COMPLETED, QueueStatus.CANCELLED])
    )
    serializer_class = QueueEntrySerializer
    filterset_class = QueueEntryFilter
    search_fields = ["patient__full_name", "patient__hospital_number"]

    def get_queryset(self):
        qs = super().get_queryset()

        # QueueEntry has no branch field of its own: it's derived from
        # visit.branch. Applied here (not just in `list`) so it covers
        # my-queue too: a nurse/doctor's dashboard should only ever show
        # patients waiting at their own branch, same as the main board.
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)
        if accessible is not None:  # None = GROUP_ADMIN/superuser, sees every branch
            qs = qs.filter(visit__branch_id__in=accessible)

        return qs

    @action(detail=True, methods=["post"], url_path="call-next")
    def call_next(self, request, pk=None):
        """Call a patient in: assigns it to the caller and moves it to 'with nurse' or 'consulting'."""
        entry = self.get_object()
        entry.status = QueueStatus.WITH_NURSE if entry.queue_type == QueueType.NURSE else QueueStatus.CONSULTING
        entry.assigned_to = request.user
        entry.called_at = timezone.now()
        entry.save()
        return Response(QueueEntrySerializer(entry).data)

    @action(detail=False, methods=["get"], url_path="my-queue")
    def my_queue(self, request):
        """Doctor/Nurse dashboard: entries assigned to me or waiting in my queue type, at my branch."""
        queue_type = request.query_params.get("queue_type", QueueType.DOCTOR if request.user.role == Role.DOCTOR else QueueType.NURSE)
        entries = self.get_queryset().filter(queue_type=queue_type).order_by("-priority", "created_at")
        return Response(QueueEntrySerializer(entries, many=True).data)


# ===========================================================================
# 12. TRIAGE / VITALS
# ===========================================================================
class VitalSignsViewSet(BaseModelViewSet):
    """Triage vitals. Saving vitals moves the patient from the nurse queue to the doctor queue."""

    queryset = VitalSigns.objects.select_related("visit").all()
    serializer_class = VitalSignsSerializer
    filterset_fields = ["visit"]

    def perform_create(self, serializer):
        """Save vitals, complete the nurse queue entry and open a doctor queue entry."""
        vitals = serializer.save(recorded_by=self.request.user)

        # Move patient from Nurse queue -> Waiting Doctor, and open the doctor queue.
        QueueEntry.objects.filter(visit=vitals.visit, queue_type=QueueType.NURSE).update(
            status=QueueStatus.COMPLETED, completed_at=timezone.now()
        )
        QueueEntry.objects.get_or_create(
            visit=vitals.visit, queue_type=QueueType.DOCTOR,
            defaults={"patient": vitals.visit.patient, "status": QueueStatus.WAITING_DOCTOR},
        )

        vitals.visit.status = VisitStatus.IN_QUEUE
        vitals.visit.save(update_fields=["status"])

    @action(detail=False, methods=["get"], url_path="latest")
    def latest(self, request):
        """
        GET /vitals/latest/?patient=<uuid>&exclude_visit=<uuid>
        The patient's most recent vitals from an EARLIER visit, so the nurse
        can pre-fill the triage form and only update what changed.
        Group-wide, like the rest of the patient record.
        """
        patient_id = request.query_params.get("patient")
        if not patient_id:
            return Response({"detail": "patient query param is required."}, status=status.HTTP_400_BAD_REQUEST)

        qs = VitalSigns.objects.filter(visit__patient_id=patient_id).select_related("visit")

        exclude_visit = request.query_params.get("exclude_visit")
        if exclude_visit:
            qs = qs.exclude(visit_id=exclude_visit)

        last = qs.order_by("-recorded_at").first()
        if not last:
            return Response({"found": False})

        fields = [
            "weight_kg", "height_cm", "temperature_c", "pulse_bpm", "respiratory_rate",
            "bp_systolic", "bp_diastolic", "oxygen_saturation",
        ]
        return Response({
            "found": True,
            "visit_number": last.visit.visit_number,
            "recorded_at": last.recorded_at,
            "vitals": {f: (str(getattr(last, f)) if getattr(last, f) is not None else None) for f in fields},
        })


# ===========================================================================
# 13. ICD-10
# ===========================================================================
class CanAddIcd10Code(BasePermission):
    """Clinical / records / admin roles may add a missing ICD-10 code."""

    message = "You are not permitted to add ICD-10 codes."

    def has_permission(self, request, view):
        u = request.user
        return bool(u and u.is_authenticated and u.role in ICD10_ADD_ROLES)


class DuplicateIcd10Error(APIException):
    """409 returned when quick-adding an ICD-10 code that already exists."""

    status_code = status.HTTP_409_CONFLICT
    default_detail = "This ICD-10 code already exists."
    default_code = "duplicate_icd10"


class ICD10CodeViewSet(BaseModelViewSet):
    """ICD-10 diagnosis codes: catalogue, autocomplete search and quick-add."""

    queryset = ICD10Code.objects.all()
    serializer_class = ICD10CodeSerializer
    permission_classes = []
    search_fields = ["code", "description"]
    lookup_field = "code"
    filterset_fields = []

    AUTOCOMPLETE_BROWSE_LIMIT = 2500
    AUTOCOMPLETE_SEARCH_LIMIT = 30

    def get_permissions(self):
        """autocomplete needs login; quick-add needs login + an allowed role."""
        if self.action == "autocomplete":
            return [IsAuthenticated()]
        if self.action == "quick_add":
            return [IsAuthenticated(), CanAddIcd10Code()]
        return super().get_permissions()

    @action(detail=False, methods=["get"], url_path="lookup")
    def lookup(self, request):
        """Legacy autocomplete: search by code or description. e.g. ?q=A09"""
        query = request.query_params.get("q", "").strip()
        results = ICD10Code.objects.filter(Q(code__istartswith=query) | Q(description__icontains=query))[:20]
        return Response(ICD10CodeSerializer(results, many=True).data)

    @action(detail=False, methods=["get"], url_path="autocomplete")
    def autocomplete(self, request):
        """
        GET /icd10/autocomplete/?q=<text>

        * q empty -> browse mode: first AUTOCOMPLETE_BROWSE_LIMIT codes, by code.
        * q given -> every word must match the code or the description.
                     Exact code first, then codes starting with q, then the rest.
        """
        from django.db.models import Case, When, Value, IntegerField

        query = request.query_params.get("q", "").strip()
        results = ICD10Code.objects.all()

        if query:
            # Every typed word must appear in the code or description.
            for term in query.split():
                results = results.filter(Q(code__icontains=term) | Q(description__icontains=term))

            # Rank: exact code (0) -> code starts with query (1) -> everything else (2).
            results = results.annotate(
                rank=Case(
                    When(code__iexact=query, then=Value(0)),
                    When(code__istartswith=query, then=Value(1)),
                    default=Value(2),
                    output_field=IntegerField(),
                )
            ).order_by("rank", "code")
            limit = self.AUTOCOMPLETE_SEARCH_LIMIT
        else:
            results = results.order_by("code")
            limit = self.AUTOCOMPLETE_BROWSE_LIMIT

        return Response(ICD10CodeSerializer(results[:limit], many=True).data)

    @action(detail=False, methods=["post"], url_path="quick-add")
    def quick_add(self, request):
        """POST /icd10/quick-add/  { code, description, category? }"""
        serializer = QuickAddICD10Serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        d = serializer.validated_data

        existing = ICD10Code.objects.filter(code__iexact=d["code"]).first()
        if existing:
            raise DuplicateIcd10Error(
                f'{existing.code} ("{existing.description}") already exists. Search for it and select it instead.'
            )

        obj = ICD10Code.objects.create(
            code=d["code"], description=d["description"], category=d.get("category", ""),
        )
        return Response(ICD10CodeSerializer(obj).data, status=status.HTTP_201_CREATED)


# ===========================================================================
# 14. CONSULTATION
# ===========================================================================
class ConsultationViewSet(BaseModelViewSet):
    """
    The doctor's consultation: notes, diagnoses (add / remove / set primary),
    pause / resume / complete (with optional free follow-up window), and
    billable procedures. Branch-scoped through the visit.
    """

    queryset = Consultation.objects.select_related("visit__patient", "visit__branch", "doctor").order_by("-started_at")
    serializer_class = ConsultationSerializer
    filterset_fields = ["status", "doctor", "visit"]
    search_fields = ["visit__patient__full_name", "visit__visit_number"]

    def get_queryset(self):
        qs = super().get_queryset()

        # Consultation has no branch field of its own: derived through
        # visit.branch, same pattern as QueueEntry/EmergencyVisit/Admission.
        # Applied here (not just list) so retrieve/add-diagnosis/pause/
        # resume/complete/add-procedure via get_object() are also
        # branch-restricted: a doctor can't view or act on another
        # branch's consultation even by guessing the ID.
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)
        if accessible is not None:  # None = GROUP_ADMIN/superuser, sees every branch
            qs = qs.filter(visit__branch_id__in=accessible)

        return qs

    def perform_create(self, serializer):
        """Start a consultation (or return the existing one for the visit) and update visit + queue status."""
        visit = serializer.validated_data["visit"]

        existing = Consultation.objects.filter(visit=visit).first()
        if existing:
            serializer.instance = existing
            return

        consultation = serializer.save(doctor=self.request.user)
        consultation.visit.status = VisitStatus.IN_CONSULTATION
        consultation.visit.save(update_fields=["status"])

        QueueEntry.objects.filter(visit=consultation.visit, queue_type=QueueType.DOCTOR).update(
            status=QueueStatus.CONSULTING, assigned_to=self.request.user
        )

    # -- guard used by every "edit the contents" action below ----------------
    def _require_edit_role(self, request):
        """Only doctors and admins may edit a consultation's contents."""
        if request.user.role not in CONSULTATION_EDIT_ROLES:
            raise PermissionDenied("Only a doctor or administrator can edit a consultation.")

    # -- diagnoses -------------------------------------------------------------
    @action(detail=True, methods=["post"], url_path="add-diagnosis")
    def add_diagnosis(self, request, pk=None):
        """Attach (or update) an ICD-10 diagnosis on this consultation."""
        consultation = self.get_object()
        icd10_code = request.data.get("icd10_code")
        is_primary = request.data.get("is_primary", False)
        notes = request.data.get("notes", "")

        try:
            code_obj = ICD10Code.objects.get(code=icd10_code)
        except ICD10Code.DoesNotExist:
            return Response({"detail": "Unknown ICD-10 code."}, status=status.HTTP_404_NOT_FOUND)

        diagnosis, _ = ConsultationDiagnosis.objects.update_or_create(
            consultation=consultation, icd10_code=code_obj,
            defaults={"is_primary": is_primary, "notes": notes},
        )
        return Response(ConsultationDiagnosisSerializer(diagnosis).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], url_path="remove-diagnosis")
    def remove_diagnosis(self, request, pk=None):
        """POST /consultations/{id}/remove-diagnosis/  { diagnosis_id }"""
        self._require_edit_role(request)
        consultation = self.get_object()

        diagnosis = ConsultationDiagnosis.objects.filter(
            consultation=consultation, pk=request.data.get("diagnosis_id")
        ).first()
        if not diagnosis:
            return Response({"detail": "Diagnosis not found on this consultation."}, status=status.HTTP_404_NOT_FOUND)

        was_primary = diagnosis.is_primary
        diagnosis.delete()  # plain model (no soft delete)

        # Never leave a consultation with diagnoses but no primary one.
        if was_primary:
            nxt = ConsultationDiagnosis.objects.filter(consultation=consultation).first()
            if nxt:
                nxt.is_primary = True
                nxt.save(update_fields=["is_primary"])

        return Response({"success": True})

    @action(detail=True, methods=["post"], url_path="set-primary-diagnosis")
    def set_primary_diagnosis(self, request, pk=None):
        """POST /consultations/{id}/set-primary-diagnosis/  { diagnosis_id }"""
        self._require_edit_role(request)
        consultation = self.get_object()

        diagnosis = ConsultationDiagnosis.objects.filter(
            consultation=consultation, pk=request.data.get("diagnosis_id")
        ).first()
        if not diagnosis:
            return Response({"detail": "Diagnosis not found on this consultation."}, status=status.HTTP_404_NOT_FOUND)

        with transaction.atomic():
            ConsultationDiagnosis.objects.filter(consultation=consultation).update(is_primary=False)
            diagnosis.is_primary = True
            diagnosis.save(update_fields=["is_primary"])

        return Response(ConsultationDiagnosisSerializer(diagnosis).data)

    # -- pause / resume / complete ---------------------------------------------
    @action(detail=True, methods=["post"], url_path="pause")
    def pause(self, request, pk=None):
        """Pause the consultation (e.g. waiting for lab) with a reason and optional notes."""
        consultation = self.get_object()

        serializer = ConsultationPauseSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        consultation.status = ConsultationStatus.PAUSED
        consultation.pause_reason = serializer.validated_data["pause_reason"]
        consultation.pause_notes = serializer.validated_data.get("pause_notes", "")
        consultation.save()
        return Response(ConsultationSerializer(consultation).data)

    @action(detail=True, methods=["post"], url_path="resume")
    def resume(self, request, pk=None):
        """Resume a paused consultation and clear the pause reason / notes."""
        consultation = self.get_object()
        consultation.status = ConsultationStatus.IN_PROGRESS
        consultation.pause_reason = ""
        consultation.pause_notes = ""
        consultation.save()
        return Response(ConsultationSerializer(consultation).data)

    @action(detail=True, methods=["post"], url_path="complete")
    def complete(self, request, pk=None):
        """
        POST /consultations/{id}/complete/   { "follow_up_days": 3 }   (body optional)

        follow_up_days > 0 gives the patient that many days of free consultation
        for this department, counted from today (consult Mon + 3 => free through
        Thu, pays again the following Mon).
        """
        consultation = self.get_object()

        serializer = ConsultationCompleteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        follow_up_days = serializer.validated_data["follow_up_days"]

        # A follow-up visit can't grant another window, otherwise a patient could
        # be kept free forever. Only a paid consultation opens one.
        if follow_up_days > 0 and consultation.visit.is_follow_up:
            raise ValidationError({
                "follow_up_days": "This is already a free follow-up visit and cannot grant another follow-up window."
            })

        consultation.status = ConsultationStatus.COMPLETED
        consultation.completed_at = timezone.now()
        consultation.follow_up_days = follow_up_days
        consultation.follow_up_valid_until = (
            timezone.localdate() + timedelta(days=follow_up_days) if follow_up_days > 0 else None
        )
        consultation.save()
        return Response(ConsultationSerializer(consultation).data)

    # -- procedures --------------------------------------------------------------
    @action(detail=True, methods=["post"], url_path="add-procedure")
    def add_procedure(self, request, pk=None):
        """Records a procedure performed during this consultation and bills it immediately against the visit."""
        consultation = self.get_object()

        serializer = AddConsultationProcedureSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        with transaction.atomic():
            invoice = Invoice.objects.create(
                patient=consultation.visit.patient,
                visit=consultation.visit,
                source_type=InvoiceSourceType.PROCEDURE,
                description=f"Procedure - {data['description']} ({consultation.visit.visit_number})",
                amount=data["amount"],
            )
            procedure = ConsultationProcedure.objects.create(
                consultation=consultation, description=data["description"],
                amount=data["amount"], performed_by=request.user, invoice=invoice,
            )

        return Response(ConsultationProcedureSerializer(procedure).data, status=status.HTTP_201_CREATED)

    @action(
        detail=True, methods=["patch", "delete"],
        url_path=r"procedures/(?P<procedure_id>[^/.]+)",
    )
    def procedure_detail(self, request, pk=None, procedure_id=None):
        """
        PATCH  /consultations/{id}/procedures/{procedure_id}/  { description, amount }
               -> changes the procedure; its invoice follows.
        DELETE /consultations/{id}/procedures/{procedure_id}/
               -> removes it and cancels its invoice.
        Either is refused if the patient has already paid more than the new
        amount (or anything at all, for a delete): refund first.
        """
        self._require_edit_role(request)
        consultation = self.get_object()

        procedure = ConsultationProcedure.objects.filter(consultation=consultation, pk=procedure_id).first()
        if not procedure:
            return Response({"detail": "Procedure not found on this consultation."}, status=status.HTTP_404_NOT_FOUND)

        invoice = procedure.invoice

        # DELETE: cancel the invoice (if nothing paid) and soft-delete the procedure.
        if request.method == "DELETE":
            with transaction.atomic():
                cancel_invoice_for_removal(invoice)
                procedure.soft_delete()
            return Response(status=status.HTTP_204_NO_CONTENT)

        # PATCH: change the description / amount and keep the invoice in step.
        serializer = AddConsultationProcedureSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        if invoice and data["amount"] < invoice.amount_paid:
            raise ValidationError({
                "amount": f"The patient has already paid KES {invoice.amount_paid} towards this procedure; "
                          f"the amount can't be set lower than that."
            })

        with transaction.atomic():
            procedure.description = data["description"]
            procedure.amount = data["amount"]
            procedure.save(update_fields=["description", "amount"])

            if invoice:
                invoice.amount = data["amount"]
                invoice.description = f"Procedure - {data['description']} ({consultation.visit.visit_number})"
                invoice.save(update_fields=["amount", "description"])
                invoice.recalculate_status()

        return Response(ConsultationProcedureSerializer(procedure).data)


# ===========================================================================
# 15. PRESCRIPTIONS + PREVIOUS (CARRY-OVER) RECORDS
# ===========================================================================

# Redefinition of the constant declared in the role constants block (same value).
PRESCRIPTION_EDIT_ROLES = (Role.DOCTOR, Role.SUPER_ADMIN, Role.GROUP_ADMIN)


class PrescriptionViewSet(BaseModelViewSet):
    """
    Prescriptions (branch-scoped through the visit). Once pharmacy has
    processed a prescription it is locked and can no longer be changed.
    """

    queryset = Prescription.objects.select_related(
        "medicine", "consultation", "consultation__visit", "consultation__visit__branch"
    ).all()
    serializer_class = PrescriptionSerializer
    filterset_fields = ["consultation", "is_dispensed"]
    search_fields = ["medicine__name"]

    def get_queryset(self):
        """Branch-scoped prescription list."""
        qs = super().get_queryset()

        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)
        if accessible is not None:
            qs = qs.filter(consultation__visit__branch_id__in=accessible)

        return qs

    def _guard(self, rx, roles, message):
        """Reject if the user's role isn't in `roles`, or if the prescription is already dispensed / has a dispense record."""
        if self.request.user.role not in roles:
            raise PermissionDenied(message)
        if rx.is_dispensed or getattr(rx, "dispense", None) is not None:
            raise ValidationError({"detail": "Pharmacy has already processed this prescription, so it can no longer be changed."})

    def perform_update(self, serializer):
        """Edit a prescription. Swapping to a stocked medicine clears the 'unavailable' flag."""
        rx = serializer.instance
        self._guard(rx, PRESCRIPTION_EDIT_ROLES, "Only a doctor, pharmacist or administrator can change a prescription.")

        serializer.validated_data.pop("consultation", None)  # never move a prescription to another consultation

        new_med = serializer.validated_data.get("medicine")
        extra = {}
        if new_med is not None and new_med.id != rx.medicine_id:
            if not new_med.is_visible:
                raise ValidationError({"medicine": "That medicine is hidden and cannot be prescribed."})
            if rx.is_unavailable:  # substituted with something we do stock
                extra = {"is_unavailable": False, "unavailable_reason": "", "unavailable_by": None, "unavailable_at": None}

        serializer.save(**extra)

    def perform_destroy(self, instance):
        """Soft-delete a prescription (doctor / admin only, and only before pharmacy processes it)."""
        self._guard(instance, PRESCRIPTION_DELETE_ROLES, "Only a doctor or administrator can delete a prescription.")
        instance.soft_delete()

    @action(detail=True, methods=["post"], url_path="mark-unavailable")
    def mark_unavailable(self, request, pk=None):
        """Medicine not stocked: skip billing, keep it on the consultation record."""
        rx = self.get_object()
        self._guard(rx, PRESCRIPTION_AVAILABILITY_ROLES, "Only pharmacy staff can mark a medicine as not in stock.")

        reason = (request.data.get("reason") or "").strip() or "Not in stock — please buy at another pharmacy."
        rx.is_unavailable = True
        rx.unavailable_reason = reason[:255]
        rx.unavailable_by = request.user
        rx.unavailable_at = timezone.now()
        rx.save(update_fields=["is_unavailable", "unavailable_reason", "unavailable_by", "unavailable_at"])
        return Response(PrescriptionSerializer(rx).data)

    @action(detail=True, methods=["post"], url_path="restore-availability")
    def restore_availability(self, request, pk=None):
        """Undo mark-unavailable: the medicine can be billed and dispensed again."""
        rx = self.get_object()
        self._guard(rx, PRESCRIPTION_AVAILABILITY_ROLES, "Only pharmacy staff can change this.")

        rx.is_unavailable = False
        rx.unavailable_reason = ""
        rx.unavailable_by = None
        rx.unavailable_at = None
        rx.save(update_fields=["is_unavailable", "unavailable_reason", "unavailable_by", "unavailable_at"])
        return Response(PrescriptionSerializer(rx).data)


# ---- Previous (pre-go-live) consultation records --------------------------
class PreviousConsultationRecordViewSet(BaseModelViewSet):
    """Read-only list of consultations carried over from the old system (created via visit registration only)."""

    queryset = PreviousConsultationRecord.objects.select_related("patient", "recorded_by").all()
    serializer_class = PreviousConsultationRecordSerializer
    filterset_fields = ["patient"]
    pagination_class = None
    http_method_names = ["get", "head", "options"]  # created only through visit registration


def create_previous_records_invoice(patient, visit, record):
    """Records the old bill in this system. No Payment row is created for the part already paid."""
    if record.total_billed <= 0:
        return None

    invoice = Invoice.objects.create(
        patient=patient,
        visit=visit,
        source_type=InvoiceSourceType.PREVIOUS_RECORDS,
        description=f"Previous records balance - ref {record.reference_number} ({record.consultation_date})",
        amount=record.total_billed,
        amount_paid=record.total_paid,
    )
    invoice.recalculate_status()
    return invoice


# ===========================================================================
# 16. LABORATORY
# ===========================================================================
class CanEditLabCatalog(BasePermission):
    """Clinical/lab/admin roles may add or edit lab tests (price, name, visibility)."""

    message = "You are not permitted to add or edit lab tests."

    def has_permission(self, request, view):
        u = request.user
        return bool(u and u.is_authenticated and u.role in LAB_CATALOG_EDIT_ROLES)


class DuplicateLabTestError(APIException):
    """409 returned when quick-adding a lab test whose name already exists."""

    status_code = status.HTTP_409_CONFLICT
    default_detail = "A lab test with this name already exists."
    default_code = "duplicate_lab_test"


class LabTestCatalogViewSet(BaseModelViewSet):
    """Lab test catalogue: read for all staff, add/edit for clinical roles, delete for Super Admin."""

    queryset = LabTestCatalog.objects.all()
    serializer_class = LabTestCatalogSerializer
    permission_classes = [ReadOnlyOrSuperAdmin]  # default: read for all staff, destroy for Super Admin
    search_fields = ["name", "code"]
    pagination_class = None

    AUTOCOMPLETE_BROWSE_LIMIT = 5000
    AUTOCOMPLETE_SEARCH_LIMIT = 50

    def get_permissions(self):
        """Per-action permissions: autocomplete = any login; create/update/quick-add = catalogue editors."""
        if self.action == "autocomplete":
            return [IsAuthenticated()]
        if self.action in ("create", "update", "partial_update", "quick_add"):
            return [IsAuthenticated(), CanEditLabCatalog()]
        return super().get_permissions()

    def get_queryset(self):
        """Active tests only, except editors who must still reach hidden tests when updating."""
        qs = super().get_queryset()
        role = getattr(self.request.user, "role", None)

        # Editors must be able to reach HIDDEN (inactive) tests when editing,
        # otherwise a hidden test could never be made visible again.
        if self.action in ("update", "partial_update") and role in LAB_CATALOG_EDIT_ROLES:
            return qs

        return qs.filter(is_active=True)

    @action(detail=False, methods=["get"], url_path="autocomplete")
    def autocomplete(self, request):
        """
        GET /lab-tests-catalog/autocomplete/?q=<text>&include_hidden=true
        q empty -> browse mode (every active test, A-Z). q given -> name/code match.
        include_hidden is honoured only for roles that may edit the catalog.
        """
        query = request.query_params.get("q", "").strip()
        wants_hidden = request.query_params.get("include_hidden", "").lower() in ("1", "true", "yes")

        results = LabTestCatalog.objects.all()
        if not (wants_hidden and request.user.role in LAB_CATALOG_EDIT_ROLES):
            results = results.filter(is_active=True)
        if query:
            results = results.filter(Q(name__icontains=query) | Q(code__icontains=query))

        results = results.order_by("name")
        limit = self.AUTOCOMPLETE_SEARCH_LIMIT if query else self.AUTOCOMPLETE_BROWSE_LIMIT
        return Response(LabTestCatalogSerializer(results[:limit], many=True).data)

    @action(detail=False, methods=["post"], url_path="quick-add")
    def quick_add(self, request):
        """POST /lab-tests-catalog/quick-add/  { name, price, code? }"""
        serializer = QuickAddLabTestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        d = serializer.validated_data

        # Reject duplicates by name (and say whether the existing one is hidden).
        existing = LabTestCatalog.objects.filter(name__iexact=d["name"]).first()
        if existing:
            if existing.is_active:
                raise DuplicateLabTestError(f'"{existing.name}" already exists. Search for it and select it instead.')
            raise DuplicateLabTestError(f'"{existing.name}" already exists but is hidden. Search for it, click Edit and make it visible.')

        # all_objects so soft-deleted rows still count: `code` is unique at the DB level.
        code = (d.get("code") or "").strip()
        if code:
            if LabTestCatalog.all_objects.filter(code__iexact=code).exists():
                raise ValidationError({"code": "This code is already used. Leave it blank to auto-generate."})
        else:
            # No code supplied: generate a unique "LT-XXXXXX" code (up to 5 attempts).
            for _ in range(5):
                candidate = f"LT-{uuid.uuid4().hex[:6].upper()}"
                if not LabTestCatalog.all_objects.filter(code=candidate).exists():
                    code = candidate
                    break
            else:
                raise ValidationError({"code": "Could not generate a unique code. Please try again."})

        test = LabTestCatalog.objects.create(name=d["name"], price=d["price"], code=code, is_active=True)
        return Response(LabTestCatalogSerializer(test).data, status=status.HTTP_201_CREATED)


class LabOrderViewSet(BaseModelViewSet):
    """
    Lab orders. Creating an order also raises its invoice; orders can be removed
    while unresulted and unpaid; the billed amount can be edited by a doctor/admin.
    """

    queryset = LabOrder.objects.select_related("test", "invoice", "consultation__visit__patient").all()
    serializer_class = LabOrderSerializer
    filterset_class = LabOrderFilter
    search_fields = ["consultation__visit__patient__full_name", "test__name"]

    def perform_create(self, serializer):
        """Save the order and raise a LAB invoice for the test price."""
        order = serializer.save(ordered_by=self.request.user)

        invoice = Invoice.objects.create(
            patient=order.consultation.visit.patient,
            visit=order.consultation.visit,
            source_type=InvoiceSourceType.LAB,
            description=f"Lab Test - {order.test.name}",
            amount=order.test.price,
        )
        order.invoice = invoice
        order.save(update_fields=["invoice"])

    def perform_destroy(self, instance):
        """
        Remove a lab order the doctor added by mistake. Allowed only for
        doctors/admins, only while there is no result yet, and only if
        nothing has been paid on its invoice (otherwise: refund first).
        The invoice is cancelled so it disappears from the patient's bill.
        """
        if self.request.user.role not in CONSULTATION_EDIT_ROLES:
            raise PermissionDenied("Only a doctor or administrator can remove a lab order.")
        if getattr(instance, "result", None) is not None:
            raise ValidationError({"detail": "This test already has a result, so the order can't be removed."})

        with transaction.atomic():
            cancel_invoice_for_removal(instance.invoice)
            instance.soft_delete()

    @action(detail=False, methods=["get"], url_path="pending")
    def pending(self, request):
        """Lab dashboard: orders awaiting collection/processing."""
        orders = self.get_queryset().exclude(status__in=[LabOrderStatus.COMPLETED, LabOrderStatus.CANCELLED])
        return Response(LabOrderSerializer(orders, many=True, context={"request": request}).data)

    @action(detail=True, methods=["post"], url_path="collect")
    def collect(self, request, pk=None):
        """Mark the sample as collected."""
        # Payment is no longer required before collection: the order's
        # `is_paid` flag stays False (and is shown to staff) until settled.
        order = self.get_object()
        order.status = LabOrderStatus.COLLECTED
        order.save(update_fields=["status"])
        return Response(LabOrderSerializer(order, context={"request": request}).data)

    @action(detail=True, methods=["post"], url_path="adjust-amount")
    def adjust_amount(self, request, pk=None):
        """POST /lab-orders/{id}/adjust-amount/  { amount, reason? } — edit what the patient is billed for this test."""
        order = self.get_object()
        adjust_order_invoice_amount(request, order)
        order.refresh_from_db()
        return Response(LabOrderSerializer(order, context={"request": request}).data)


class LabResultViewSet(BaseModelViewSet):
    """Lab results. Saving a result completes the order and notifies the ordering doctor."""

    queryset = LabResult.objects.select_related("lab_order").all()
    serializer_class = LabResultSerializer
    filterset_fields = ["lab_order"]

    def perform_create(self, serializer):
        """Save the result, mark the order COMPLETED and notify the doctor who ordered it."""
        order = serializer.validated_data["lab_order"]

        # No payment gate: results can be entered before the patient pays.

        result = serializer.save(
            technologist=self.request.user,
            completed_at=timezone.now()
        )

        order.status = LabOrderStatus.COMPLETED
        order.save(update_fields=["status"])

        from notifications.services import notify
        from notifications.models import (
            NotificationType,
            NotificationCategory,
            NotificationPriority,
        )

        notify(
            order.ordered_by,
            NotificationType.LAB_RESULTS_READY,
            f"Lab results ready: {order.test.name}",
            f"For patient {order.consultation.visit.patient.full_name}",
            link="/laboratory",
            category=NotificationCategory.CLINICAL,
            priority=NotificationPriority.HIGH,
        )


# Small helper exception so LabResultViewSet.perform_create can short-circuit with 402.
class PermissionDeniedPaymentRequired(APIException):
    """402 'Payment Required'. Currently unused: lab results are no longer payment-gated."""

    status_code = status.HTTP_402_PAYMENT_REQUIRED
    default_detail = "Payment Required. Cannot proceed until the lab order is paid."
    default_code = "payment_required"


# ===========================================================================
# 17. RADIOLOGY
# ===========================================================================
class RadiologyTestCatalogViewSet(BaseModelViewSet):
    """Radiology test catalogue (active tests only)."""

    queryset = RadiologyTestCatalog.objects.filter(is_active=True)
    serializer_class = RadiologyTestCatalogSerializer
    permission_classes = []
    search_fields = ["name", "code"]
    pagination_class = None  # <-- add


class RadiologyOrderViewSet(BaseModelViewSet):
    """
    Radiology orders. Creating an order also raises its invoice; orders can be removed
    while unreported and unpaid; the billed amount can be edited by a doctor/admin.
    """

    queryset = RadiologyOrder.objects.select_related("test", "invoice", "consultation__visit__patient").all()
    serializer_class = RadiologyOrderSerializer
    filterset_class = RadiologyOrderFilter
    search_fields = ["consultation__visit__patient__full_name", "test__name"]

    def perform_create(self, serializer):
        """Save the order and raise a RADIOLOGY invoice for the test price."""
        order = serializer.save(ordered_by=self.request.user)

        invoice = Invoice.objects.create(
            patient=order.consultation.visit.patient,
            visit=order.consultation.visit,
            source_type=InvoiceSourceType.RADIOLOGY,
            description=f"Radiology - {order.test.name}",
            amount=order.test.price,
        )
        order.invoice = invoice
        order.save(update_fields=["invoice"])

    def perform_destroy(self, instance):
        """
        Remove a radiology order the doctor added by mistake. Allowed only
        for doctors/admins, only while there is no report yet, and only if
        nothing has been paid on its invoice (otherwise: refund first).
        The invoice is cancelled so it disappears from the patient's bill.
        """
        if self.request.user.role not in CONSULTATION_EDIT_ROLES:
            raise PermissionDenied("Only a doctor or administrator can remove a radiology order.")
        if getattr(instance, "result", None) is not None:
            raise ValidationError({"detail": "This test already has a report, so the order can't be removed."})

        with transaction.atomic():
            cancel_invoice_for_removal(instance.invoice)
            instance.soft_delete()

    @action(detail=False, methods=["get"], url_path="pending")
    def pending(self, request):
        """Radiology dashboard: orders not yet reported."""
        orders = self.get_queryset().exclude(status__in=[RadiologyOrderStatus.REPORTED, RadiologyOrderStatus.CANCELLED])
        return Response(RadiologyOrderSerializer(orders, many=True, context={"request": request}).data)

    @action(detail=True, methods=["post"], url_path="adjust-amount")
    def adjust_amount(self, request, pk=None):
        """POST /radiology-orders/{id}/adjust-amount/  { amount, reason? } — edit what the patient is billed for this test."""
        order = self.get_object()
        adjust_order_invoice_amount(request, order)
        order.refresh_from_db()
        return Response(RadiologyOrderSerializer(order, context={"request": request}).data)


class RadiologyResultViewSet(BaseModelViewSet):
    """Radiology results. Saving a report marks the order REPORTED."""

    queryset = RadiologyResult.objects.select_related("radiology_order").all()
    serializer_class = RadiologyResultSerializer
    filterset_fields = ["radiology_order"]

    def perform_create(self, serializer):
        """Save the report and mark the order as REPORTED."""
        order = serializer.validated_data["radiology_order"]

        # No payment gate: reports can be filed before the patient pays.
        result = serializer.save(radiologist=self.request.user, completed_at=timezone.now())

        order.status = RadiologyOrderStatus.REPORTED
        order.save(update_fields=["status"])


# ===========================================================================
# 18. PHARMACY / INVENTORY
# ===========================================================================

# ---- Suppliers --------------------------------------------------------------
class SupplierViewSet(BaseModelViewSet):
    """CRUD for medicine suppliers."""

    queryset = Supplier.objects.all()
    serializer_class = SupplierSerializer
    search_fields = ["name", "phone", "email"]


# ---- Medicines --------------------------------------------------------------
class CanEditMedicine(BasePermission):
    """Only clinical/pharmacy/admin roles may edit a medicine (price, details, visibility)."""

    message = "You are not permitted to edit medicines."

    def has_permission(self, request, view):
        u = request.user
        return bool(u and u.is_authenticated and u.role in MEDICINE_EDIT_ROLES)


class DuplicateMedicineError(APIException):
    """409 returned when quick-adding a medicine whose name already exists."""

    status_code = status.HTTP_409_CONFLICT
    default_detail = "A medicine with this name already exists."
    default_code = "duplicate_medicine"


class MedicineViewSet(BaseModelViewSet):
    """
    Medicine catalogue plus per-branch stock tools: autocomplete, low-stock
    list, quick-add (medicine + first batch), branch stock lookup and
    set-stock (stock-take correction).
    """

    pagination_class = AllOrPaginated
    queryset = Medicine.objects.all()
    serializer_class = MedicineSerializer
    filterset_class = MedicineFilter
    search_fields = ["name", "generic_name", "category"]

    # Safety cap when the search box is empty (browse-everything mode).
    AUTOCOMPLETE_BROWSE_LIMIT = 5000
    # Normal cap when the user has typed something.
    AUTOCOMPLETE_SEARCH_LIMIT = 20

    def get_permissions(self):
        """Editing / stock actions need a role from MEDICINE_EDIT_ROLES."""
        if self.action in ("update", "partial_update", "quick_add", "branch_stock", "set_stock"):
            return [IsAuthenticated(), CanEditMedicine()]
        return super().get_permissions()

    def get_queryset(self):
        """Optionally hide non-visible medicines on list (?visible_only=true)."""
        qs = super().get_queryset()
        if self.action == "list" and self.request.query_params.get("visible_only", "").lower() in ("1", "true", "yes"):
            qs = qs.filter(is_visible=True)
        return qs

    # -- helpers ------------------------------------------------------------
    def _stock_branch_id(self, request):
        """Branch whose stock is being created/edited. Never trusts the payload for branch-scoped users."""
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(request.user)

        if accessible is None:  # GROUP_ADMIN / superuser
            branch_id = (
                request.data.get("branch")
                or request.query_params.get("branch")
                or request.headers.get("X-Branch-Context")
                or request.user.branch_id
            )
        else:
            branch_id = request.user.branch_id

        if not branch_id:
            raise ValidationError({"branch": "No branch selected. Pick a branch first."})

        try:
            ok = Branch.objects.filter(pk=branch_id).exists()
        except Exception:
            ok = False
        if not ok:
            raise ValidationError({"branch": "Unknown branch."})

        return branch_id

    @staticmethod
    def _who(user):
        """Short 'Full Name (ROLE)' label used in stock-transaction reasons."""
        return f"{user.get_full_name() or user.username} ({user.role})"

    @staticmethod
    def _with_stock(qs, user):
        """
        Annotate each medicine with `stock_qty` (units on hand at the user's
        accessible branch(es)) in ONE query, instead of one query per medicine.
        Soft-deleted batches are ignored. Does not touch the database schema.
        """
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(user)

        batch_filter = Q(batches__is_deleted=False)
        if accessible is not None:
            batch_filter &= Q(batches__branch_id__in=accessible)

        return qs.annotate(
            stock_qty=Coalesce(Sum("batches__quantity_remaining", filter=batch_filter), 0)
        )

    # -- autocomplete / low stock --------------------------------------------
    @action(detail=False, methods=["get"], url_path="autocomplete")
    def autocomplete(self, request):
        """
        GET /medicines/autocomplete/?q=<text>&include_hidden=true

        * q empty  -> browse mode: every visible medicine, A-Z (capped at
                      AUTOCOMPLETE_BROWSE_LIMIT as a safety net).
        * q given  -> top AUTOCOMPLETE_SEARCH_LIMIT matches on name / generic name.

        Uses a slim serializer and a single annotated query for stock, so the
        number of database queries no longer grows with the number of medicines.
        """
        query = request.query_params.get("q", "").strip()

        results = Medicine.objects.all()
        if query:
            results = results.filter(Q(name__icontains=query) | Q(generic_name__icontains=query))

        # Hidden medicines are only shown to roles that may edit medicines.
        wants_hidden = request.query_params.get("include_hidden", "").lower() in ("1", "true", "yes")
        if not (wants_hidden and request.user.role in MEDICINE_EDIT_ROLES):
            results = results.filter(is_visible=True)

        results = self._with_stock(results, request.user).order_by("name")
        limit = self.AUTOCOMPLETE_SEARCH_LIMIT if query else self.AUTOCOMPLETE_BROWSE_LIMIT

        return Response(MedicineAutocompleteSerializer(results[:limit], many=True).data)

    @action(detail=False, methods=["get"], url_path="low-stock")
    def low_stock(self, request):
        """Medicines at or below their reorder level (computed in the database, not in a Python loop)."""
        low = (
            self._with_stock(Medicine.objects.all(), request.user)
            .filter(stock_qty__lte=F("reorder_level"))
            .order_by("name")
        )
        return Response(MedicineAutocompleteSerializer(low, many=True).data)

    # -- add a missing medicine + its first batch ----------------------------
    @action(detail=False, methods=["post"], url_path="quick-add")
    def quick_add(self, request):
        """Create a missing medicine together with its first stock batch (and a STOCK_IN transaction)."""
        import uuid

        serializer = QuickAddMedicineSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        d = serializer.validated_data
        branch_id = self._stock_branch_id(request)

        # Reject duplicates by name (and say whether the existing one is hidden).
        existing = Medicine.objects.filter(name__iexact=d["name"]).first()
        if existing:
            if existing.is_visible:
                raise DuplicateMedicineError(
                    f'"{existing.name}" already exists. Search for it and select it instead.'
                )
            raise DuplicateMedicineError(
                f'"{existing.name}" already exists but is hidden. Search for it, click Edit and make it visible.'
            )

        # Defaults: auto batch number, and expiry one year out if none given.
        today = timezone.localdate()
        qty = d["quantity"]
        batch_number = (d.get("batch_number") or "").strip() or f"QA-{today:%Y%m%d}-{uuid.uuid4().hex[:5].upper()}"
        expiry = d.get("expiry_date") or (today + timedelta(days=365))

        with transaction.atomic():
            medicine = Medicine.objects.create(
                name=d["name"],
                generic_name=d.get("generic_name", ""),
                category=d.get("category", ""),
                unit=(d.get("unit") or "tablet").strip() or "tablet",
                unit_price=d["unit_price"],
                insurance_price=d.get("insurance_price"),
                reorder_level=d.get("reorder_level", 20),
                is_visible=True,
            )
            batch = MedicineBatch.objects.create(
                medicine=medicine, supplier=None, branch_id=branch_id,
                batch_number=batch_number, quantity_received=qty, quantity_remaining=qty,
                expiry_date=expiry,
            )
            StockTransaction.objects.create(
                medicine=medicine, batch=batch, transaction_type=StockTransactionType.STOCK_IN,
                quantity=qty,
                reason=f"Quick-added by {self._who(request.user)} - to be verified by pharmacy",
                performed_by=request.user,
            )

        return Response(MedicineSerializer(medicine).data, status=status.HTTP_201_CREATED)

    # -- this branch's stock for one medicine ---------------------------------
    @action(detail=True, methods=["get"], url_path="branch-stock")
    def branch_stock(self, request, pk=None):
        """Total quantity of this medicine at the selected branch."""
        medicine = self.get_object()
        branch_id = self._stock_branch_id(request)

        qty = (
            MedicineBatch.objects.filter(medicine=medicine, branch_id=branch_id)
            .aggregate(t=Sum("quantity_remaining"))["t"] or 0
        )
        return Response({"medicine": str(medicine.id), "branch": str(branch_id), "quantity": qty})

    # -- set this branch's stock to an exact number ---------------------------
    @action(detail=True, methods=["post"], url_path="set-stock")
    def set_stock(self, request, pk=None):
        """Set this branch's stock of the medicine to an exact number (stock-take), recording ADJUSTMENT transactions."""
        import uuid

        medicine = self.get_object()

        serializer = SetMedicineStockSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        target = serializer.validated_data["quantity"]
        note = serializer.validated_data.get("reason", "").strip()

        branch_id = self._stock_branch_id(request)
        who = self._who(request.user)
        today = timezone.localdate()

        with transaction.atomic():
            # Lock this branch's batches (earliest expiry first) while we adjust them.
            batches = list(
                MedicineBatch.objects.select_for_update()
                .filter(medicine=medicine, branch_id=branch_id)
                .order_by("expiry_date")
            )
            current = sum(b.quantity_remaining for b in batches)
            delta = target - current

            # Nothing to change.
            if delta == 0:
                return Response({"changed": False, "quantity": current,
                                 "medicine": MedicineSerializer(medicine).data})

            reason = f"Stock set from {current} to {target} by {who}" + (f" - {note}" if note else "")

            if delta > 0:
                # Found more than the system says: record it as its own traceable batch.
                expiry = batches[-1].expiry_date if batches else today + timedelta(days=365)
                batch = MedicineBatch.objects.create(
                    medicine=medicine, supplier=None, branch_id=branch_id,
                    batch_number=f"ADJ-{today:%Y%m%d}-{uuid.uuid4().hex[:5].upper()}",
                    quantity_received=delta, quantity_remaining=delta, expiry_date=expiry,
                )
                StockTransaction.objects.create(
                    medicine=medicine, batch=batch, transaction_type=StockTransactionType.ADJUSTMENT,
                    quantity=delta, reason=reason, performed_by=request.user,
                )
            else:
                # Less than the system says: take it off earliest-expiry batches first (FEFO).
                remaining = -delta
                for b in batches:
                    if remaining <= 0:
                        break

                    take = min(b.quantity_remaining, remaining)
                    if take <= 0:
                        continue

                    b.quantity_remaining -= take
                    b.save(update_fields=["quantity_remaining"])
                    StockTransaction.objects.create(
                        medicine=medicine, batch=b, transaction_type=StockTransactionType.ADJUSTMENT,
                        quantity=-take, reason=reason, performed_by=request.user,
                    )
                    remaining -= take

        return Response({"changed": True, "delta": delta, "quantity": target,
                         "medicine": MedicineSerializer(medicine).data})


# ---- Batches & stock ledger -------------------------------------------------
class MedicineBatchViewSet(BaseModelViewSet):
    """Stock batches (branch-owned): receiving stock, manual quantity edits, and an expiring-soon list."""

    queryset = MedicineBatch.objects.select_related("medicine", "supplier", "branch").all()
    serializer_class = MedicineBatchSerializer
    filterset_class = MedicineBatchFilter
    search_fields = ["medicine__name", "batch_number"]

    def get_queryset(self):
        qs = super().get_queryset()

        # Stock is branch-owned: each hospital's pharmacy is a separate
        # physical pool, so a batch received at one branch never appears
        # (or is dispensable) at another.
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)
        if accessible is not None:
            qs = qs.filter(branch_id__in=accessible)

        return qs

    def perform_create(self, serializer):
        """Receive a new batch: remaining = received, branch set server-side, and a STOCK_IN transaction logged."""
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)

        branch_id = (
            (self.request.data.get("branch") or self.request.user.branch_id)
            if accessible is None else self.request.user.branch_id
        )
        batch = serializer.save(
            quantity_remaining=serializer.validated_data["quantity_received"],
            branch_id=branch_id,
        )

        StockTransaction.objects.create(
            medicine=batch.medicine, batch=batch, transaction_type=StockTransactionType.STOCK_IN,
            quantity=batch.quantity_received, reason="New batch received",
            performed_by=self.request.user,
        )

    def perform_update(self, serializer):
        """Save a batch edit; if the remaining quantity changed, log the difference as an ADJUSTMENT."""
        old_quantity = serializer.instance.quantity_remaining
        batch = serializer.save()

        delta = batch.quantity_remaining - old_quantity
        if delta != 0:
            StockTransaction.objects.create(
                medicine=batch.medicine, batch=batch,
                transaction_type=StockTransactionType.ADJUSTMENT,
                quantity=delta,
                reason=f"Manual stock update by {self.request.user.get_full_name() or self.request.user.username}",
                performed_by=self.request.user,
            )

    @action(detail=False, methods=["get"], url_path="expiring-soon")
    def expiring_soon(self, request):
        """Batches with stock left that expire within the next 30 days."""
        cutoff = date.today() + timedelta(days=30)
        qs = self.get_queryset().filter(
            expiry_date__lte=cutoff,
            expiry_date__gte=date.today(),
            quantity_remaining__gt=0,
        ).order_by("expiry_date")
        return Response(self.get_serializer(qs, many=True).data)


class StockTransactionViewSet(BaseModelViewSet):
    """Stock movement ledger (branch-scoped through the batch). No edits or deletes."""

    queryset = StockTransaction.objects.select_related("medicine", "batch", "batch__branch").all()
    serializer_class = StockTransactionSerializer
    filterset_fields = ["medicine", "transaction_type"]
    http_method_names = ["get", "post", "head", "options"]

    def get_queryset(self):
        """Branch-scoped through the batch's branch."""
        qs = super().get_queryset()

        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)
        if accessible is not None:
            qs = qs.filter(batch__branch_id__in=accessible)

        return qs

    def perform_create(self, serializer):
        """Record who performed the transaction."""
        serializer.save(performed_by=self.request.user)


# ---- Dispensing -------------------------------------------------------------
class PharmacyDispenseViewSet(BaseModelViewSet):
    """
    Two-stage pharmacy dispensing:
      Stage 1 (create)   - prepare a prescription and raise its PHARMACY invoice.
                           If the doctor set a custom line_amount on the prescription,
                           the invoice uses it (scaled if only part is dispensed).
      Stage 2 (complete) - hand over the medicine: pick a batch (FEFO, this
                           branch only) and deduct stock. Payment is NOT required first.
    """

    queryset = PharmacyDispense.objects.select_related(
        "prescription__medicine", "prescription__consultation__visit__branch", "invoice", "batch"
    ).all()
    serializer_class = PharmacyDispenseSerializer
    filterset_fields = ["status", "payment_method"]
    http_method_names = ["get", "post", "head", "options"]

    def get_queryset(self):
        qs = super().get_queryset()

        # Dispenses are branch-owned via the prescribing consultation's
        # visit. Also determines which branch's stock the FEFO batch
        # selection in complete() draws from (see below).
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)
        if accessible is not None:
            qs = qs.filter(prescription__consultation__visit__branch_id__in=accessible)

        return qs

    def create(self, request, *args, **kwargs):
        """Stage 1: prepare the dispense and raise an invoice (custom line amount > insurance price > list price)."""
        serializer = PrepareDispenseSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        prescription = Prescription.objects.select_related(
            "medicine", "consultation__visit__patient", "consultation__visit__branch"
        ).filter(pk=data["prescription"]).first()
        if not prescription:
            raise ValidationError({"prescription": "Prescription not found."})

        if prescription.is_unavailable:
            raise ValidationError({"prescription": "This medicine is marked as not in stock, so it cannot be billed. Restore it first."})

        medicine = prescription.medicine
        quantity = data["quantity_dispensed"]
        payment_method = data["payment_method"]

        # Price for this dispense.
        #   * A custom line amount set by the doctor wins over every list price.
        #     If only part of the prescribed quantity is dispensed, it is scaled
        #     (6 tabs for KES 100, 3 dispensed -> KES 50).
        #   * Otherwise: insurance price (for INSURANCE) or the normal unit price.
        if prescription.line_amount is not None and prescription.quantity:
            line_total = (prescription.line_amount * quantity / prescription.quantity).quantize(Decimal("0.01"))
        else:
            line_total = medicine.price_for_method(payment_method) * quantity

        with transaction.atomic():
            patient = prescription.consultation.visit.patient
            visit = prescription.consultation.visit

            invoice = Invoice.objects.create(
                patient=patient, visit=visit,
                source_type=InvoiceSourceType.PHARMACY,
                description=f"{medicine.name} x{quantity} ({payment_method})",
                amount=line_total,
            )
            dispense = PharmacyDispense.objects.create(
                prescription=prescription, quantity_dispensed=quantity,
                payment_method=payment_method, status="PENDING_PAYMENT",
                invoice=invoice, dispensed_by=request.user,
            )

        return Response(PharmacyDispenseSerializer(dispense).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], url_path="complete")
    def complete(self, request, pk=None):
        """Stage 2: pick a batch (FEFO at this branch), deduct stock, log the transaction and mark the prescription dispensed."""
        dispense = self.get_object()
        if dispense.status != "PENDING_PAYMENT":
            raise ValidationError({"detail": "This dispense is not awaiting completion."})

        # No payment gate: medicine can be handed over before the invoice is
        # settled. The invoice stays UNPAID/PARTIAL and remains collectable
        # later; `invoice_status` / `invoice_balance` on the serializer let
        # staff see it hasn't been paid.

        medicine = dispense.prescription.medicine
        quantity = dispense.quantity_dispensed
        dispense_branch_id = dispense.prescription.consultation.visit.branch_id

        # FEFO batch selection scoped to the branch this dispense belongs
        # to: a prescription filled at Branch A can only draw from Branch
        # A's own stock, never from another branch's batches.
        batch = (
            MedicineBatch.objects.filter(medicine=medicine, branch_id=dispense_branch_id, quantity_remaining__gte=quantity)
            .order_by("expiry_date").first()
        )
        if not batch:
            raise OutOfStockError(f"{medicine.name} is out of stock at this branch.")

        with transaction.atomic():
            batch.quantity_remaining -= quantity
            batch.save(update_fields=["quantity_remaining"])

            StockTransaction.objects.create(
                medicine=medicine, batch=batch, transaction_type=StockTransactionType.STOCK_OUT,
                quantity=quantity, reason=f"Pharmacy dispense - {dispense.prescription.id}",
                performed_by=request.user,
            )

            dispense.batch = batch
            dispense.status = "COMPLETED"
            dispense.completed_by = request.user
            dispense.completed_at = timezone.now()
            dispense.save(update_fields=["batch", "status", "completed_by", "completed_at"])

            dispense.prescription.is_dispensed = True
            dispense.prescription.save(update_fields=["is_dispensed"])

        return Response(PharmacyDispenseSerializer(dispense).data)

    @action(detail=False, methods=["get"], url_path="pending-completion")
    def pending_completion(self, request):
        """Dispenses that are prepared but not yet handed over."""
        # Every prepared dispense is ready to hand over, paid or not; the
        # serializer exposes invoice_status so the UI can flag unpaid ones.
        qs = self.get_queryset().filter(status="PENDING_PAYMENT")
        return Response(PharmacyDispenseSerializer(qs, many=True).data)


class OutOfStockError(APIException):
    """409 raised when no batch at the branch has enough stock for a dispense / sale."""

    status_code = status.HTTP_409_CONFLICT
    default_detail = "Out of Stock. Cannot dispense this medicine."
    default_code = "out_of_stock"


# ===========================================================================
# 19. WALK-IN / OTC PHARMACY SALES (POS)
# ===========================================================================
def otc_sale_snapshot(sale):
    """Plain-JSON picture of a sale, stored before/after every correction."""
    items = OTCSaleItem.objects.filter(sale=sale).select_related("medicine")
    return {
        "customer_name": sale.customer_name,
        "customer_phone": sale.customer_phone,
        "discount": str(sale.discount),
        "subtotal": str(sale.subtotal),
        "total_amount": str(sale.total_amount),
        "amount_paid": str(sale.amount_paid),
        "payment_method": sale.payment_method,
        "reference_number": sale.reference_number,
        "items": [
            {
                "medicine": str(i.medicine_id),
                "medicine_name": i.medicine.name,
                "quantity": i.quantity,
                "unit_price": str(i.unit_price),
                "subtotal": str(i.subtotal),
            }
            for i in items
        ],
    }


class OTCSaleViewSet(BaseModelViewSet):
    """
    Walk-in over-the-counter sales (POS), branch-scoped. Requires an open till.
    Creating a sale deducts stock (FEFO) and tries eTIMS fiscalization;
    sales can later be corrected through the amend action.
    """

    permission_classes = [IsCashierOrAccountant, RequiresOpenTill]
    queryset = OTCSale.objects.prefetch_related("items__medicine").select_related("served_by", "branch").all()
    serializer_class = OTCSaleSerializer
    search_fields = ["sale_number", "customer_name", "customer_phone"]
    http_method_names = ["get", "post", "head", "options"]

    def get_queryset(self):
        """Branch-scoped sales list."""
        qs = super().get_queryset()

        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)
        if accessible is not None:
            qs = qs.filter(branch_id__in=accessible)

        return qs

    def get_serializer_class(self):
        """Use the cart-payload serializer when creating a sale."""
        if self.action == "create":
            return OTCSaleCreateSerializer
        return OTCSaleSerializer

    # -- shared: price one cart line --------------------------------------------
    @staticmethod
    def _price_line(medicine, quantity, line_amount):
        """
        The cashier may override the LINE TOTAL (e.g. 6 x A.P.C for KES 100
        instead of the list price KES 60). With no override we use the normal
        list price (unit_price x quantity).
        """
        if line_amount is None:
            unit_price = medicine.unit_price
            return unit_price, unit_price * quantity
        return (line_amount / quantity).quantize(Decimal("0.01")), line_amount

    # -- create a sale -----------------------------------------------------------
    def create(self, request, *args, **kwargs):
        """Process a full POS cart in one transaction: create the sale, take stock out (FEFO), compute totals, add a QR code."""
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        # Branch is set server-side (GROUP_ADMIN may specify one).
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(request.user)
        sale_branch_id = (
            (request.data.get("branch") or request.user.branch_id)
            if accessible is None else request.user.branch_id
        )

        with transaction.atomic():
            sale = OTCSale.objects.create(
                customer_name=data.get("customer_name", ""),
                customer_phone=data.get("customer_phone", ""),
                discount=data.get("discount", 0),
                payment_method=data["payment_method"],
                reference_number=data.get("reference_number", ""),
                amount_paid=data["amount_paid"],
                served_by=request.user,
                branch_id=sale_branch_id,
            )

            subtotal = Decimal("0")
            for item in data["items"]:
                medicine = item["medicine"]
                quantity = item["quantity"]

                # FEFO scoped to this sale's branch: walk-in stock is
                # drawn from the selling branch's own batches only.
                batch = (
                    MedicineBatch.objects.filter(medicine=medicine, branch_id=sale_branch_id, quantity_remaining__gte=quantity)
                    .order_by("expiry_date").first()
                )
                if not batch:
                    raise OutOfStockError(f"{medicine.name} is out of stock at this branch.")

                unit_price, line_total = self._price_line(medicine, quantity, item.get("line_amount"))

                sale_item = OTCSaleItem.objects.create(
                    sale=sale, medicine=medicine, batch=batch,
                    quantity=quantity, unit_price=unit_price, subtotal=line_total,
                )
                subtotal += sale_item.subtotal

                batch.quantity_remaining -= quantity
                batch.save(update_fields=["quantity_remaining"])

                StockTransaction.objects.create(
                    medicine=medicine, batch=batch, transaction_type=StockTransactionType.STOCK_OUT,
                    quantity=quantity, reason=f"OTC sale {sale.sale_number}",
                    performed_by=request.user,
                )

            sale.subtotal = subtotal
            sale.total_amount = subtotal - sale.discount
            sale.save(update_fields=["subtotal", "total_amount"])

            qr_payload = f"OTC:{sale.sale_number}|AMOUNT:{sale.total_amount}"
            sale.qr_code = generate_qr_code(qr_payload, f"otc_receipt_{sale.sale_number}")
            sale.save(update_fields=["qr_code"])

        # Try to fiscalize with KRA eTIMS; a failure here must never block the sale.
        from etims.services import fiscalize_otc_sale
        try:
            fiscalize_otc_sale(sale, user=request.user)
        except Exception:
            pass

        return Response(
            OTCSaleSerializer(sale, context={"request": request}).data,
            status=status.HTTP_201_CREATED,
        )

    # -- correct a sale that was already processed -------------------------------
    def _require_can_amend(self, request, sale):
        """Accountants/admins may correct any sale; cashiers only their own sales on the same day."""
        user = request.user

        if user.role in OTC_AMEND_ANY_ROLES:
            return

        if user.role == Role.CASHIER:
            if sale.served_by_id != user.id:
                raise PermissionDenied("You can only correct sales that you processed yourself.")
            if timezone.localdate(sale.sold_at) != timezone.localdate():
                raise PermissionDenied(
                    "A cashier can only correct a sale on the day it was made. Ask the accountant or an administrator."
                )
            return

        raise PermissionDenied("You are not permitted to correct sales.")

    @action(detail=True, methods=["post"], url_path="amend")
    def amend(self, request, pk=None):
        """
        POST /otc-sales/{id}/amend/
        Same body as creating a sale, plus a mandatory `reason`.

        The old lines are put back into stock, the corrected lines are taken out
        of stock again (FEFO), the totals are recalculated, and a before/after
        record is kept in OTCSaleAmendment so every correction can be audited.

        NOTE: this does not touch KRA eTIMS. If the original sale was already
        fiscalized, a credit note / re-submission has to be handled separately.
        """
        from api.models import OTCSaleAmendment
        from api.serializers import OTCSaleAmendSerializer

        sale = self.get_object()
        self._require_can_amend(request, sale)

        serializer = OTCSaleAmendSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        with transaction.atomic():
            # Lock the sale and snapshot it before changing anything.
            sale = OTCSale.objects.select_for_update().get(pk=sale.pk)
            before = otc_sale_snapshot(sale)

            # 1) Put the old lines back into the batches they came from.
            for old in list(OTCSaleItem.objects.filter(sale=sale).select_related("medicine")):
                if old.batch_id:
                    batch = MedicineBatch.all_objects.select_for_update().get(pk=old.batch_id)
                    batch.quantity_remaining += old.quantity
                    batch.save(update_fields=["quantity_remaining"])

                    StockTransaction.objects.create(
                        medicine=old.medicine, batch=batch,
                        transaction_type=StockTransactionType.ADJUSTMENT,
                        quantity=old.quantity,
                        reason=f"OTC sale {sale.sale_number} corrected - stock returned",
                        performed_by=request.user,
                    )
                old.soft_delete()

            # 2) Take the corrected lines out of stock (FEFO at the sale's branch).
            subtotal = Decimal("0")
            for item in data["items"]:
                medicine = item["medicine"]
                quantity = item["quantity"]

                batch = (
                    MedicineBatch.objects.filter(medicine=medicine, branch_id=sale.branch_id, quantity_remaining__gte=quantity)
                    .order_by("expiry_date").first()
                )
                if not batch:
                    raise OutOfStockError(f"{medicine.name} is out of stock at this branch.")

                unit_price, line_total = self._price_line(medicine, quantity, item.get("line_amount"))

                new_item = OTCSaleItem.objects.create(
                    sale=sale, medicine=medicine, batch=batch,
                    quantity=quantity, unit_price=unit_price, subtotal=line_total,
                )
                subtotal += new_item.subtotal

                batch.quantity_remaining -= quantity
                batch.save(update_fields=["quantity_remaining"])

                StockTransaction.objects.create(
                    medicine=medicine, batch=batch, transaction_type=StockTransactionType.STOCK_OUT,
                    quantity=quantity, reason=f"OTC sale {sale.sale_number} (corrected)",
                    performed_by=request.user,
                )

            discount = data.get("discount", 0)
            if discount > subtotal:
                raise ValidationError({"discount": f"Discount (KES {discount}) is more than the sale subtotal (KES {subtotal})."})

            # 3) New header + totals.
            sale.customer_name = data.get("customer_name", "")
            sale.customer_phone = data.get("customer_phone", "")
            sale.discount = discount
            sale.payment_method = data["payment_method"]
            sale.reference_number = data.get("reference_number", "")
            sale.amount_paid = data["amount_paid"]
            sale.subtotal = subtotal
            sale.total_amount = subtotal - discount
            sale.amended_at = timezone.now()
            sale.save(update_fields=[
                "customer_name", "customer_phone", "discount", "payment_method",
                "reference_number", "amount_paid", "subtotal", "total_amount", "amended_at",
            ])

            # 4) New QR (same format, so scanning still works) + the audit record.
            qr_payload = f"OTC:{sale.sale_number}|AMOUNT:{sale.total_amount}"
            sale.qr_code = generate_qr_code(qr_payload, f"otc_receipt_{sale.sale_number}")
            sale.save(update_fields=["qr_code"])

            OTCSaleAmendment.objects.create(
                sale=sale, amended_by=request.user, reason=data["reason"],
                before=before, after=otc_sale_snapshot(sale),
            )

        fresh = (
            OTCSale.objects.prefetch_related("items__medicine")
            .select_related("served_by", "branch").get(pk=sale.pk)
        )
        return Response(OTCSaleSerializer(fresh, context={"request": request}).data)

    @action(detail=True, methods=["get"], url_path="amendments")
    def amendments(self, request, pk=None):
        """Correction history for one sale (who, when, why, before/after)."""
        sale = self.get_object()
        return Response([
            {
                "id": str(a.id),
                "amended_by": a.amended_by.get_full_name() if a.amended_by else None,
                "amended_at": a.created_at,
                "reason": a.reason,
                "before": a.before,
                "after": a.after,
            }
            for a in sale.amendments.select_related("amended_by")
        ])

    @action(detail=True, methods=["get"], url_path="receipt")
    def receipt(self, request, pk=None):
        """Structured OTC receipt payload for the frontend to render/print."""
        sale = self.get_object()
        qr_code_url = request.build_absolute_uri(sale.qr_code.url) if sale.qr_code else None

        return Response({
            "hospital_name": sale.branch.name if sale.branch else "Medicore Hospital",
            "sale_number": sale.sale_number,
            "customer_name": sale.customer_name or "Walk-in Customer",
            "customer_phone": sale.customer_phone,
            "served_by": sale.served_by.get_full_name() if sale.served_by else None,
            "items": [
                {
                    "medicine_name": item.medicine.name,
                    "quantity": item.quantity,
                    "unit_price": str(item.unit_price),
                    "subtotal": str(item.subtotal),
                }
                for item in sale.items.all()
            ],
            "subtotal": str(sale.subtotal),
            "discount": str(sale.discount),
            "total_amount": str(sale.total_amount),
            "amount_paid": str(sale.amount_paid),
            "balance": str(sale.balance),
            "payment_method": sale.payment_method,
            "reference_number": sale.reference_number,
            "qr_code_url": qr_code_url,
            "sold_at": sale.sold_at,
            "amended_at": sale.amended_at,
        })


# ===========================================================================
# 20. AUDIT LOG + UNIFIED TRANSACTIONS
# ===========================================================================

# ---- Audit log (read-only, Super Admin or IT Support) ----------------------
class AuditLogViewSet(viewsets.ReadOnlyModelViewSet):
    """Read-only audit trail, visible to IT Support and Super Admin."""

    queryset = AuditLog.objects.select_related("user").all()
    serializer_class = AuditLogSerializer
    permission_classes = [IsITSupportOrSuperAdmin]
    filterset_fields = ["model_name", "action", "user"]
    search_fields = ["object_id", "model_name"]


# ---- Unified transactions (read-only, merges Payment + OTCSale) ------------
class AllTransactionsView(APIView):
    """
    GET /api/transactions/?date_from=&date_to=&source=HOSPITAL|OTC

    Merges hospital billing (Payment) and walk-in pharmacy sales (OTCSale)
    into a single, newest-first feed so "all my money" can be viewed in one
    place. This is purely a read-only aggregation: it does not write to,
    modify, or reroute either model. Payment/Invoice and OTCSale creation
    behave exactly as before; nothing about those flows changes.
    """

    permission_classes = [IsAuthenticated]

    def get(self, request):
        date_from = request.query_params.get("date_from")
        date_to = request.query_params.get("date_to")
        source = request.query_params.get("source")

        rows = []

        # Hospital billing payments.
        if source in (None, "", "HOSPITAL"):
            payments = Payment.objects.select_related("invoice__patient", "cashier").all()
            if date_from:
                payments = payments.filter(paid_at__date__gte=date_from)
            if date_to:
                payments = payments.filter(paid_at__date__lte=date_to)

            for p in payments:
                rows.append({
                    "id": p.id,
                    "source": "HOSPITAL",
                    "reference_number": p.receipt_number,
                    "payer_name": p.invoice.patient.full_name,
                    "amount": p.amount,
                    "method": p.method,
                    "served_by": p.cashier.get_full_name() if p.cashier else None,
                    "occurred_at": p.paid_at,
                })

        # Walk-in OTC pharmacy sales.
        if source in (None, "", "OTC"):
            sales = OTCSale.objects.select_related("served_by").all()
            if date_from:
                sales = sales.filter(sold_at__date__gte=date_from)
            if date_to:
                sales = sales.filter(sold_at__date__lte=date_to)

            for s in sales:
                rows.append({
                    "id": s.id,
                    "source": "OTC",
                    "reference_number": s.sale_number,
                    "payer_name": s.customer_name or "Walk-in Customer",
                    "amount": s.amount_paid,
                    "method": s.payment_method,
                    "served_by": s.served_by.get_full_name() if s.served_by else None,
                    "occurred_at": s.sold_at,
                })

        rows.sort(key=lambda r: r["occurred_at"], reverse=True)
        return Response(TransactionSerializer(rows, many=True).data)


# ===========================================================================
# 21. DASHBOARD & REPORTS
# ===========================================================================

# ---- Main dashboard ---------------------------------------------------------
class DashboardView(APIView):
    """Main dashboard: summary cards plus chart data (revenue, visits, departments, diagnoses, beds, ...)."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        today = date.today()
        todays_visits = Visit.objects.filter(visit_date__date=today)
        todays_payments = Payment.objects.filter(paid_at__date=today)
        todays_otc = OTCSale.objects.filter(sold_at__date=today)

        # ---------------- Existing cards (unchanged) ----------------
        cards = {
            "todays_patients": todays_visits.values("patient").distinct().count(),
            "waiting_patients": QueueEntry.objects.exclude(
                status__in=[QueueStatus.COMPLETED, QueueStatus.CANCELLED]
            ).count(),
            "todays_revenue": str(
                (todays_payments.aggregate(total=Sum("amount"))["total"] or 0)
                + (todays_otc.aggregate(total=Sum("amount_paid"))["total"] or 0)
            ),
            "pending_lab": LabOrder.objects.exclude(
                status__in=[LabOrderStatus.COMPLETED, LabOrderStatus.CANCELLED]
            ).count(),
            "pending_radiology": RadiologyOrder.objects.exclude(
                status__in=[RadiologyOrderStatus.REPORTED, RadiologyOrderStatus.CANCELLED]
            ).count(),
            "todays_consultations": Consultation.objects.filter(started_at__date=today).count(),
            "medicine_stock_alerts": len([m for m in Medicine.objects.all() if m.is_low_stock]),
        }

        # ---------------- Total revenue generated (all-time) ----------------
        all_time_hospital_revenue = Payment.objects.aggregate(t=Sum("amount"))["t"] or Decimal("0")
        all_time_otc_revenue = OTCSale.objects.aggregate(t=Sum("amount_paid"))["t"] or Decimal("0")
        cards["total_revenue_all_time"] = str(all_time_hospital_revenue + all_time_otc_revenue)

        # ---------------- Patients by gender ----------------
        # Assumes Patient has a `gender` field with values like "MALE"/"FEMALE"
        # (adjust the exact choice strings below if your Patient model uses
        # different values, e.g. "M"/"F").
        cards["total_patients"] = Patient.objects.count()
        cards["male_patients"] = Patient.objects.filter(gender__iexact="MALE").count()
        cards["female_patients"] = Patient.objects.filter(gender__iexact="FEMALE").count()

        # ---------------- Invoices: total, paid, unpaid, unpaid amount ----------------
        all_invoices = Invoice.objects.exclude(status=InvoiceStatus.CANCELLED)
        paid_invoices = all_invoices.filter(status=InvoiceStatus.PAID)
        unpaid_invoices = all_invoices.exclude(status=InvoiceStatus.PAID)

        cards["total_invoices"] = all_invoices.count()
        cards["paid_invoices"] = paid_invoices.count()
        cards["unpaid_invoices"] = unpaid_invoices.count()
        cards["unpaid_amount"] = str(
            sum((inv.balance for inv in unpaid_invoices), start=Decimal("0"))
        )

        # ---------------- Doctor / Nurse counts ----------------
        cards["total_doctors"] = User.objects.filter(role=Role.DOCTOR, is_active_staff=True).count()
        cards["total_nurses"] = User.objects.filter(role=Role.NURSE, is_active_staff=True).count()

        # ---------------- Beds: total / occupied ----------------
        # inpatient.Bed confirmed to exist (Bed.objects.count() already
        # verified working via the licensing module). Occupied-status field
        # name is not yet confirmed, so this tries the most common
        # conventions and falls back to None (not a guessed number) if none match.
        total_beds, occupied_beds = self._get_bed_counts()
        cards["total_beds"] = total_beds
        cards["occupied_beds"] = occupied_beds

        # ---------------- Revenue by service/source type ----------------
        # Which service generates the most money: Emergency, OTC, IP, Lab,
        # Radiology, Pharmacy, Consultation, Procedure, etc. Grouped over
        # the invoice's own source_type, using actual amount_paid (real
        # money collected, not just billed).
        revenue_by_source = list(
            Invoice.objects.exclude(status=InvoiceStatus.CANCELLED)
            .values("source_type")
            .annotate(total=Sum("amount_paid"))
            .order_by("-total")
        )
        otc_total_paid = OTCSale.objects.aggregate(t=Sum("amount_paid"))["t"] or Decimal("0")

        revenue_by_service = [
            {"name": r["source_type"], "value": float(r["total"] or 0)} for r in revenue_by_source
        ]
        revenue_by_service.append({"name": "OTC_PHARMACY", "value": float(otc_total_paid)})
        revenue_by_service.sort(key=lambda x: x["value"], reverse=True)
        top_revenue_service = revenue_by_service[0] if revenue_by_service else None

        # ---------------- Most reported/diagnosed case ----------------
        top_diagnoses = list(
            ConsultationDiagnosis.objects.exclude(icd10_code__isnull=True)
            .values("icd10_code__code", "icd10_code__description")
            .annotate(count=Count("id"))
            .order_by("-count")[:10]
        )
        most_reported_case = (
            {
                "code": top_diagnoses[0]["icd10_code__code"],
                "description": top_diagnoses[0]["icd10_code__description"],
                "count": top_diagnoses[0]["count"],
            }
            if top_diagnoses
            else None
        )

        # ---------------- Revenue: last 12 months ----------------
        # Build the first day of each of the last 12 months (oldest first).
        month_starts = []
        year, month = today.year, today.month
        for _ in range(12):
            month_starts.append(date(year, month, 1))
            month -= 1
            if month == 0:
                month = 12
                year -= 1
        month_starts.reverse()

        monthly_revenue = []
        for idx, start in enumerate(month_starts):
            if idx + 1 < len(month_starts):
                end = month_starts[idx + 1] - timedelta(days=1)
            else:
                end = today

            hospital_total = Payment.objects.filter(
                paid_at__date__gte=start, paid_at__date__lte=end
            ).aggregate(t=Sum("amount"))["t"] or Decimal("0")
            otc_total = OTCSale.objects.filter(
                sold_at__date__gte=start, sold_at__date__lte=end
            ).aggregate(t=Sum("amount_paid"))["t"] or Decimal("0")

            monthly_revenue.append({"name": start.strftime("%b %Y"), "value": float(hospital_total + otc_total)})

        # ---------------- Existing 7-day charts (unchanged) ----------------
        last_7_days = [today - timedelta(days=i) for i in range(6, -1, -1)]

        revenue_chart = []
        for d in last_7_days:
            hospital_total = Payment.objects.filter(paid_at__date=d).aggregate(t=Sum("amount"))["t"] or 0
            otc_total = OTCSale.objects.filter(sold_at__date=d).aggregate(t=Sum("amount_paid"))["t"] or 0
            revenue_chart.append({"date": d.isoformat(), "revenue": str(hospital_total + otc_total)})

        visits_chart = [
            {"date": d.isoformat(), "visits": Visit.objects.filter(visit_date__date=d).count()}
            for d in last_7_days
        ]
        department_chart = list(
            Visit.objects.filter(visit_date__date__gte=today - timedelta(days=30))
            .values("department__name").annotate(count=Count("id")).order_by("-count")
        )

        return Response({
            "cards": cards,
            "top_revenue_service": top_revenue_service,
            "most_reported_case": most_reported_case,
            "charts": {
                "revenue": revenue_chart,
                "visits": visits_chart,
                "departments": department_chart,
                "revenue_by_service": revenue_by_service,
                "top_diagnoses": [
                    {"name": f"{d['icd10_code__code']} - {d['icd10_code__description']}", "value": d["count"]}
                    for d in top_diagnoses
                ],
                "monthly_revenue_12m": monthly_revenue,
            },
        })

    def _get_bed_counts(self):
        """
        Returns (total_beds, occupied_beds). Tries common status field
        conventions since the exact Bed model schema hasn't been confirmed
        in this conversation. Returns (count, None) for occupied if no
        recognized status field is found: never guesses a wrong number.
        """
        try:
            from inpatient.models import Bed
        except (ImportError, ModuleNotFoundError):
            return None, None

        try:
            total = Bed.objects.count()
        except Exception:
            return None, None

        occupied = None

        # Try the most likely status field/value conventions in order.
        for field_name, occupied_value in [
            ("status", "OCCUPIED"),
            ("bed_status", "OCCUPIED"),
            ("status", "IN_USE"),
        ]:
            try:
                occupied = Bed.objects.filter(**{f"{field_name}__iexact": occupied_value}).count()
                break
            except Exception:
                continue

        if occupied is None:
            # Fall back to a boolean-style field if present.
            for field_name in ["is_occupied", "occupied"]:
                try:
                    occupied = Bed.objects.filter(**{field_name: True}).count()
                    break
                except Exception:
                    continue

        return total, occupied


# ---- Reports: module-level helpers -----------------------------------------
# Used by ReportsView (patient demographics and disease reports). They live
# outside ReportsView.get() so they don't interrupt its long if/elif chain of
# report types.

# Display order for age-group buckets in charts.
_AGE_GROUP_ORDER = [
    "Children (0-12)", "Teenagers (13-19)", "Youth (20-35)",
    "Adults (36-59)", "Seniors (60+)", "Unknown",
]

# Friendly labels for Patient.gender values.
_GENDER_LABELS = {"MALE": "Male", "FEMALE": "Female", "OTHER": "Other"}


def _age_group(age):
    """Buckets a Patient.age (int or None) into the standard reporting bands."""
    if age is None:
        return "Unknown"
    if age < 13:
        return "Children (0-12)"
    if age < 20:
        return "Teenagers (13-19)"
    if age < 36:
        return "Youth (20-35)"
    if age < 60:
        return "Adults (36-59)"
    return "Seniors (60+)"


def _last_12_months(end):
    """Returns [(year, month), ...] for the 12 calendar months ending at `end`, oldest first."""
    months = []
    y, m = end.year, end.month
    for i in range(11, -1, -1):
        mm = m - i
        yy = y
        while mm <= 0:
            mm += 12
            yy -= 1
        months.append((yy, mm))
    return months


# ---- Reports ----------------------------------------------------------------
class ReportsView(APIView):
    """
    GET /api/reports/?type=daily_revenue|doctor_revenue|department_revenue|patient_statistics
                        |medicine_sales|lab_revenue|radiology_revenue|consultation_revenue|otc_sales
                        |inpatient_revenue|opd_daily|ipd_report|mch_report|revenue_report
                        |drug_consumption|disease_statistics
        &date_from=YYYY-MM-DD&date_to=YYYY-MM-DD

    (Also supported: lab_tech_report, radiologist_report, pharmacist_report,
    mortuary_report, ambulance_report, yearly_revenue_trend,
    patient_demographics, disease_top_12m, disease_monthly_detail.)

    Every report is branch-scoped via get_accessible_branch_ids; each branch of
    the if/elif chain below builds one report and returns it.
    """

    permission_classes = [IsAuthenticated]

    def get(self, request):
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(request.user)
        branch_name = None if accessible is None else (request.user.branch.name if request.user.branch_id else None)

        # Report type + date range (defaults to the last 30 days).
        report_type = request.query_params.get("type", "daily_revenue")
        date_from = request.query_params.get("date_from") or str(date.today() - timedelta(days=30))
        date_to = request.query_params.get("date_to") or str(date.today())

        # These two base querysets feed most of the legacy reports below:
        # filtering them once here covers daily_revenue, doctor_revenue,
        # department_revenue, lab_revenue, radiology_revenue,
        # consultation_revenue, inpatient_revenue, opd_daily, revenue_report.
        payments = Payment.objects.filter(paid_at__date__gte=date_from, paid_at__date__lte=date_to)
        invoices = Invoice.objects.filter(created_at__date__gte=date_from, created_at__date__lte=date_to)
        if accessible is not None:
            payments = payments.filter(branch_id__in=accessible)
            invoices = invoices.filter(branch_id__in=accessible)

        # -------------------------------------------------------------
        # Legacy simple reports (unchanged)
        # -------------------------------------------------------------
        if report_type == "daily_revenue":
            # Revenue per day, split into hospital payments and OTC sales.
            hospital_by_day = {
                row["paid_at__date"]: row["total"] or 0
                for row in payments.values("paid_at__date").annotate(total=Sum("amount"))
            }
            otc_qs = OTCSale.objects.filter(sold_at__date__gte=date_from, sold_at__date__lte=date_to)
            if accessible is not None:
                otc_qs = otc_qs.filter(branch_id__in=accessible)
            otc_by_day = {
                row["sold_at__date"]: row["total"] or 0
                for row in otc_qs.values("sold_at__date").annotate(total=Sum("amount_paid"))
            }

            all_days = sorted(set(hospital_by_day) | set(otc_by_day))
            data = [
                {
                    "date": d.isoformat(),
                    "hospital_total": str(hospital_by_day.get(d, 0)),
                    "otc_total": str(otc_by_day.get(d, 0)),
                    "total": str(hospital_by_day.get(d, 0) + otc_by_day.get(d, 0)),
                }
                for d in all_days
            ]
            return Response({"type": report_type, "date_from": date_from, "date_to": date_to, "branch_name": branch_name, "data": data})

        elif report_type == "doctor_revenue":
            # Consultation revenue collected per doctor.
            data = list(
                invoices.filter(source_type=InvoiceSourceType.CONSULTATION, visit__doctor__isnull=False)
                .values("visit__doctor__first_name", "visit__doctor__last_name")
                .annotate(total=Sum("amount_paid")).order_by("-total")
            )
            return Response({"type": report_type, "date_from": date_from, "date_to": date_to, "branch_name": branch_name, "data": data})

        elif report_type == "department_revenue":
            # Consultation revenue collected per department.
            data = list(
                invoices.filter(source_type=InvoiceSourceType.CONSULTATION)
                .values("visit__department__name").annotate(total=Sum("amount_paid")).order_by("-total")
            )
            return Response({"type": report_type, "date_from": date_from, "date_to": date_to, "branch_name": branch_name, "data": data})

        elif report_type == "patient_statistics":
            # "total_patients" / "new_patients_in_range" read from
            # home_branch: the branch this report's audience actually
            # registers patients at. "total_visits_in_range" reads from
            # visit.branch: the branch that's actually treating patients
            # today, which may include patients who first registered
            # elsewhere (patient records are deliberately group-wide).
            patients_qs = Patient.objects.all()
            new_patients_qs = Patient.objects.filter(created_at__date__gte=date_from, created_at__date__lte=date_to)
            visits_range_qs = Visit.objects.filter(visit_date__date__gte=date_from, visit_date__date__lte=date_to)
            if accessible is not None:
                patients_qs = patients_qs.filter(home_branch_id__in=accessible)
                new_patients_qs = new_patients_qs.filter(home_branch_id__in=accessible)
                visits_range_qs = visits_range_qs.filter(branch_id__in=accessible)

            data = {
                "total_patients": patients_qs.count(),
                "new_patients_in_range": new_patients_qs.count(),
                "total_visits_in_range": visits_range_qs.count(),
            }
            return Response({"type": report_type, "date_from": date_from, "date_to": date_to, "branch_name": branch_name, "data": data})

        elif report_type == "medicine_sales":
            # Quantity dispensed per medicine (prescription dispenses only).
            dispenses_qs = PharmacyDispense.objects.filter(dispensed_at__date__gte=date_from, dispensed_at__date__lte=date_to)
            if accessible is not None:
                dispenses_qs = dispenses_qs.filter(prescription__consultation__visit__branch_id__in=accessible)

            data = list(
                dispenses_qs.values("prescription__medicine__name")
                .annotate(total_qty=Sum("quantity_dispensed")).order_by("-total_qty")
            )
            return Response({"type": report_type, "date_from": date_from, "date_to": date_to, "branch_name": branch_name, "data": data})

        elif report_type == "otc_sales":
            # Quantity and revenue per medicine for walk-in OTC sales.
            otc_items_qs = OTCSaleItem.objects.filter(sale__sold_at__date__gte=date_from, sale__sold_at__date__lte=date_to)
            if accessible is not None:
                otc_items_qs = otc_items_qs.filter(sale__branch_id__in=accessible)

            data = list(
                otc_items_qs.values("medicine__name")
                .annotate(total_qty=Sum("quantity"), total_revenue=Sum("subtotal")).order_by("-total_revenue")
            )
            return Response({"type": report_type, "date_from": date_from, "date_to": date_to, "branch_name": branch_name, "data": data})

        elif report_type == "lab_revenue":
            data = list(invoices.filter(source_type=InvoiceSourceType.LAB).aggregate(total=Sum("amount_paid")).items())
            return Response({"type": report_type, "date_from": date_from, "date_to": date_to, "branch_name": branch_name, "data": data})

        elif report_type == "radiology_revenue":
            data = list(invoices.filter(source_type=InvoiceSourceType.RADIOLOGY).aggregate(total=Sum("amount_paid")).items())
            return Response({"type": report_type, "date_from": date_from, "date_to": date_to, "branch_name": branch_name, "data": data})

        elif report_type == "consultation_revenue":
            data = list(invoices.filter(source_type=InvoiceSourceType.CONSULTATION).aggregate(total=Sum("amount_paid")).items())
            return Response({"type": report_type, "date_from": date_from, "date_to": date_to, "branch_name": branch_name, "data": data})

        elif report_type == "inpatient_revenue":
            data = list(invoices.filter(source_type=InvoiceSourceType.INPATIENT).aggregate(total=Sum("amount_paid")).items())
            return Response({"type": report_type, "date_from": date_from, "date_to": date_to, "branch_name": branch_name, "data": data})

        # -------------------------------------------------------------
        # New analytical reports: cards + charts + summary table
        # -------------------------------------------------------------
        elif report_type == "opd_daily":
            # Outpatient report: visits, unique patients, department / type breakdown, 7-day trend.
            target_date = date_to
            visits_qs = Visit.objects.filter(visit_date__date__gte=date_from, visit_date__date__lte=date_to)
            if accessible is not None:
                visits_qs = visits_qs.filter(branch_id__in=accessible)

            total_visits = visits_qs.count()
            total_patients = visits_qs.values("patient").distinct().count()
            dept_breakdown = list(visits_qs.values("department__name").annotate(count=Count("id")).order_by("-count")[:10])
            consultation_breakdown = list(visits_qs.values("consultation_type").annotate(count=Count("id")).order_by("-count"))
            revenue = payments.filter(invoice__source_type=InvoiceSourceType.CONSULTATION).aggregate(t=Sum("amount"))["t"] or 0

            last_7 = [date.today() - timedelta(days=i) for i in range(6, -1, -1)]
            trend_source = Visit.objects.all()
            if accessible is not None:
                trend_source = trend_source.filter(branch_id__in=accessible)
            trend = [{"name": d.isoformat(), "value": trend_source.filter(visit_date__date=d).count()} for d in last_7]

            data = {
                "cards": [
                    {"label": "Total OPD Visits", "value": total_visits},
                    {"label": "Unique Patients", "value": total_patients},
                    {"label": "Consultation Revenue", "value": f"KES {revenue}"},
                    {"label": "Departments Active", "value": len(dept_breakdown)},
                ],
                "charts": {
                    "by_department": {"title": "Visits by Department", "type": "bar",
                                      "data": [{"name": r["department__name"] or "Unknown", "value": r["count"]} for r in dept_breakdown]},
                    "trend": {"title": "Visits — Last 7 Days", "type": "line", "data": trend},
                    "by_type": {"title": "Consultation Type", "type": "pie",
                                "data": [{"name": r["consultation_type"], "value": r["count"]} for r in consultation_breakdown]},
                },
                "table": list(visits_qs.select_related("patient", "department", "doctor").values(
                    "visit_number", "patient__full_name", "department__name", "status", "visit_date"
                ).order_by("-visit_date")[:200]),
            }
            return Response({"type": report_type, "date_from": date_from, "date_to": date_to, "branch_name": branch_name, **data})

        elif report_type == "ipd_report":
            # Inpatient report: admissions, discharges, average length of stay, ward occupancy.
            from inpatient.models import Admission, AdmissionStatus, Ward

            admissions_qs = Admission.objects.filter(admission_date__date__gte=date_from, admission_date__date__lte=date_to)
            active_qs = Admission.objects.filter(status=AdmissionStatus.ADMITTED)
            discharged_qs = Admission.objects.filter(discharge_date__date__gte=date_from, discharge_date__date__lte=date_to)
            los_source_qs = Admission.objects.filter(status=AdmissionStatus.DISCHARGED, discharge_date__date__gte=date_from, discharge_date__date__lte=date_to)
            wards_qs = Ward.objects.filter(is_active=True)
            if accessible is not None:
                admissions_qs = admissions_qs.filter(visit__branch_id__in=accessible)
                active_qs = active_qs.filter(visit__branch_id__in=accessible)
                discharged_qs = discharged_qs.filter(visit__branch_id__in=accessible)
                los_source_qs = los_source_qs.filter(visit__branch_id__in=accessible)
                wards_qs = wards_qs.filter(branch_id__in=accessible)

            active_count = active_qs.count()
            admitted_in_range = admissions_qs.count()
            discharged_in_range = discharged_qs.count()
            los_list = [a.length_of_stay_days for a in los_source_qs]
            avg_los = round(sum(los_list) / len(los_list), 1) if los_list else 0

            ward_occ = [{"name": w.name, "value": w.occupied_beds} for w in wards_qs]
            type_breakdown = list(admissions_qs.values("admission_type").annotate(count=Count("id")))

            last_7 = [date.today() - timedelta(days=i) for i in range(6, -1, -1)]
            trend_source = Admission.objects.all()
            if accessible is not None:
                trend_source = trend_source.filter(visit__branch_id__in=accessible)
            trend = [{"name": d.isoformat(), "value": trend_source.filter(admission_date__date=d).count()} for d in last_7]

            data = {
                "cards": [
                    {"label": "Active Admissions", "value": active_count},
                    {"label": "Admitted (range)", "value": admitted_in_range},
                    {"label": "Discharged (range)", "value": discharged_in_range},
                    {"label": "Avg Length of Stay", "value": f"{avg_los} days"},
                ],
                "charts": {
                    "occupancy": {"title": "Bed Occupancy by Ward", "type": "bar", "data": ward_occ},
                    "trend": {"title": "Admissions — Last 7 Days", "type": "line", "data": trend},
                    "by_type": {"title": "Admission Type", "type": "pie",
                                "data": [{"name": r["admission_type"], "value": r["count"]} for r in type_breakdown]},
                },
                "table": list(admissions_qs.select_related("patient", "bed__ward").values(
                    "admission_number", "patient__full_name", "bed__ward__name", "admission_type", "status", "admission_date"
                ).order_by("-admission_date")[:200]),
            }
            return Response({"type": report_type, "date_from": date_from, "date_to": date_to, "branch_name": branch_name, **data})

        elif report_type == "mch_report":
            # Maternal & child health report: pregnancies, deliveries, high-risk cases, immunizations.
            # MCH module not branch-scoped in this pass: mch/models.py
            # hasn't been reviewed for a branch field. Left as group-wide.
            from mch.models import AntenatalProfile, DeliveryRecord, ANCVisit, ChildImmunization, PregnancyStatus, ImmunizationStatus

            active_pregnancies = AntenatalProfile.objects.filter(status=PregnancyStatus.ACTIVE).count()
            deliveries_qs = DeliveryRecord.objects.filter(delivery_date__date__gte=date_from, delivery_date__date__lte=date_to)
            deliveries_count = deliveries_qs.count()
            high_risk = AntenatalProfile.objects.filter(high_risk=True, status=PregnancyStatus.ACTIVE).count()
            immunizations_due = ChildImmunization.objects.filter(status=ImmunizationStatus.DUE, due_date__lte=date.today()).count()

            mode_breakdown = list(deliveries_qs.values("mode_of_delivery").annotate(count=Count("id")))
            outcome_breakdown = list(deliveries_qs.values("outcome").annotate(count=Count("id")))

            last_7 = [date.today() - timedelta(days=i) for i in range(6, -1, -1)]
            anc_trend = [{"name": d.isoformat(), "value": ANCVisit.objects.filter(visit_date__date=d).count()} for d in last_7]

            data = {
                "cards": [
                    {"label": "Active Pregnancies", "value": active_pregnancies},
                    {"label": "Deliveries (range)", "value": deliveries_count},
                    {"label": "High Risk Pregnancies", "value": high_risk},
                    {"label": "Immunizations Due", "value": immunizations_due},
                ],
                "charts": {
                    "by_mode": {"title": "Delivery Mode", "type": "pie",
                                "data": [{"name": r["mode_of_delivery"], "value": r["count"]} for r in mode_breakdown]},
                    "anc_trend": {"title": "ANC Visits — Last 7 Days", "type": "line", "data": anc_trend},
                    "outcomes": {"title": "Delivery Outcomes", "type": "bar",
                                 "data": [{"name": r["outcome"], "value": r["count"]} for r in outcome_breakdown]},
                },
                "table": list(deliveries_qs.select_related("profile__mother").values(
                    "delivery_number", "profile__mother__full_name", "mode_of_delivery", "outcome", "delivery_date"
                ).order_by("-delivery_date")[:200]),
            }
            return Response({"type": report_type, "date_from": date_from, "date_to": date_to, "branch_name": branch_name, **data})

        elif report_type == "revenue_report":
            # Overall revenue report: totals, outstanding balance, breakdown by method and source, daily trend.
            total_revenue = payments.aggregate(t=Sum("amount"))["t"] or 0

            outstanding_invoices_qs = Invoice.objects.filter(status__in=["UNPAID", "PARTIAL"])
            if accessible is not None:
                outstanding_invoices_qs = outstanding_invoices_qs.filter(branch_id__in=accessible)
            outstanding_balance = sum((inv.balance for inv in outstanding_invoices_qs))

            method_breakdown = list(payments.values("method").annotate(total=Sum("amount")))
            source_breakdown = list(invoices.values("source_type").annotate(total=Sum("amount_paid")))

            last_7 = [date.today() - timedelta(days=i) for i in range(6, -1, -1)]
            payment_trend_source = Payment.objects.all()
            if accessible is not None:
                payment_trend_source = payment_trend_source.filter(branch_id__in=accessible)
            trend = [
                {"name": d.isoformat(), "value": float(payment_trend_source.filter(paid_at__date=d).aggregate(t=Sum("amount"))["t"] or 0)}
                for d in last_7
            ]

            data = {
                "cards": [
                    {"label": "Total Revenue", "value": f"KES {total_revenue}"},
                    {"label": "Outstanding Balance", "value": f"KES {outstanding_balance}"},
                    {"label": "Total Invoices", "value": invoices.count()},
                    {"label": "Total Payments", "value": payments.count()},
                ],
                "charts": {
                    "by_method": {"title": "Revenue by Payment Method", "type": "pie",
                                  "data": [{"name": r["method"], "value": float(r["total"] or 0)} for r in method_breakdown]},
                    "by_source": {"title": "Revenue by Source", "type": "bar",
                                  "data": [{"name": r["source_type"], "value": float(r["total"] or 0)} for r in source_breakdown]},
                    "trend": {"title": "Daily Revenue", "type": "line", "data": trend},
                },
                "table": list(payments.select_related("invoice", "cashier").values(
                    "receipt_number", "invoice__invoice_number", "amount", "method", "paid_at"
                ).order_by("-paid_at")[:200]),
            }
            return Response({"type": report_type, "date_from": date_from, "date_to": date_to, "branch_name": branch_name, **data})

        elif report_type == "drug_consumption":
            # Drug consumption report: units dispensed (prescriptions + OTC), top medicines, stock transactions.
            dispenses_qs = PharmacyDispense.objects.filter(dispensed_at__date__gte=date_from, dispensed_at__date__lte=date_to)
            otc_qs = OTCSaleItem.objects.filter(sale__sold_at__date__gte=date_from, sale__sold_at__date__lte=date_to)
            stock_txn_qs = StockTransaction.objects.filter(created_at__date__gte=date_from, created_at__date__lte=date_to)
            if accessible is not None:
                dispenses_qs = dispenses_qs.filter(prescription__consultation__visit__branch_id__in=accessible)
                otc_qs = otc_qs.filter(sale__branch_id__in=accessible)
                stock_txn_qs = stock_txn_qs.filter(batch__branch_id__in=accessible)

            total_dispensed_qty = (dispenses_qs.aggregate(t=Sum("quantity_dispensed"))["t"] or 0) + \
                                  (otc_qs.aggregate(t=Sum("quantity"))["t"] or 0)

            # Medicine catalog / low-stock stays a group-wide figure: see
            # the earlier note in this project about current_stock summing
            # across every branch's batches; not resolved in this pass.
            low_stock_count = len([m for m in Medicine.objects.all() if m.is_low_stock])
            stock_transactions_count = stock_txn_qs.count()

            # Combine prescription dispenses and OTC sales into one quantity-per-medicine map.
            combined = {}
            for row in dispenses_qs.values("prescription__medicine__name").annotate(qty=Sum("quantity_dispensed")):
                name = row["prescription__medicine__name"] or "Unknown"
                combined[name] = combined.get(name, 0) + (row["qty"] or 0)
            for row in otc_qs.values("medicine__name").annotate(qty=Sum("quantity")):
                name = row["medicine__name"] or "Unknown"
                combined[name] = combined.get(name, 0) + (row["qty"] or 0)

            top10 = sorted(combined.items(), key=lambda x: -x[1])[:10]
            top_medicine = top10[0][0] if top10 else "—"

            last_7 = [date.today() - timedelta(days=i) for i in range(6, -1, -1)]
            dispense_trend_source = PharmacyDispense.objects.all()
            if accessible is not None:
                dispense_trend_source = dispense_trend_source.filter(prescription__consultation__visit__branch_id__in=accessible)
            trend = [
                {"name": d.isoformat(), "value": dispense_trend_source.filter(dispensed_at__date=d).aggregate(t=Sum("quantity_dispensed"))["t"] or 0}
                for d in last_7
            ]
            txn_type_breakdown = list(stock_txn_qs.values("transaction_type").annotate(count=Count("id")))

            data = {
                "cards": [
                    {"label": "Total Units Dispensed", "value": total_dispensed_qty},
                    {"label": "Top Medicine", "value": top_medicine},
                    {"label": "Low Stock Alerts", "value": low_stock_count},
                    {"label": "Stock Transactions", "value": stock_transactions_count},
                ],
                "charts": {
                    "top10": {"title": "Top 10 Medicines Dispensed", "type": "bar",
                              "data": [{"name": n, "value": q} for n, q in top10]},
                    "trend": {"title": "Pharmacy Dispenses — Last 7 Days", "type": "line", "data": trend},
                    "txn_types": {"title": "Stock Transaction Types", "type": "pie",
                                  "data": [{"name": r["transaction_type"], "value": r["count"]} for r in txn_type_breakdown]},
                },
                "table": [{"medicine": n, "total_quantity": q} for n, q in top10],
            }
            return Response({"type": report_type, "date_from": date_from, "date_to": date_to, "branch_name": branch_name, **data})

        elif report_type == "disease_statistics":
            # Disease statistics: diagnoses in the date range, top diagnoses and categories.
            diagnoses_qs = ConsultationDiagnosis.objects.filter(
                consultation__started_at__date__gte=date_from, consultation__started_at__date__lte=date_to
            )
            month_qs = ConsultationDiagnosis.objects.filter(consultation__started_at__date__gte=date.today().replace(day=1))
            if accessible is not None:
                diagnoses_qs = diagnoses_qs.filter(consultation__visit__branch_id__in=accessible)
                month_qs = month_qs.filter(consultation__visit__branch_id__in=accessible)

            total_diagnoses = diagnoses_qs.count()
            unique_patients = diagnoses_qs.values("consultation__visit__patient").distinct().count()
            top_row = list(diagnoses_qs.values("icd10_code__description").annotate(count=Count("id")).order_by("-count")[:1])
            top_diagnosis = top_row[0]["icd10_code__description"] if top_row else "—"
            this_month_count = month_qs.count()

            top10 = list(
                diagnoses_qs.values("icd10_code__code", "icd10_code__description")
                .annotate(count=Count("id")).order_by("-count")[:10]
            )

            last_7 = [date.today() - timedelta(days=i) for i in range(6, -1, -1)]
            trend_source = ConsultationDiagnosis.objects.all()
            if accessible is not None:
                trend_source = trend_source.filter(consultation__visit__branch_id__in=accessible)
            trend = [
                {"name": d.isoformat(), "value": trend_source.filter(consultation__started_at__date=d).count()}
                for d in last_7
            ]
            category_breakdown = list(
                diagnoses_qs.values("icd10_code__category").annotate(count=Count("id")).order_by("-count")[:8]
            )

            data = {
                "cards": [
                    {"label": "Total Diagnoses", "value": total_diagnoses},
                    {"label": "Unique Patients", "value": unique_patients},
                    {"label": "Top Diagnosis", "value": top_diagnosis},
                    {"label": "Diagnoses This Month", "value": this_month_count},
                ],
                "charts": {
                    "top10": {"title": "Top 10 Diagnoses", "type": "bar",
                              "data": [{"name": r["icd10_code__description"] or r["icd10_code__code"], "value": r["count"]} for r in top10]},
                    "trend": {"title": "Diagnoses — Last 7 Days", "type": "line", "data": trend},
                    "categories": {"title": "By Category", "type": "pie",
                                   "data": [{"name": r["icd10_code__category"] or "Unspecified", "value": r["count"]} for r in category_breakdown]},
                },
                "table": [
                    {"code": r["icd10_code__code"], "description": r["icd10_code__description"], "count": r["count"]}
                    for r in top10
                ],
            }
            return Response({"type": report_type, "date_from": date_from, "date_to": date_to, "branch_name": branch_name, **data})

        elif report_type == "lab_tech_report":
            # Laboratory report: order counts, average turnaround, top tests, status breakdown.
            orders = LabOrder.objects.filter(ordered_at__date__gte=date_from, ordered_at__date__lte=date_to)
            if accessible is not None:
                orders = orders.filter(consultation__visit__branch_id__in=accessible)

            completed = orders.filter(status=LabOrderStatus.COMPLETED)
            avg_turnaround = None
            completed_with_time = [o for o in completed.select_related("result") if hasattr(o, "result") and o.result]
            if completed_with_time:
                deltas = [(o.result.completed_at - o.ordered_at).total_seconds() / 3600 for o in completed_with_time if o.result.completed_at]
                avg_turnaround = round(sum(deltas) / len(deltas), 1) if deltas else None

            data = {
                "cards": [
                    {"label": "Total Orders", "value": orders.count()},
                    {"label": "Completed", "value": completed.count()},
                    {"label": "Pending", "value": orders.exclude(status__in=[LabOrderStatus.COMPLETED, LabOrderStatus.CANCELLED]).count()},
                    {"label": "Avg Turnaround (hrs)", "value": avg_turnaround or "—"},
                ],
                "charts": {
                    "top_tests": {"title": "Top Tests Ordered", "type": "bar",
                                  "data": [{"name": r["test__name"], "value": r["count"]} for r in orders.values("test__name").annotate(count=Count("id")).order_by("-count")[:10]]},
                    "trend": {"title": "Orders — Daily", "type": "line",
                              "data": [{"name": str(d), "value": orders.filter(ordered_at__date=d).count()} for d in sorted(set(o.ordered_at.date() for o in orders))]},
                    "by_status": {"title": "Status Breakdown", "type": "pie",
                                  "data": [{"name": r["status"], "value": r["count"]} for r in orders.values("status").annotate(count=Count("id"))]},
                },
                "table": list(orders.select_related("test").values("test__name", "status", "ordered_at")[:200]),
            }
            return Response({"type": report_type, "date_from": date_from, "date_to": date_to, "branch_name": branch_name, **data})

        elif report_type == "radiologist_report":
            # Radiology report: order counts, reported / awaiting / pending, top tests, status breakdown.
            orders = RadiologyOrder.objects.filter(ordered_at__date__gte=date_from, ordered_at__date__lte=date_to)
            if accessible is not None:
                orders = orders.filter(consultation__visit__branch_id__in=accessible)

            data = {
                "cards": [
                    {"label": "Total Orders", "value": orders.count()},
                    {"label": "Reported", "value": orders.filter(status=RadiologyOrderStatus.REPORTED).count()},
                    {"label": "Awaiting Report", "value": orders.filter(status=RadiologyOrderStatus.DONE).count()},
                    {"label": "Pending Imaging", "value": orders.filter(status=RadiologyOrderStatus.PENDING).count()},
                ],
                "charts": {
                    "top_tests": {"title": "Top Tests Ordered", "type": "bar",
                                  "data": [{"name": r["test__name"], "value": r["count"]} for r in orders.values("test__name").annotate(count=Count("id")).order_by("-count")[:10]]},
                    "trend": {"title": "Orders — Daily", "type": "line",
                              "data": [{"name": str(d), "value": orders.filter(ordered_at__date=d).count()} for d in sorted(set(o.ordered_at.date() for o in orders))]},
                    "by_status": {"title": "Status Breakdown", "type": "pie",
                                  "data": [{"name": r["status"], "value": r["count"]} for r in orders.values("status").annotate(count=Count("id"))]},
                },
                "table": list(orders.select_related("test").values("test__name", "status", "ordered_at")[:200]),
            }
            return Response({"type": report_type, "date_from": date_from, "date_to": date_to, "branch_name": branch_name, **data})

        elif report_type == "pharmacist_report":
            # Pharmacy report: dispenses, low stock, batches expiring within 30 days, OTC sales.
            dispenses = PharmacyDispense.objects.filter(dispensed_at__date__gte=date_from, dispensed_at__date__lte=date_to)
            expiring_batches_qs = MedicineBatch.objects.filter(expiry_date__lte=date.today() + timedelta(days=30), expiry_date__gte=date.today(), quantity_remaining__gt=0)
            otc_sales_qs = OTCSale.objects.filter(sold_at__date__gte=date_from, sold_at__date__lte=date_to)
            stock_txn_qs = StockTransaction.objects.filter(created_at__date__gte=date_from, created_at__date__lte=date_to)
            if accessible is not None:
                dispenses = dispenses.filter(prescription__consultation__visit__branch_id__in=accessible)
                expiring_batches_qs = expiring_batches_qs.filter(branch_id__in=accessible)
                otc_sales_qs = otc_sales_qs.filter(branch_id__in=accessible)
                stock_txn_qs = stock_txn_qs.filter(batch__branch_id__in=accessible)

            low_stock = len([m for m in Medicine.objects.all() if m.is_low_stock])
            expiring_soon = expiring_batches_qs.count()

            data = {
                "cards": [
                    {"label": "Dispensed (range)", "value": dispenses.count()},
                    {"label": "Low Stock Items", "value": low_stock},
                    {"label": "Batches Expiring (30d)", "value": expiring_soon},
                    {"label": "OTC Sales (range)", "value": otc_sales_qs.count()},
                ],
                "charts": {
                    "top_meds": {"title": "Top Medicines Dispensed", "type": "bar",
                                 "data": [{"name": r["prescription__medicine__name"], "value": r["qty"]} for r in dispenses.values("prescription__medicine__name").annotate(qty=Sum("quantity_dispensed")).order_by("-qty")[:10]]},
                    "trend": {"title": "Dispenses — Daily", "type": "line",
                              "data": [{"name": str(d), "value": dispenses.filter(dispensed_at__date=d).count()} for d in sorted(set(x.dispensed_at.date() for x in dispenses))]},
                    "stock_txn": {"title": "Stock Transactions", "type": "pie",
                                  "data": [{"name": r["transaction_type"], "value": r["count"]} for r in stock_txn_qs.values("transaction_type").annotate(count=Count("id"))]},
                },
                "table": list(dispenses.select_related("prescription__medicine").values("prescription__medicine__name", "quantity_dispensed", "dispensed_at")[:200]),
            }
            return Response({"type": report_type, "date_from": date_from, "date_to": date_to, "branch_name": branch_name, **data})

        elif report_type == "mortuary_report":
            # Mortuary report: cases, current storage, releases, average days in storage.
            from mortuary.models import MortuaryAdmission, MortuaryStatus

            cases = MortuaryAdmission.objects.filter(admitted_at__date__gte=date_from, admitted_at__date__lte=date_to)
            in_storage_qs = MortuaryAdmission.objects.filter(status=MortuaryStatus.ADMITTED)
            if accessible is not None:
                cases = cases.filter(compartment__branch_id__in=accessible)
                in_storage_qs = in_storage_qs.filter(compartment__branch_id__in=accessible)

            data = {
                "cards": [
                    {"label": "Cases (range)", "value": cases.count()},
                    {"label": "Currently In Storage", "value": in_storage_qs.count()},
                    {"label": "Released (range)", "value": cases.filter(status=MortuaryStatus.RELEASED).count()},
                    {"label": "Avg Days in Storage", "value": round(sum(c.days_in_storage for c in cases) / cases.count(), 1) if cases.count() else 0},
                ],
                "charts": {
                    "by_source": {"title": "Cases by Source", "type": "bar",
                                  "data": [{"name": r["source"], "value": r["count"]} for r in cases.values("source").annotate(count=Count("id"))]},
                    "trend": {"title": "Admissions — Daily", "type": "line",
                              "data": [{"name": str(d), "value": cases.filter(admitted_at__date=d).count()} for d in sorted(set(c.admitted_at.date() for c in cases))]},
                    "by_status": {"title": "Status Breakdown", "type": "pie",
                                  "data": [{"name": r["status"], "value": r["count"]} for r in cases.values("status").annotate(count=Count("id"))]},
                },
                "table": list(cases.values("case_number", "deceased_name_freetext", "source", "status", "admitted_at")[:200]),
            }
            return Response({"type": report_type, "date_from": date_from, "date_to": date_to, "branch_name": branch_name, **data})

        elif report_type == "ambulance_report":
            # Ambulance report: dispatches by type / status, active dispatches.
            # Ambulance module not branch-scoped in this pass:
            # ambulance/models.py hasn't been reviewed for a branch field.
            # Left as group-wide.
            from ambulance.models import AmbulanceDispatch, DispatchStatus

            dispatches = AmbulanceDispatch.objects.filter(requested_at__date__gte=date_from, requested_at__date__lte=date_to)

            data = {
                "cards": [
                    {"label": "Dispatches (range)", "value": dispatches.count()},
                    {"label": "Completed", "value": dispatches.filter(status=DispatchStatus.COMPLETED).count()},
                    {"label": "Cancelled", "value": dispatches.filter(status=DispatchStatus.CANCELLED).count()},
                    {"label": "Active Now", "value": AmbulanceDispatch.objects.exclude(status__in=[DispatchStatus.COMPLETED, DispatchStatus.CANCELLED]).count()},
                ],
                "charts": {
                    "by_type": {"title": "Dispatches by Type", "type": "bar",
                                "data": [{"name": r["dispatch_type"], "value": r["count"]} for r in dispatches.values("dispatch_type").annotate(count=Count("id"))]},
                    "trend": {"title": "Dispatches — Daily", "type": "line",
                              "data": [{"name": str(d), "value": dispatches.filter(requested_at__date=d).count()} for d in sorted(set(x.requested_at.date() for x in dispatches))]},
                    "by_status": {"title": "Status Breakdown", "type": "pie",
                                  "data": [{"name": r["status"], "value": r["count"]} for r in dispatches.values("status").annotate(count=Count("id"))]},
                },
                "table": list(dispatches.select_related("ambulance").values("dispatch_number", "ambulance__registration_number", "dispatch_type", "status", "requested_at")[:200]),
            }
            return Response({"type": report_type, "date_from": date_from, "date_to": date_to, "branch_name": branch_name, **data})

        elif report_type == "yearly_revenue_trend":
            # Month-by-month revenue (hospital + OTC) for one year (?year=).
            year = int(request.query_params.get("year") or date.today().year)

            month_labels = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
                            "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

            payment_year_qs = Payment.objects.filter(paid_at__year=year)
            otc_year_qs = OTCSale.objects.filter(sold_at__year=year)
            if accessible is not None:
                payment_year_qs = payment_year_qs.filter(branch_id__in=accessible)
                otc_year_qs = otc_year_qs.filter(branch_id__in=accessible)

            hospital_by_month = {
                row["paid_at__month"]: row["total"] or 0
                for row in payment_year_qs.values("paid_at__month").annotate(total=Sum("amount"))
            }
            otc_by_month = {
                row["sold_at__month"]: row["total"] or 0
                for row in otc_year_qs.values("sold_at__month").annotate(total=Sum("amount_paid"))
            }

            data = [
                {
                    "month": month_labels[m - 1],
                    "month_number": m,
                    "hospital_total": str(hospital_by_month.get(m, 0)),
                    "otc_total": str(otc_by_month.get(m, 0)),
                    "total": str(hospital_by_month.get(m, 0) + otc_by_month.get(m, 0)),
                }
                for m in range(1, 13)
            ]

            # Years that actually have data at THIS branch, so the frontend
            # dropdown only offers real options for the current context.
            hospital_years_qs = Payment.objects.all()
            otc_years_qs = OTCSale.objects.all()
            if accessible is not None:
                hospital_years_qs = hospital_years_qs.filter(branch_id__in=accessible)
                otc_years_qs = otc_years_qs.filter(branch_id__in=accessible)
            hospital_years = hospital_years_qs.values_list("paid_at__year", flat=True).distinct()
            otc_years = otc_years_qs.values_list("sold_at__year", flat=True).distinct()
            available_years = sorted(set(list(hospital_years) + list(otc_years)), reverse=True)
            if not available_years:
                available_years = [date.today().year]

            return Response({
                "type": report_type,
                "year": year,
                "branch_name": branch_name,
                "available_years": available_years,
                "data": data,
            })

        elif report_type == "patient_demographics":
            # Patients seen in the date range, grouped by age band and gender.
            # Distinct patients who had a visit inside the selected date range:
            # same range as the rest of the overview charts on this page.
            visit_source = Visit.objects.filter(visit_date__date__gte=date_from, visit_date__date__lte=date_to)
            if accessible is not None:
                visit_source = visit_source.filter(branch_id__in=accessible)
            patient_ids = visit_source.values_list("patient_id", flat=True).distinct()
            patients_qs = Patient.objects.filter(id__in=patient_ids)

            age_counts = {}
            gender_counts = {}
            for p in patients_qs:
                grp = _age_group(p.age)
                age_counts[grp] = age_counts.get(grp, 0) + 1
                gender_counts[p.gender] = gender_counts.get(p.gender, 0) + 1

            age_data = [{"name": g, "value": age_counts[g]} for g in _AGE_GROUP_ORDER if age_counts.get(g)]
            gender_data = [{"name": _GENDER_LABELS.get(g, g), "value": c} for g, c in gender_counts.items()]

            most_common_age_group = max(age_counts.items(), key=lambda x: x[1])[0] if age_counts else "—"

            data = {
                "cards": [
                    {"label": "Patients Seen", "value": patients_qs.count()},
                    {"label": "Most Common Age Group", "value": most_common_age_group},
                    {"label": "Male", "value": gender_counts.get("MALE", 0)},
                    {"label": "Female", "value": gender_counts.get("FEMALE", 0)},
                ],
                "charts": {
                    "age_groups": {"title": "Patients by Age Group", "type": "bar", "data": age_data},
                    "gender": {"title": "Patients by Gender", "type": "pie", "data": gender_data},
                },
            }
            return Response({"type": report_type, "date_from": date_from, "date_to": date_to, "branch_name": branch_name, **data})

        elif report_type == "disease_top_12m":
            # Top 10 diagnosed diseases over a rolling 12-month window.
            # Rolling 12-month window ending today: deliberately ignores
            # date_from/date_to, this chart has no filter of its own.
            months = _last_12_months(date.today())
            start = date(months[0][0], months[0][1], 1)
            end = date.today()

            diagnoses_qs = ConsultationDiagnosis.objects.filter(
                consultation__started_at__date__gte=start, consultation__started_at__date__lte=end
            )
            if accessible is not None:
                diagnoses_qs = diagnoses_qs.filter(consultation__visit__branch_id__in=accessible)

            top = list(
                diagnoses_qs.values("icd10_code__code", "icd10_code__description")
                .annotate(count=Count("id")).order_by("-count")[:10]
            )

            data = {
                "cards": [
                    {"label": "Total Diagnoses (12mo)", "value": diagnoses_qs.count()},
                    {"label": "Top Disease", "value": top[0]["icd10_code__description"] if top else "—"},
                    {"label": "Distinct Diagnoses", "value": diagnoses_qs.values("icd10_code").distinct().count()},
                    {"label": "Period", "value": f"{start.isoformat()} to {end.isoformat()}"},
                ],
                "charts": {
                    "top10": {
                        "title": "Top 10 Diseases — Last 12 Months",
                        "type": "bar",
                        "data": [
                            {
                                "name": r["icd10_code__description"] or r["icd10_code__code"],
                                "code": r["icd10_code__code"],
                                "value": r["count"],
                            }
                            for r in top
                        ],
                    },
                },
            }
            return Response({"type": report_type, "start": start.isoformat(), "end": end.isoformat(), "branch_name": branch_name, **data})

        elif report_type == "disease_monthly_detail":
            # Drill-down for ONE diagnosis in ONE month (?icd10_code=&year=&month=): cases by age group and gender.
            icd10_code = request.query_params.get("icd10_code")
            if not icd10_code:
                return Response({"detail": "icd10_code query param is required."}, status=status.HTTP_400_BAD_REQUEST)

            year = int(request.query_params.get("year") or date.today().year)
            month = int(request.query_params.get("month") or date.today().month)

            diagnoses_qs = ConsultationDiagnosis.objects.filter(
                icd10_code__code=icd10_code,
                consultation__started_at__year=year,
                consultation__started_at__month=month,
            ).select_related("consultation__visit__patient", "icd10_code")
            if accessible is not None:
                diagnoses_qs = diagnoses_qs.filter(consultation__visit__branch_id__in=accessible)

            disease_name = (
                ICD10Code.objects.filter(code=icd10_code).values_list("description", flat=True).first()
                or icd10_code
            )

            age_counts = {}
            gender_counts = {}
            for dgn in diagnoses_qs:
                patient = dgn.consultation.visit.patient
                grp = _age_group(patient.age)
                age_counts[grp] = age_counts.get(grp, 0) + 1
                gender_counts[patient.gender] = gender_counts.get(patient.gender, 0) + 1

            most_affected_age_group = max(age_counts.items(), key=lambda x: x[1])[0] if age_counts else "—"
            age_data = [{"name": g, "value": age_counts[g]} for g in _AGE_GROUP_ORDER if age_counts.get(g)]
            gender_data = [{"name": _GENDER_LABELS.get(g, g), "value": c} for g, c in gender_counts.items()]

            data = {
                "disease": disease_name,
                "icd10_code": icd10_code,
                "year": year,
                "month": month,
                "branch_name": branch_name,
                "cards": [
                    {"label": "Total Cases", "value": diagnoses_qs.count()},
                    {"label": "Most Affected Age Group", "value": most_affected_age_group},
                    {"label": "Male Cases", "value": gender_counts.get("MALE", 0)},
                    {"label": "Female Cases", "value": gender_counts.get("FEMALE", 0)},
                ],
                "charts": {
                    "age_groups": {"title": f"{disease_name} — Cases by Age Group", "type": "bar", "data": age_data},
                    "gender": {"title": f"{disease_name} — Cases by Gender", "type": "pie", "data": gender_data},
                },
            }
            return Response({"type": report_type, **data})

        else:
            return Response({"detail": "Unknown report type."}, status=status.HTTP_400_BAD_REQUEST)


# ===========================================================================
# 22. BILL ADJUSTMENTS: discount / waiver APPROVED by a doctor / accountant / admin
# ===========================================================================
def adjustment_branch_id(request):
    """Branch the approval applies to. Never trusts the payload for branch-scoped users."""
    from branches.permissions import get_accessible_branch_ids
    accessible = get_accessible_branch_ids(request.user)

    if accessible is None:  # GROUP_ADMIN / superuser
        branch_id = (
            request.data.get("branch")
            or request.query_params.get("branch")
            or request.headers.get("X-Branch-Context")
            or request.user.branch_id
        )
    else:
        branch_id = request.user.branch_id

    if not branch_id:
        raise ValidationError({"detail": "No branch selected. Pick a branch first."})

    return branch_id


def outstanding_invoices_at(patient, branch_id):
    """Returns ([unpaid invoices with a balance, oldest first], total outstanding) for a patient at a branch."""
    invoices = (
        Invoice.objects.filter(patient=patient, branch_id=branch_id)
        .exclude(status__in=["PAID", "CANCELLED"])
        .order_by("created_at")
    )
    rows = [inv for inv in invoices if inv.balance > 0]
    return rows, sum((inv.balance for inv in rows), Decimal("0"))


def usable_adjustments(patient, accessible=None, branch_id=None):
    """Approvals the cashier can still apply for this patient (active, unexpired, something left)."""
    qs = (
        BillAdjustmentApproval.objects.filter(
            patient=patient, status=BillAdjustmentStatus.ACTIVE, expires_at__gte=timezone.now(),
        )
        .select_related("patient", "branch", "approved_by")
        .order_by("created_at")
    )
    if branch_id:
        qs = qs.filter(branch_id=branch_id)
    elif accessible is not None:
        qs = qs.filter(branch_id__in=accessible)

    return [a for a in qs if a.is_usable]


class BillAdjustmentApprovalViewSet(BaseModelViewSet):
    """
    Doctor / Accountant / Admin approve a discount or waiver for a patient.
    The cashier never calls this: the approvals reach them automatically
    through the outstanding-invoices endpoint on the Bulk Payment screen.
    """

    queryset = BillAdjustmentApproval.objects.select_related("patient", "branch", "approved_by").all()
    serializer_class = BillAdjustmentApprovalSerializer
    filterset_fields = ["patient", "status"]
    search_fields = ["reference", "patient__full_name", "patient__hospital_number"]
    pagination_class = None
    http_method_names = ["get", "post", "head", "options"]

    def _require_approver(self, request):
        """Only approver roles may use this endpoint."""
        if request.user.role not in ADJUSTMENT_APPROVER_ROLES:
            raise PermissionDenied("Only a doctor, accountant or administrator can approve discounts and waivers.")

    def get_queryset(self):
        """Branch-scoped; ?usable=true limits to active, unexpired approvals."""
        qs = super().get_queryset()

        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)
        if accessible is not None:
            qs = qs.filter(branch_id__in=accessible)

        if self.request.query_params.get("usable", "").lower() in ("1", "true", "yes"):
            qs = qs.filter(status=BillAdjustmentStatus.ACTIVE, expires_at__gte=timezone.now())

        return qs

    def list(self, request, *args, **kwargs):
        """List approvals (approver roles only)."""
        self._require_approver(request)
        return super().list(request, *args, **kwargs)

    def retrieve(self, request, *args, **kwargs):
        """Retrieve one approval (approver roles only)."""
        self._require_approver(request)
        return super().retrieve(request, *args, **kwargs)

    @action(detail=False, methods=["get"], url_path="patient-summary")
    def patient_summary(self, request):
        """
        GET /bill-adjustments/patient-summary/?patient=<uuid>
        The patient's full outstanding bill at this branch (so the doctor can tell
        them what they owe), plus any approvals already on file.
        """
        self._require_approver(request)

        patient_id = request.query_params.get("patient")
        if not patient_id:
            return Response({"detail": "patient query param is required."}, status=status.HTTP_400_BAD_REQUEST)

        patient = Patient.objects.filter(pk=patient_id).first()
        if not patient:
            return Response({"detail": "Patient not found."}, status=status.HTTP_404_NOT_FOUND)

        branch_id = adjustment_branch_id(request)
        rows, total = outstanding_invoices_at(patient, branch_id)
        active = usable_adjustments(patient, branch_id=branch_id)
        already = sum((a.discount_remaining + a.waiver_remaining for a in active), Decimal("0"))

        return Response({
            "patient": {
                "id": str(patient.id), "full_name": patient.full_name,
                "hospital_number": patient.hospital_number, "phone": patient.phone,
            },
            "invoices": InvoiceSerializer(rows, many=True).data,
            "invoice_count": len(rows),
            "total_outstanding": str(total),
            "already_approved": str(already),
            "available_to_adjust": str(max(total - already, Decimal("0"))),
            "approvals": BillAdjustmentApprovalSerializer(active, many=True).data,
        })

    def create(self, request, *args, **kwargs):
        """Approve a discount / waiver for a patient, capped at what they still owe (minus already-approved amounts)."""
        self._require_approver(request)

        serializer = CreateBillAdjustmentSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        d = serializer.validated_data

        patient = Patient.objects.filter(pk=d["patient"]).first()
        if not patient:
            raise ValidationError({"patient": "Patient not found."})

        branch_id = adjustment_branch_id(request)
        _, total = outstanding_invoices_at(patient, branch_id)
        active = usable_adjustments(patient, branch_id=branch_id)
        already = sum((a.discount_remaining + a.waiver_remaining for a in active), Decimal("0"))
        available = total - already

        if total <= 0:
            raise ValidationError({"detail": "This patient has no outstanding balance at this branch."})
        if d["discount"] + d["waiver"] > available:
            raise ValidationError({"detail": (
                f"Discount + waiver (KES {d['discount'] + d['waiver']}) is more than the amount still "
                f"open for adjustment (KES {available}): the patient owes KES {total} and KES {already} "
                f"has already been approved."
            )})

        approval = BillAdjustmentApproval.objects.create(
            patient=patient, branch_id=branch_id, approved_by=request.user,
            discount_amount=d["discount"], waiver_amount=d["waiver"], reason=d["reason"],
        )
        return Response(BillAdjustmentApprovalSerializer(approval).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], url_path="cancel")
    def cancel(self, request, pk=None):
        """Withdraw an approval that has not been (fully) used yet."""
        self._require_approver(request)
        approval = self.get_object()

        if approval.status != BillAdjustmentStatus.ACTIVE:
            raise ValidationError({"detail": "Only an active approval can be cancelled."})

        # A doctor can only withdraw their own; accountants and admins can withdraw any.
        if request.user.role == Role.DOCTOR and approval.approved_by_id != request.user.id:
            raise PermissionDenied("You can only cancel approvals you made yourself.")

        approval.status = BillAdjustmentStatus.CANCELLED
        approval.cancelled_by = request.user
        approval.cancelled_at = timezone.now()
        approval.save(update_fields=["status", "cancelled_by", "cancelled_at"])
        return Response(BillAdjustmentApprovalSerializer(approval).data)


# ===========================================================================
# 23. BULK PAYMENTS + QR VERIFICATION
# ===========================================================================
 
# Roles that may correct ANY bulk payment at their branch, at any time.
# A CASHIER may only correct a payment they processed themselves, on the same day.
BULK_AMEND_ANY_ROLES = (Role.ACCOUNTANT, Role.DOCTOR , Role.CASHIER , Role.SUPER_ADMIN, Role.GROUP_ADMIN)
 
 
def bulk_payment_snapshot(bulk_payment):
    """Plain-JSON picture of a bulk payment, stored before/after every correction."""
    lines = BulkPaymentLine.objects.filter(bulk_payment=bulk_payment).select_related("invoice")
    return {
        "total_amount": str(bulk_payment.total_amount),
        "discount_amount": str(bulk_payment.discount_amount),
        "waiver_amount": str(bulk_payment.waiver_amount),
        "method": bulk_payment.method,
        "reference_number": bulk_payment.reference_number,
        "adjustment_reason": bulk_payment.adjustment_reason,
        "original_total": str(bulk_payment.original_total),
        "balance_remaining": str(bulk_payment.balance_remaining),
        "lines": [
            {
                "invoice": ln.invoice.invoice_number,
                "amount_applied": str(ln.amount_applied),
                "discount_applied": str(ln.discount_applied),
                "waiver_applied": str(ln.waiver_applied),
            }
            for ln in lines
        ],
    }
 
 
# ---- Bulk payments ----------------------------------------------------------
class BulkPaymentViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    """
    Patient-search-first bulk payment flow. Doesn't touch PaymentViewSet or
    InvoiceViewSet: those remain exactly as they are for the existing
    single-invoice Payments.jsx screen.
 
    Processed payments can be corrected afterwards through the `amend` action
    (full before/after audit trail in BulkPaymentAmendment).
    """
 
    permission_classes = [IsCashierOrAccountant, RequiresOpenTill]
    queryset = BulkPayment.objects.select_related("patient", "cashier", "branch", "approval").prefetch_related("lines__invoice", "lines__payment")
    filterset_fields = ["method"]
    search_fields = ["receipt_number", "patient__full_name", "patient__hospital_number", "reference_number"]
 
    def get_queryset(self):
        qs = super().get_queryset()
 
        # BulkPayment.branch is denormalized from the invoices it settles.
        # Applied here so list AND receipt (via get_object) are both
        # branch-restricted: a cashier can't view another branch's combined
        # receipt even by guessing the ID.
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)
        if accessible is not None:
            qs = qs.filter(branch_id__in=accessible)
 
        return qs
 
    # -- outstanding invoices for a patient ---------------------------------------
    @action(detail=False, methods=["get"], url_path="outstanding-invoices")
    def outstanding_invoices(self, request):
        """
        GET /api/bulk-payments/outstanding-invoices/?patient=<uuid>
        Returns every unpaid/partial invoice for a patient plus the running
        total: this is what powers the "search patient, see everything
        they owe" screen. Branch-scoped: only invoices raised at the
        cashier's own accessible branch(es) are shown, since a bulk payment
        can only ever settle invoices belonging to this branch.
        """
        patient_id = request.query_params.get("patient")
        if not patient_id:
            return Response({"detail": "patient query param is required."}, status=status.HTTP_400_BAD_REQUEST)
 
        patient = Patient.objects.filter(pk=patient_id).first()
        if not patient:
            return Response({"detail": "Patient not found."}, status=status.HTTP_404_NOT_FOUND)
 
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(request.user)
 
        invoices = Invoice.objects.filter(patient=patient).exclude(status__in=["PAID", "CANCELLED"]).order_by("created_at")
        if accessible is not None:
            invoices = invoices.filter(branch_id__in=accessible)
 
        outstanding = [inv for inv in invoices if inv.balance > 0]
        total_outstanding = sum((inv.balance for inv in outstanding), start=0)
 
        return Response({
            "patient": {"id": str(patient.id), "full_name": patient.full_name, "hospital_number": patient.hospital_number},
            "invoices": InvoiceSerializer(outstanding, many=True).data,
            "total_outstanding": str(total_outstanding),
            "invoice_count": len(outstanding),
            "adjustment_approvals": BillAdjustmentApprovalSerializer(
                usable_adjustments(patient, accessible=accessible), many=True
            ).data,
        })
 
    # -- process a new bulk payment -----------------------------------------------
    def create(self, request, *args, **kwargs):
        """
        POST /api/bulk-payments/
 
        Same three situations as before (installment / discount / waiver), now with an
        approval step:
          * A CASHIER can only apply a discount/waiver that a doctor/accountant/admin has
            already approved for this patient (apply_approvals=true). The approved amounts
            are consumed here and recorded against the BulkPayment.
          * ACCOUNTANT / SUPER_ADMIN / GROUP_ADMIN can still grant one directly, as before.
        """
        from rest_framework.exceptions import PermissionDenied
 
        serializer = CreateBulkPaymentSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
 
        cash = data["amount"]
        discount = data["discount"]
        waiver = data["waiver"]
        apply_approvals = data["apply_approvals"]
        reason = (data.get("adjustment_reason") or "").strip()
        has_adjustment = discount > 0 or waiver > 0
        direct_ok = request.user.role in BULK_DIRECT_ADJUSTMENT_ROLES
 
        # Who may give a discount / waiver, and whether it needs a prior approval.
        if has_adjustment and request.user.role not in BULK_ADJUSTMENT_ROLES:
            raise PermissionDenied("You are not permitted to grant discounts or waivers.")
        if has_adjustment and not apply_approvals and not direct_ok:
            raise PermissionDenied(
                "A discount or waiver must be approved first. Ask the doctor or an administrator "
                "to approve it on the Bill Adjustments page, then it will appear here automatically."
            )
 
        patient = Patient.objects.filter(pk=data["patient"]).first()
        if not patient:
            raise ValidationError({"patient": "Patient not found."})
 
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(request.user)
 
        # Load the selected invoices (outstanding only, at the user's branch) oldest first.
        invoices_qs = Invoice.objects.filter(id__in=data["invoice_ids"], patient=patient).exclude(status__in=["PAID", "CANCELLED"])
        if accessible is not None:
            invoices_qs = invoices_qs.filter(branch_id__in=accessible)
        invoices = list(invoices_qs.order_by("created_at"))
 
        if not invoices:
            raise ValidationError({"invoice_ids": "No matching outstanding invoices found for this patient at your branch."})
 
        found_ids = {str(inv.id) for inv in invoices}
        requested_ids = {str(i) for i in data["invoice_ids"]}
        if found_ids != requested_ids:
            raise ValidationError({"invoice_ids": "One or more selected invoices are not outstanding invoices at your branch."})
 
        # Payment + discount + waiver can never exceed what is owed.
        total_owed = sum((inv.balance for inv in invoices), start=Decimal("0"))
        if cash + discount + waiver > total_owed:
            raise ValidationError({
                "amount": (
                    f"Payment (KES {cash}) + discount (KES {discount}) + waiver (KES {waiver}) "
                    f"exceeds the total balance of the selected invoices (KES {total_owed})."
                )
            })
 
        # Anything not covered stays open (an installment).
        balance_remaining = total_owed - cash - discount - waiver
 
        with transaction.atomic():
            # ---- consume approved adjustments (locked, oldest first) ----
            used_approvals = []
            if has_adjustment and apply_approvals:
                candidates = list(
                    BillAdjustmentApproval.objects.select_for_update()
                    .filter(
                        patient=patient, status=BillAdjustmentStatus.ACTIVE,
                        expires_at__gte=timezone.now(), branch_id=invoices[0].branch_id,
                    )
                    .order_by("created_at")
                )
 
                need_d, need_w = discount, waiver
                for appr in candidates:
                    take_d = min(need_d, appr.discount_remaining)
                    take_w = min(need_w, appr.waiver_remaining)
                    if take_d <= 0 and take_w <= 0:
                        continue
 
                    appr.discount_used += take_d
                    appr.waiver_used += take_w
                    if appr.discount_remaining <= 0 and appr.waiver_remaining <= 0:
                        appr.status = BillAdjustmentStatus.USED
                    appr.save(update_fields=["discount_used", "waiver_used", "status"])
 
                    used_approvals.append(appr)
                    need_d -= take_d
                    need_w -= take_w
 
                # Anything beyond what was approved is only allowed for roles that can grant directly.
                if (need_d > 0 or need_w > 0) and not direct_ok:
                    raise ValidationError({"detail": (
                        f"Discount/waiver exceeds what was approved (still not covered: "
                        f"discount KES {need_d}, waiver KES {need_w}). Ask the doctor or an "
                        f"administrator to approve the extra amount."
                    )})
 
            # The combined receipt record.
            bulk_payment = BulkPayment.objects.create(
                patient=patient,
                total_amount=cash,
                method=data["method"],
                reference_number=data.get("reference_number", ""),
                cashier=request.user,
                branch_id=invoices[0].branch_id,
                original_total=total_owed,
                discount_amount=discount,
                waiver_amount=waiver,
                adjustment_reason=reason,
                balance_remaining=balance_remaining,
                approval=used_approvals[0] if used_approvals else None,
            )
 
            # Spread discount -> cash -> waiver across the invoices, oldest first.
            left_discount, left_cash, left_waiver = discount, cash, waiver
 
            for invoice in invoices:
                if left_discount <= 0 and left_cash <= 0 and left_waiver <= 0:
                    break
 
                bal = invoice.balance
                if bal <= 0:
                    continue
 
                d = min(left_discount, bal)
                bal -= d
                p = min(left_cash, bal)
                bal -= p
                w = min(left_waiver, bal)
                bal -= w
                if d + p + w <= 0:
                    continue
 
                # A discount / waiver reduces the invoice amount itself.
                adjustment = d + w
                if adjustment > 0:
                    invoice.amount = invoice.amount - adjustment
                    invoice.save(update_fields=["amount"])
 
                # One real Payment row per invoice (may be KES 0 for adjustment-only settlements).
                payment = Payment.objects.create(
                    invoice=invoice,
                    amount=p,
                    method=data["method"],
                    reference_number=data.get("reference_number", "") or ("ADJUSTMENT" if p == 0 else ""),
                    cashier=request.user,
                )
                BulkPaymentLine.objects.create(
                    bulk_payment=bulk_payment,
                    invoice=invoice,
                    payment=payment,
                    amount_applied=p,
                    discount_applied=d,
                    waiver_applied=w,
                )
 
                left_discount -= d
                left_cash -= p
                left_waiver -= w
 
            # QR code that links to the public-ish verification endpoint.
            verification_url = f"{request.build_absolute_uri('/')[:-1]}/api/qr-verify/bulk-payment/{bulk_payment.id}/"
            qr_payload = f"BULK-RECEIPT:{bulk_payment.receipt_number}|VERIFY:{verification_url}"
            bulk_payment.qr_code = generate_qr_code(qr_payload, f"bulk_receipt_{bulk_payment.receipt_number}")
            bulk_payment.save(update_fields=["qr_code"])
 
        return Response(BulkPaymentSerializer(bulk_payment, context={"request": request}).data, status=status.HTTP_201_CREATED)
 
    # -- correct a payment that was already processed -------------------------------
    def _require_can_amend(self, request, bulk_payment):
        """Accountants/admins may correct any payment; cashiers only their own, on the day it was made."""
        user = request.user
 
        if user.role in BULK_AMEND_ANY_ROLES:
            return
 
        if user.role == Role.CASHIER:
            if bulk_payment.cashier_id != user.id:
                raise PermissionDenied("You can only correct payments that you processed yourself.")
            if timezone.localdate(bulk_payment.paid_at) != timezone.localdate():
                raise PermissionDenied(
                    "A cashier can only correct a payment on the day it was made. Ask the accountant or an administrator."
                )
            return
 
        raise PermissionDenied("You are not permitted to correct payments.")
 
    @action(detail=True, methods=["post"], url_path="amend")
    def amend(self, request, pk=None):
        """
        POST /api/bulk-payments/{id}/amend/
        { amount, discount, waiver, adjustment_reason?, method, reference_number?, reason }
 
        How it works (all in ONE database transaction, so it either fully applies or not at all):
          1) Snapshot the payment (audit "before").
          2) REVERSE the old allocation: give back each invoice's discount/waiver and take
             off the cash that had been applied, so every invoice is back to what it owed
             just before the payment.
          3) Re-apply the corrected discount -> cash -> waiver, oldest invoice first,
             exactly like a new bulk payment.
          4) Update the existing Payment / BulkPaymentLine rows IN PLACE (receipt numbers and
             the original payment time are kept), recalculate each invoice's status, then
             write the audit record (who / when / why / before / after).
 
        Rules:
          * Cashiers: only their own payments, same day. Accountant / admins: any payment.
          * Discount / waiver can be changed only by roles that may grant them directly
            (never by a cashier), and not at all when they came from a pre-approval.
          * The invoices cannot be changed, and cancelled invoices block a correction.
          * Payment + discount + waiver can never exceed what the invoices owed.
        """
        serializer = AmendBulkPaymentSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
 
        cash, discount, waiver = data["amount"], data["discount"], data["waiver"]
        has_adjustment = discount > 0 or waiver > 0
 
        bulk_payment = self.get_object()  # branch-scoped through get_queryset()
        self._require_can_amend(request, bulk_payment)
 
        with transaction.atomic():
            # Lock the payment, its lines and the invoices so nobody changes them mid-correction.
            bulk_payment = BulkPayment.objects.select_for_update().get(pk=bulk_payment.pk)
            before = bulk_payment_snapshot(bulk_payment)
 
            lines = list(
                BulkPaymentLine.objects.filter(bulk_payment=bulk_payment).select_related("invoice", "payment")
            )
            if not lines:
                raise ValidationError({"detail": "This payment has no invoice lines to correct."})
 
            invoices = {
                inv.pk: inv
                for inv in Invoice.objects.select_for_update().filter(pk__in=[ln.invoice_id for ln in lines])
            }
            for ln in lines:
                inv = invoices.get(ln.invoice_id)
                if inv is None or inv.status == InvoiceStatus.CANCELLED:
                    raise ValidationError({"detail": (
                        "One of the invoices on this payment has been deleted, so it can't be corrected. "
                        "Contact an administrator."
                    )})
 
            # Discount / waiver may only change for roles that can grant them directly.
            adjustment_changed = (
                discount != bulk_payment.discount_amount or waiver != bulk_payment.waiver_amount
            )
            if adjustment_changed:
                if request.user.role not in BULK_DIRECT_ADJUSTMENT_ROLES:
                    raise PermissionDenied(
                        "You can correct the amount, method and reference, but a change to the discount or "
                        "waiver must be made by the accountant or an administrator."
                    )
                if bulk_payment.approval_id:
                    raise ValidationError({"detail": (
                        "The discount / waiver on this payment came from an approval "
                        f"({bulk_payment.approval.reference}), so it can't be edited here. "
                        "You can still correct the amount, method and reference."
                    )})
 
            adjustment_reason = (data.get("adjustment_reason") or "").strip()
            if has_adjustment and not adjustment_reason and not adjustment_changed:
                adjustment_reason = bulk_payment.adjustment_reason  # unchanged: keep the original wording
            if has_adjustment and not adjustment_reason:
                raise ValidationError({"adjustment_reason": "A reason is required for any discount or waiver."})
            if not has_adjustment:
                adjustment_reason = ""
 
            # ---- 1) reverse the old allocation (in memory first, so a failed check saves nothing) ----
            lines.sort(key=lambda ln: (invoices[ln.invoice_id].created_at, str(ln.pk)))
            paid_before_payment = {}
            total_owed = Decimal("0")
            for ln in lines:
                inv = invoices[ln.invoice_id]
                inv.amount = inv.amount + ln.discount_applied + ln.waiver_applied  # give the discount/waiver back
                paid_before_payment[inv.pk] = inv.amount_paid - ln.amount_applied  # take this payment's cash off
                if paid_before_payment[inv.pk] < 0:
                    raise ValidationError({"detail": (
                        f"Invoice {inv.invoice_number} records less paid than this payment applied. "
                        "Contact an administrator."
                    )})
                total_owed += inv.amount - paid_before_payment[inv.pk]
 
            if cash + discount + waiver > total_owed:
                raise ValidationError({"amount": (
                    f"Payment (KES {cash}) + discount (KES {discount}) + waiver (KES {waiver}) is more than "
                    f"these invoices owed (KES {total_owed})."
                )})
 
            # ---- 2) re-apply discount -> cash -> waiver, oldest invoice first ----
            left_discount, left_cash, left_waiver = discount, cash, waiver
            reference = data.get("reference_number", "")
            now = timezone.now()
 
            for ln in lines:
                inv = invoices[ln.invoice_id]
                bal = inv.amount - paid_before_payment[inv.pk]
 
                d = min(left_discount, bal)
                bal -= d
                p = min(left_cash, bal)
                bal -= p
                w = min(left_waiver, bal)
 
                inv.amount = inv.amount - (d + w)
                inv.amount_paid = paid_before_payment[inv.pk] + p
                inv.save(update_fields=["amount"])
                inv.recalculate_status()  # saves status + amount_paid
 
                if d + p + w <= 0:
                    # Nothing applies to this invoice any more: drop its line and payment row.
                    ln.payment.soft_delete()
                    ln.soft_delete()
                else:
                    # update() keeps the receipt number and original paid_at, and does not
                    # fire payment signals that could double-count the invoice.
                    Payment.objects.filter(pk=ln.payment_id).update(
                        amount=p,
                        method=data["method"],
                        reference_number=reference or ("ADJUSTMENT" if p == 0 else ""),
                        updated_at=now,
                    )
                    ln.amount_applied, ln.discount_applied, ln.waiver_applied = p, d, w
                    ln.save(update_fields=["amount_applied", "discount_applied", "waiver_applied", "updated_at"])
 
                left_discount -= d
                left_cash -= p
                left_waiver -= w
 
            # ---- 3) the combined receipt header + audit record ----
            bulk_payment.total_amount = cash
            bulk_payment.method = data["method"]
            bulk_payment.reference_number = reference
            bulk_payment.discount_amount = discount
            bulk_payment.waiver_amount = waiver
            bulk_payment.adjustment_reason = adjustment_reason
            bulk_payment.original_total = total_owed
            bulk_payment.balance_remaining = total_owed - cash - discount - waiver
            bulk_payment.amended_at = now
            bulk_payment.save(update_fields=[
                "total_amount", "method", "reference_number", "discount_amount", "waiver_amount",
                "adjustment_reason", "original_total", "balance_remaining", "amended_at", "updated_at",
            ])
 
            BulkPaymentAmendment.objects.create(
                bulk_payment=bulk_payment, amended_by=request.user, reason=data["reason"],
                before=before, after=bulk_payment_snapshot(bulk_payment),
            )
 
        fresh = self.get_queryset().get(pk=bulk_payment.pk)
        return Response(BulkPaymentSerializer(fresh, context={"request": request}).data)
 
    @action(detail=True, methods=["get"], url_path="amendments")
    def amendments(self, request, pk=None):
        """Correction history for one payment (who, when, why, before/after)."""
        bulk_payment = self.get_object()
        return Response([
            {
                "id": str(a.id),
                "amended_by": a.amended_by.get_full_name() if a.amended_by else None,
                "amended_at": a.created_at,
                "reason": a.reason,
                "before": a.before,
                "after": a.after,
            }
            for a in bulk_payment.amendments.select_related("amended_by")
        ])
 
    # -- combined receipt + list ----------------------------------------------------
    @action(detail=True, methods=["get"], url_path="receipt")
    def receipt(self, request, pk=None):
        """Combined receipt: every invoice covered by this bulk transaction, with per-service breakdown."""
        bulk_payment = self.get_object()
        return Response(BulkPaymentSerializer(bulk_payment, context={"request": request}).data)
 
    def list(self, request, *args, **kwargs):
        """List bulk payments (paginated when pagination is enabled)."""
        queryset = self.filter_queryset(self.get_queryset())
 
        page = self.paginate_queryset(queryset)
        if page is not None:
            serializer = BulkPaymentSerializer(page, many=True, context={"request": request})
            return self.get_paginated_response(serializer.data)
 
        serializer = BulkPaymentSerializer(queryset, many=True, context={"request": request})
        return Response(serializer.data)
 
 
# ---- QR verification / scan lookup -----------------------------------------
class QRVerifyBulkPaymentView(APIView):
    """
    GET /api/qr-verify/bulk-payment/<id>/
    Public-ish verification endpoint: deliberately allows any authenticated
    staff member (not just cashiers) to verify a receipt's authenticity by
    scanning it, since verification might reasonably happen at any front
    desk or by an auditor. Returns only what's needed to confirm legitimacy,
    not full financial internals.
    """
 
    permission_classes = [IsAuthenticated]
 
    def get(self, request, bulk_payment_id):
        bulk_payment = BulkPayment.objects.filter(pk=bulk_payment_id).first()
        if not bulk_payment:
            return Response({"valid": False, "detail": "No matching bulk payment record found."}, status=404)
 
        return Response({
            "valid": True,
            "receipt_number": bulk_payment.receipt_number,
            "patient_name": bulk_payment.patient.full_name,
            "hospital_number": bulk_payment.patient.hospital_number,
            "total_amount": str(bulk_payment.total_amount),
            "method": bulk_payment.method,
            "cashier_name": bulk_payment.cashier.get_full_name() if bulk_payment.cashier else None,
            "paid_at": bulk_payment.paid_at,
            "invoice_count": bulk_payment.lines.count(),
        })
 
 
class QRScanLookupView(APIView):
    """
    POST /api/qr-scan/  { raw_text }
    Looks up a scanned QR code by its prefix: BULK-RECEIPT:, RECEIPT: (single
    payment) or OTC: (walk-in sale), and returns what it points to.
    """
 
    permission_classes = [IsAuthenticated]
 
    def post(self, request):
        # Support multiple frontend property naming styles
        raw_text = (
            request.data.get("raw_text")
            or request.data.get("qr_data")
            or request.data.get("text")
            or request.data.get("data")
            or ""
        ).strip()
 
        if not raw_text:
            return Response({"detail": "No QR text provided."}, status=400)
 
        # Combined (bulk) payment receipt.
        if raw_text.startswith("BULK-RECEIPT:"):
            receipt_number = raw_text.split("|")[0].replace("BULK-RECEIPT:", "").strip()
            bulk_payment = BulkPayment.objects.filter(receipt_number=receipt_number).first()
            if not bulk_payment:
                return Response({"valid": False, "type": "BULK_PAYMENT", "detail": "No matching bulk payment found."}, status=404)
 
            return Response({
                "valid": True, "type": "BULK_PAYMENT",
                "receipt_number": bulk_payment.receipt_number,
                "patient_name": bulk_payment.patient.full_name,
                "total_amount": str(bulk_payment.total_amount),
                "paid_at": bulk_payment.paid_at,
                "detail_url": f"/billing/bulk-payment/{bulk_payment.id}/receipt",
            })
 
        # Single-invoice payment receipt.
        if raw_text.startswith("RECEIPT:"):
            receipt_number = raw_text.split("|")[0].replace("RECEIPT:", "").strip()
            payment = Payment.objects.filter(receipt_number=receipt_number).first()
            if not payment:
                return Response({"valid": False, "type": "PAYMENT", "detail": "No matching payment found."}, status=404)
 
            return Response({
                "valid": True, "type": "PAYMENT",
                "receipt_number": payment.receipt_number,
                "patient_name": payment.invoice.patient.full_name,
                "amount": str(payment.amount),
                "paid_at": payment.paid_at,
                "detail_url": f"/billing/payments?invoice={payment.invoice_id}",
            })
 
        # Walk-in OTC sale receipt.
        if raw_text.startswith("OTC:"):
            sale_number = raw_text.split("|")[0].replace("OTC:", "").strip()
            sale = OTCSale.objects.filter(sale_number=sale_number).first()
            if not sale:
                return Response({"valid": False, "type": "OTC_SALE", "detail": "No matching OTC sale found."}, status=404)
 
            return Response({
                "valid": True, "type": "OTC_SALE",
                "sale_number": sale.sale_number,
                "customer_name": sale.customer_name or "Walk-in Customer",
                "total_amount": str(sale.total_amount),
                "sold_at": sale.sold_at,
                "detail_url": f"/pharmacy",
            })
 
        return Response({"valid": False, "detail": "QR code format not recognized by this system."}, status=400)
    

# ===========================================================================
# 24. IT SUPPORT DASHBOARD
# ===========================================================================
class ITSupportDashboardView(APIView):
    """IT Support dashboard: ticket, lockout and login-attempt cards plus 7-day ticket trend and breakdown charts."""

    permission_classes = [IsITSupportOrSuperAdmin]

    def get(self, request):
        today = date.today()
        days = [today - timedelta(days=i) for i in range(6, -1, -1)]

        cards = {
            "open_tickets": Ticket.objects.exclude(status__in=[TicketStatus.CLOSED]).count(),
            "critical_tickets": Ticket.objects.filter(priority="CRITICAL").exclude(status=TicketStatus.CLOSED).count(),
            "locked_accounts": AccountLockout.objects.filter(is_locked=True).count(),
            "failed_logins_today": LoginAttempt.objects.filter(status=LoginAttemptStatus.FAILED_PASSWORD, attempted_at__date=today).count(),
            "total_staff_accounts": User.objects.filter(is_active_staff=True, is_deleted=False).count(),
            "security_events_today": SecurityAuditLog.objects.filter(occurred_at__date=today).count(),
        }

        ticket_trend = [{"name": d.isoformat(), "value": Ticket.objects.filter(raised_at__date=d).count()} for d in days]
        ticket_by_category = list(Ticket.objects.exclude(status=TicketStatus.CLOSED).values("category").annotate(count=Count("id")))
        ticket_by_priority = list(Ticket.objects.exclude(status=TicketStatus.CLOSED).values("priority").annotate(count=Count("id")))

        return Response({
            "cards": cards,
            "line": {"title": "Tickets Raised — Last 7 Days", "data": ticket_trend},
            "bar": {"title": "Open Tickets by Category", "data": [{"name": r["category"], "value": r["count"]} for r in ticket_by_category]},
            "pie": {"title": "Open Tickets by Priority", "data": [{"name": r["priority"], "value": r["count"]} for r in ticket_by_priority]},
        })


# ===========================================================================
# 25. OWNER VIEW: REVENUE GENERATED TODAY, PER STAFF MEMBER
# ===========================================================================
# Columns shown in the table, in order. Keys match the "amounts" dict in the response.
STAFF_REVENUE_COLUMNS = [
    ("opd", "Consultation (OPD)"),
    ("lab", "Laboratory"),
    ("radiology", "Radiology"),
    ("pharmacy", "Pharmacy (Rx)"),
    ("procedures", "Procedures"),
    ("ipd", "Inpatient (IPD / Admissions)"),
    ("emergency", "Emergency"),
    ("otc", "OTC Sales"),
    ("other", "Other (MCH etc.)"),
]

# Which table column each invoice source type is counted under (anything else -> "other").
_SOURCE_TO_COLUMN = {
    InvoiceSourceType.CONSULTATION: "opd",
    InvoiceSourceType.LAB: "lab",
    InvoiceSourceType.RADIOLOGY: "radiology",
    InvoiceSourceType.PHARMACY: "pharmacy",
    InvoiceSourceType.PROCEDURE: "procedures",
    InvoiceSourceType.INPATIENT: "ipd",
    InvoiceSourceType.EMERGENCY: "emergency",
}


def can_view_staff_revenue(user):
    """
    Who may see the per-staff revenue table: admins, superusers, and the hospital
    owner even though his account has the DOCTOR role. Add his username to
    settings.HOSPITAL_OWNER_USERNAMES (e.g. ["drowner"]).
    """
    return bool(
        user.is_superuser
        or user.role in (Role.GROUP_ADMIN, Role.SUPER_ADMIN)
        or user.username in getattr(settings, "HOSPITAL_OWNER_USERNAMES", [])
    )


def _invoice_owner_id(inv):
    """
    The staff member an invoice is credited to:
      LAB / RADIOLOGY -> the doctor who ordered the test
      PHARMACY        -> the doctor who wrote the prescription
      PROCEDURE       -> who performed it
      everything else -> the doctor of the visit's consultation (else visit.doctor)
    Returns None when nobody can be identified.
    """
    st = inv.source_type

    if st == InvoiceSourceType.LAB:
        o = next(iter(inv.lab_orders.all()), None)
        if o and o.ordered_by_id:
            return o.ordered_by_id

    elif st == InvoiceSourceType.RADIOLOGY:
        o = next(iter(inv.radiology_orders.all()), None)
        if o and o.ordered_by_id:
            return o.ordered_by_id

    elif st == InvoiceSourceType.PHARMACY:
        d = next(iter(inv.pharmacy_dispenses.all()), None)
        if d and d.prescription.consultation.doctor_id:
            return d.prescription.consultation.doctor_id

    elif st == InvoiceSourceType.PROCEDURE:
        p = next(iter(inv.consultation_procedures.all()), None)
        if p:
            return p.performed_by_id or p.consultation.doctor_id

    visit = inv.visit
    if visit:
        c = getattr(visit, "consultation", None)
        if c and c.doctor_id:
            return c.doctor_id
        return visit.doctor_id

    return None


class StaffRevenueTodayView(APIView):
    """
    GET /api/staff-revenue/today/
    Money generated TODAY, per staff member, split by source (OPD, lab, radiology,
    pharmacy, procedures, IPD, emergency, OTC). "Total" is what was billed today;
    "collected" is what has been paid on those bills. Branch-scoped.
    Owner / admin only.
    """

    permission_classes = [IsAuthenticated]

    def get(self, request):
        if not can_view_staff_revenue(request.user):
            raise PermissionDenied("You are not permitted to view staff revenue.")

        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(request.user)  # None = every branch

        today = timezone.localdate()
        zero = Decimal("0")
        keys = [k for k, _ in STAFF_REVENUE_COLUMNS]
        stats = {}

        def row(uid):
            return stats.setdefault(uid, {
                "amounts": {k: zero for k in keys}, "total": zero, "collected": zero, "actions": 0,
            })

        # ---- 1. Invoices raised today ------------------------------------------
        invoices = (
            Invoice.objects.filter(created_at__date=today)
            .exclude(status=InvoiceStatus.CANCELLED)
            .exclude(source_type=InvoiceSourceType.PREVIOUS_RECORDS)  # old balances are not new revenue
            .select_related("visit__consultation")
            .prefetch_related(
                "lab_orders", "radiology_orders",
                "pharmacy_dispenses__prescription__consultation",
                "consultation_procedures__consultation",
            )
        )
        if accessible is not None:
            invoices = invoices.filter(Q(branch_id__in=accessible) | Q(visit__branch_id__in=accessible))

        for inv in invoices:
            r = row(_invoice_owner_id(inv))
            col = _SOURCE_TO_COLUMN.get(inv.source_type, "other")
            r["amounts"][col] += inv.amount
            r["total"] += inv.amount
            r["collected"] += inv.amount_paid

        # ---- 2. Walk-in OTC sales today (credited to whoever served) -----------
        sales = OTCSale.objects.filter(sold_at__date=today)
        if accessible is not None:
            sales = sales.filter(branch_id__in=accessible)

        for s in sales:
            r = row(s.served_by_id)
            r["amounts"]["otc"] += s.total_amount
            r["total"] += s.total_amount
            r["collected"] += s.amount_paid
            r["actions"] += 1

        # ---- 3. Activity counts: how much each person used the system ----------
        def add_actions(qs, field, branch_path):
            if accessible is not None:
                qs = qs.filter(**{f"{branch_path}__in": accessible})
            for item in qs.values(field).annotate(n=Count("id")):
                if item[field] or item[field] is None:
                    row(item[field])["actions"] += item["n"]

        add_actions(Consultation.objects.filter(started_at__date=today), "doctor_id", "visit__branch_id")
        add_actions(LabOrder.objects.filter(ordered_at__date=today), "ordered_by_id", "consultation__visit__branch_id")
        add_actions(RadiologyOrder.objects.filter(ordered_at__date=today), "ordered_by_id", "consultation__visit__branch_id")
        add_actions(Prescription.objects.filter(created_at__date=today), "consultation__doctor_id", "consultation__visit__branch_id")
        add_actions(ConsultationProcedure.objects.filter(performed_at__date=today), "performed_by_id", "consultation__visit__branch_id")

        # ---- 4. Build the response ---------------------------------------------
        users = {u.id: u for u in User.objects.filter(id__in=[uid for uid in stats if uid])}

        rows, totals = [], {k: zero for k in keys}
        grand_total = grand_collected = zero
        grand_actions = 0

        for uid, r in stats.items():
            u = users.get(uid)
            rows.append({
                "id": str(uid) if uid else None,
                "name": (u.get_full_name() or u.username) if u else "Unattributed / system",
                "role": u.get_role_display() if hasattr(u, "get_role_display") else (u.role if u else ""),
                "amounts": {k: float(v) for k, v in r["amounts"].items()},
                "total": float(r["total"]),
                "collected": float(r["collected"]),
                "actions": r["actions"],
            })
            for k in keys:
                totals[k] += r["amounts"][k]
            grand_total += r["total"]
            grand_collected += r["collected"]
            grand_actions += r["actions"]

        # Biggest earners first; the "unattributed" row always last.
        rows.sort(key=lambda x: (x["id"] is None, -x["total"]))

        top_key = max(keys, key=lambda k: totals[k]) if grand_total > 0 else None
        labels = dict(STAFF_REVENUE_COLUMNS)

        return Response({
            "date": today.isoformat(),
            "columns": [{"key": k, "label": l} for k, l in STAFF_REVENUE_COLUMNS],
            "rows": rows,
            "totals": {
                "amounts": {k: float(v) for k, v in totals.items()},
                "total": float(grand_total),
                "collected": float(grand_collected),
                "actions": grand_actions,
            },
            "top_source": {"key": top_key, "label": labels[top_key], "amount": float(totals[top_key])} if top_key else None,
        })