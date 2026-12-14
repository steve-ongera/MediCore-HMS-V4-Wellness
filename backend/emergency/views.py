#emergency/views.py
from django.db import transaction
from django.utils import timezone
from django.db.models import Q, Prefetch
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.exceptions import ValidationError, NotFound , PermissionDenied
import re
from rest_framework.permissions import IsAuthenticated, BasePermission, SAFE_METHODS
from rest_framework.exceptions import ValidationError, NotFound, PermissionDenied

import uuid
from decimal import Decimal
 
from django.db.models import Q
from rest_framework import serializers
from rest_framework.exceptions import APIException
from rest_framework.permissions import IsAuthenticated, BasePermission

from api.views import (
    BaseModelViewSet, OutOfStockError,
    adjust_order_invoice_amount, cancel_invoice_for_removal,
)
from api.models import (
    Patient, Invoice, MedicineBatch, StockTransaction, StockTransactionType, Role, ICD10Code,
)
from api.serializers import InvoiceSerializer
from api.permissions import ReadOnlyOrSuperAdmin


from rest_framework.parsers import MultiPartParser, FormParser, JSONParser
from api.models import LabTestCatalog
from .models import EmergencyLabOrder, EmergencyLabOrderStatus, EmergencyLabResult
from .serializers import (
    EmergencyLabOrderSerializer, OrderEmergencyLabSerializer,
    EnterEmergencyLabResultSerializer, EmergencyLabResultSerializer,
)

from inpatient.models import Bed, BedStatus, Admission, AdmissionDiagnosis

from .models import (
    EmergencyBay, BayStatus, EmergencyVisit, EmergencyStatus,
    TriageVitals, EmergencyNote, EmergencyProcedureCatalog, EmergencyProcedure,
    EmergencyProcedureStatus, EmergencyMedicationOrder, EmergencyMedicationAdministration,
    EmergencyAdministrationStatus, EmergencyBayCharge, EmergencyDiagnosis,
)
from .serializers import (
    EmergencyBaySerializer, EmergencyVisitSerializer, EmergencyVisitListSerializer,
    RegisterEmergencySerializer, TriageVitalsSerializer, EmergencyNoteSerializer,
    EmergencyProcedureCatalogSerializer, EmergencyProcedureSerializer,
    OrderEmergencyProcedureSerializer, EmergencyMedicationOrderSerializer,
    EmergencyMedicationAdministrationSerializer, DischargeHomeSerializer,
    TransferToAdmissionSerializer, LamaSerializer, DeceasedSerializer,
    AddEmergencyChargeSerializer,
    EmergencyDiagnosisSerializer, AddEmergencyDiagnosisSerializer,
)
from .services import ensure_emergency_visit, raise_emergency_invoice, charge_bay_time, REGISTRATION_FEE


# Everyone authenticated can READ bays; only these roles can create/edit/delete.
EMERGENCY_BAY_ROLES = (
    Role.DOCTOR, Role.NURSE, Role.RECEPTIONIST,
    Role.SUPER_ADMIN, Role.GROUP_ADMIN, Role.IT_SUPPORT_OFFICER,
)


class CanManageEmergencyBays(BasePermission):
    message = "You are not permitted to create or edit emergency bays."

    def has_permission(self, request, view):
        u = request.user
        if not (u and u.is_authenticated):
            return False
        if request.method in SAFE_METHODS:
            return True
        return u.role in EMERGENCY_BAY_ROLES


def _natural_key(text):
    return [int(p) if p.isdigit() else p.lower() for p in re.split(r"(\d+)", text or "")]


class EmergencyBayViewSet(BaseModelViewSet):
    queryset = EmergencyBay.objects.filter(is_active=True).select_related("branch")
    serializer_class = EmergencyBaySerializer
    permission_classes = [CanManageEmergencyBays]
    filterset_fields = ["zone", "status"]
    http_method_names = ["get", "post", "patch", "delete", "head", "options"]

    def get_queryset(self):
        qs = super().get_queryset()
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)
        if accessible is not None:
            qs = qs.filter(branch_id__in=accessible)
        return qs

    def _branch_id(self):
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)
        if accessible is None:  # GROUP_ADMIN / superuser
            branch_id = (
                self.request.data.get("branch")
                or self.request.headers.get("X-Branch-Context")
                or self.request.user.branch_id
            )
        else:
            branch_id = self.request.user.branch_id  # never trust the payload
        if not branch_id:
            raise ValidationError({"branch": "No branch selected. Pick a branch first."})
        return branch_id

    def _assert_unique(self, bay_number, branch_id, exclude_id=None):
        qs = EmergencyBay.objects.filter(branch_id=branch_id, bay_number__iexact=bay_number)
        if exclude_id:
            qs = qs.exclude(pk=exclude_id)
        if qs.exists():
            raise ValidationError({"bay_number": f'Bay "{bay_number}" already exists at this branch.'})

    def perform_create(self, serializer):
        branch_id = self._branch_id()
        self._assert_unique(serializer.validated_data["bay_number"], branch_id)
        serializer.save(branch_id=branch_id)

    def perform_update(self, serializer):
        inst = serializer.instance
        number = serializer.validated_data.get("bay_number", inst.bay_number)
        self._assert_unique(number, inst.branch_id, exclude_id=inst.pk)
        serializer.save(branch_id=inst.branch_id)  # a bay never changes branch

    def _has_active_patient(self, bay):
        return bay.emergency_visits.filter(status=EmergencyStatus.IN_ED).exists()

    def perform_destroy(self, instance):
        if instance.status == BayStatus.OCCUPIED or self._has_active_patient(instance):
            raise ValidationError({
                "detail": f"Cannot delete Bay {instance.bay_number}: a patient is still in it. "
                          f"Discharge or transfer the patient first."
            })
        instance.soft_delete()  # past ED visits keep their bay reference and history

    @action(detail=False, methods=["get"], url_path="available")
    def available(self, request):
        qs = self.get_queryset().filter(status=BayStatus.AVAILABLE)
        return Response(EmergencyBaySerializer(qs, many=True).data)

    @action(detail=False, methods=["get"], url_path="overview")
    def overview(self, request):
        """Every bay with the patient currently in it - powers the Bays tab."""
        bays = sorted(self.get_queryset(), key=lambda b: (b.zone, _natural_key(b.bay_number)))
        return Response(EmergencyBaySerializer(bays, many=True).data)

    @action(detail=True, methods=["post"], url_path="set-status")
    def set_status(self, request, pk=None):
        """Turnover: AVAILABLE <-> CLEANING. Occupied status is controlled by registration/disposition."""
        bay = self.get_object()
        new_status = request.data.get("status")
        if new_status not in (BayStatus.AVAILABLE, BayStatus.CLEANING):
            raise ValidationError({"status": "Status must be AVAILABLE or CLEANING."})
        if bay.status == BayStatus.OCCUPIED and self._has_active_patient(bay):
            raise ValidationError({"detail": "This bay is occupied. It frees up when the patient is discharged or transferred."})
        bay.status = new_status
        bay.save(update_fields=["status"])
        return Response(EmergencyBaySerializer(bay).data)



class EmergencyVisitViewSet(BaseModelViewSet):
    queryset = EmergencyVisit.objects.select_related("patient", "bay", "attending_doctor", "visit", "visit__branch").all()
    filterset_fields = ["status", "triage_level", "arrival_mode"]
    search_fields = ["visit_number", "patient__full_name", "patient__hospital_number"]

    def get_queryset(self):
        qs = super().get_queryset()

        # The detail serializer nests the medication orders, and each order
        # exposes unit_price / total_amount / is_locked. Load the medicine, the
        # prescriber and the administrations up front so a visit with N orders
        # costs a fixed number of queries instead of 2-3 per order. Lab orders
        # also load their test and invoice (for the billed amount). The list /
        # and active endpoints use the light serializer, so they skip this.
        if self.action not in ("list", "active"):
                qs = qs.prefetch_related(
            Prefetch(
                "medication_orders",
                queryset=EmergencyMedicationOrder.objects.select_related("medicine", "ordered_by")
                .prefetch_related("administrations"),
            ),
            "vitals", "notes", "bay_charges", "diagnoses",
            "procedures__procedure", "procedures__invoice", "procedures__ordered_by",
            "lab_orders__test", "lab_orders__invoice", "lab_orders__result", "lab_orders__ordered_by",
        )
        # EmergencyVisit has no branch field of its own, so it is derived through
        # visit.branch. Applied here so it covers list, active, retrieve, and every
        # detail action via get_object().
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)
        if accessible is not None:  # None = GROUP_ADMIN/superuser, sees every branch
            qs = qs.filter(visit__branch_id__in=accessible)
        return qs

    def get_serializer_class(self):
        if self.action == "list":
            return EmergencyVisitListSerializer
        return EmergencyVisitSerializer

    def create(self, request, *args, **kwargs):
        serializer = RegisterEmergencySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        patient = Patient.objects.filter(pk=data["patient"]).first()
        if not patient:
            raise ValidationError({"patient": "Patient not found."})

        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(request.user)

        bay = None
        if data.get("bay"):
            # A branch-scoped user can only pick a bay at their own branch.
            bay_qs = EmergencyBay.objects.filter(pk=data["bay"])
            if accessible is not None:
                bay_qs = bay_qs.filter(branch_id__in=accessible)
            bay = bay_qs.first()
            if not bay:
                raise ValidationError({"bay": "Bay not found."})
            if bay.status != BayStatus.AVAILABLE:
                raise ValidationError({"bay": "Bay is not available."})

        with transaction.atomic():
            visit = ensure_emergency_visit(patient, registered_by=request.user)

            # An ED encounter belongs to the hospital actually treating the
            # patient right now, never the patient's home_branch.
            if accessible is None:
                # GROUP_ADMIN registering directly: respect an explicit branch if sent.
                branch_id = request.data.get("branch") or request.user.branch_id
            else:
                branch_id = request.user.branch_id
            if branch_id and visit.branch_id != branch_id:
                visit.branch_id = branch_id
                visit.save(update_fields=["branch"])

            ed_visit = EmergencyVisit.objects.create(
                patient=patient,
                visit=visit,
                bay=bay,
                triage_level=data.get("triage_level"),
                arrival_mode=data.get("arrival_mode", "WALK_IN"),
                chief_complaint=data.get("chief_complaint", ""),
                attending_doctor_id=data.get("attending_doctor"),
                registered_by=request.user,
            )

            if bay:
                bay.status = BayStatus.OCCUPIED
                bay.save(update_fields=["status"])

            raise_emergency_invoice(patient, visit, f"ED Registration - {ed_visit.visit_number}", REGISTRATION_FEE)

        return Response(EmergencyVisitSerializer(ed_visit).data, status=status.HTTP_201_CREATED)

    @action(detail=False, methods=["get"], url_path="active")
    def active(self, request):
        qs = self.get_queryset().filter(status=EmergencyStatus.IN_ED)
        return Response(EmergencyVisitListSerializer(qs, many=True).data)

    @action(detail=True, methods=["get"], url_path="billing")
    def billing(self, request, pk=None):
        ed_visit = self.get_object()
        if not ed_visit.visit:
            with transaction.atomic():
                ed_visit.visit = ensure_emergency_visit(ed_visit.patient, registered_by=request.user)
                ed_visit.save(update_fields=["visit"])

        # Cancelled ("deleted") invoices must not show up or count towards the totals.
        invoices = (
            Invoice.objects.filter(visit=ed_visit.visit)
            .exclude(status="CANCELLED")
            .order_by("created_at")
        )
        breakdown = {}
        grand_total = 0
        amount_paid = 0
        for inv in invoices:
            bucket = breakdown.setdefault(inv.source_type, {"count": 0, "total": 0, "paid": 0})
            bucket["count"] += 1
            bucket["total"] += inv.amount
            bucket["paid"] += inv.amount_paid
            grand_total += inv.amount
            amount_paid += inv.amount_paid

        return Response({
            "visit_number": ed_visit.visit_number,
            "patient_name": ed_visit.patient.full_name,
            "invoices": InvoiceSerializer(invoices, many=True).data,
            "breakdown": {k: {"count": v["count"], "total": str(v["total"]), "paid": str(v["paid"])} for k, v in breakdown.items()},
            "grand_total": str(grand_total),
            "amount_paid": str(amount_paid),
            "balance": str(grand_total - amount_paid),
        })

    @action(detail=True, methods=["post"], url_path="add-charge")
    def add_charge(self, request, pk=None):
        ed_visit = self.get_object()
        serializer = AddEmergencyChargeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        with transaction.atomic():
            visit = ed_visit.visit or ensure_emergency_visit(ed_visit.patient, registered_by=request.user)
            if not ed_visit.visit:
                ed_visit.visit = visit
                ed_visit.save(update_fields=["visit"])
            invoice = raise_emergency_invoice(
                ed_visit.patient, visit,
                f"{serializer.validated_data['description']} ({ed_visit.visit_number})",
                serializer.validated_data["amount"],
            )
        return Response(InvoiceSerializer(invoice).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], url_path="order-lab")
    def order_lab(self, request, pk=None):
        ed_visit = self.get_object()
        if ed_visit.status != EmergencyStatus.IN_ED:
            raise ValidationError({"detail": "This ED encounter is already closed."})

        serializer = OrderEmergencyLabSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        d = serializer.validated_data

        test_ids = list(dict.fromkeys(d["tests"]))  # de-dupe, keep order
        tests = {t.id: t for t in LabTestCatalog.objects.filter(pk__in=test_ids, is_active=True)}
        missing = [str(i) for i in test_ids if i not in tests]
        if missing:
            raise ValidationError({"tests": f"Unknown or inactive lab test(s): {', '.join(missing)}"})

        created = []
        with transaction.atomic():
            visit = ed_visit.visit or ensure_emergency_visit(ed_visit.patient, registered_by=request.user)
            if not ed_visit.visit:
                ed_visit.visit = visit
                ed_visit.save(update_fields=["visit"])

            for test_id in test_ids:
                test = tests[test_id]
                order = EmergencyLabOrder.objects.create(
                    emergency_visit=ed_visit, test=test,
                    is_urgent=d["is_urgent"], clinical_notes=d.get("clinical_notes", ""),
                    ordered_by=request.user,
                )
                order.invoice = raise_emergency_invoice(
                    ed_visit.patient, visit, f"Lab - {test.name} ({ed_visit.visit_number})", test.price,
                )
                order.save(update_fields=["invoice"])
                created.append(order)

        return Response(
            EmergencyLabOrderSerializer(created, many=True, context={"request": request}).data,
            status=status.HTTP_201_CREATED,
        )

    @action(detail=True, methods=["post"], url_path="order-procedure")
    def order_procedure(self, request, pk=None):
        ed_visit = self.get_object()
        serializer = OrderEmergencyProcedureSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        procedure = EmergencyProcedureCatalog.objects.filter(pk=serializer.validated_data["procedure"], is_active=True).first()
        if not procedure:
            raise ValidationError({"procedure": "Procedure not found."})

        with transaction.atomic():
            visit = ed_visit.visit or ensure_emergency_visit(ed_visit.patient, registered_by=request.user)
            if not ed_visit.visit:
                ed_visit.visit = visit
                ed_visit.save(update_fields=["visit"])

            proc = EmergencyProcedure.objects.create(
                emergency_visit=ed_visit, procedure=procedure,
                notes=serializer.validated_data.get("notes", ""), ordered_by=request.user,
            )
            invoice = raise_emergency_invoice(
                ed_visit.patient, visit, f"Procedure - {procedure.name} ({ed_visit.visit_number})", procedure.price,
            )
            proc.invoice = invoice
            proc.save(update_fields=["invoice"])

        return Response(EmergencyProcedureSerializer(proc).data, status=status.HTTP_201_CREATED)

    # -----------------------------------------------------------------
    # Diagnoses (ICD-10, picked via the DiagnosisSearch component)
    # -----------------------------------------------------------------
    @action(detail=True, methods=["post"], url_path="add-diagnosis")
    def add_diagnosis(self, request, pk=None):
        ed_visit = self.get_object()
        if ed_visit.status != EmergencyStatus.IN_ED:
            raise ValidationError({"detail": "This ED encounter is already closed."})

        serializer = AddEmergencyDiagnosisSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        d = serializer.validated_data

        code = d["code"].strip().upper()
        icd = ICD10Code.objects.filter(code__iexact=code).first()
        if not icd:
            raise ValidationError({"code": "ICD-10 code not found. Add it from the search box first."})
        if ed_visit.diagnoses.filter(code__iexact=icd.code).exists():
            raise ValidationError({"code": f"{icd.code} is already on this visit."})

        with transaction.atomic():
            # The first diagnosis is always primary; otherwise only if asked.
            make_primary = d["is_primary"] or not ed_visit.diagnoses.exists()
            if make_primary:
                ed_visit.diagnoses.filter(is_primary=True).update(is_primary=False)
            diagnosis = EmergencyDiagnosis.objects.create(
                emergency_visit=ed_visit, icd10=icd, code=icd.code,
                description=icd.description, is_primary=make_primary,
                notes=d.get("notes", ""), diagnosed_by=request.user,
            )
        return Response(EmergencyDiagnosisSerializer(diagnosis).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["delete"], url_path=r"diagnoses/(?P<diagnosis_id>[^/.]+)")
    def remove_diagnosis(self, request, pk=None, diagnosis_id=None):
        ed_visit = self.get_object()
        if ed_visit.status != EmergencyStatus.IN_ED:
            raise ValidationError({"detail": "This ED encounter is already closed."})

        diagnosis = ed_visit.diagnoses.filter(pk=diagnosis_id).first()
        if not diagnosis:
            raise NotFound("Diagnosis not found on this visit.")

        with transaction.atomic():
            was_primary = diagnosis.is_primary
            diagnosis.delete()
            if was_primary:  # promote the oldest remaining one
                nxt = ed_visit.diagnoses.order_by("diagnosed_at").first()
                if nxt:
                    nxt.is_primary = True
                    nxt.save(update_fields=["is_primary"])
        return Response(status=status.HTTP_204_NO_CONTENT)

    # -----------------------------------------------------------------
    # Disposition actions
    # -----------------------------------------------------------------
    @action(detail=True, methods=["post"], url_path="discharge-home")
    def discharge_home(self, request, pk=None):
        ed_visit = self.get_object()
        if ed_visit.status != EmergencyStatus.IN_ED:
            raise ValidationError({"detail": "This ED encounter is already closed."})

        serializer = DischargeHomeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        with transaction.atomic():
            ed_visit.disposition_at = timezone.now()
            ed_visit.disposition_notes = serializer.validated_data.get("disposition_notes", "")
            ed_visit.status = EmergencyStatus.DISCHARGED
            ed_visit.save(update_fields=["disposition_at", "disposition_notes", "status"])

            charge_bay_time(ed_visit, user=request.user)

            if ed_visit.bay:
                ed_visit.bay.status = BayStatus.AVAILABLE
                ed_visit.bay.save(update_fields=["status"])

        return Response(EmergencyVisitSerializer(ed_visit).data)

    @action(detail=True, methods=["post"], url_path="transfer-to-admission")
    def transfer_to_admission(self, request, pk=None):
        """
        Closes the ED encounter and opens a real inpatient Admission, linked
        back via emergency_visit.admission. ED bay time is billed up to this
        point; the ward stay bills separately from there. Diagnoses already
        recorded on the ED visit are copied onto the new admission.
        """
        ed_visit = self.get_object()
        if ed_visit.status != EmergencyStatus.IN_ED:
            raise ValidationError({"detail": "This ED encounter is already closed."})

        serializer = TransferToAdmissionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        bed = Bed.objects.select_related("ward").filter(pk=data["bed"]).first()
        if not bed:
            raise ValidationError({"bed": "Bed not found."})
        if bed.status != BedStatus.AVAILABLE:
            raise ValidationError({"bed": "Bed is not available."})

        with transaction.atomic():
            admission = Admission.objects.create(
                patient=ed_visit.patient,
                bed=bed,
                admitting_doctor_id=data["admitting_doctor"],
                attending_doctor_id=data.get("attending_doctor") or data["admitting_doctor"],
                admitted_by=request.user,
                admission_type=data.get("admission_type", "EMERGENCY"),
                admission_diagnosis=data.get("admission_diagnosis", ""),
            )
            bed.status = BedStatus.OCCUPIED
            bed.save(update_fields=["status"])

            # Carry the ED diagnoses over to the admission.
            for d in ed_visit.diagnoses.all():
                AdmissionDiagnosis.objects.create(
                    admission=admission, icd10=d.icd10, code=d.code, description=d.description,
                    is_primary=d.is_primary, notes=d.notes, diagnosed_by=d.diagnosed_by,
                )
                if d.icd10:
                    admission.icd10_codes.add(d.icd10)

            ed_visit.disposition_at = timezone.now()
            ed_visit.disposition_notes = data.get("disposition_notes", "")
            ed_visit.status = EmergencyStatus.ADMITTED
            ed_visit.admission = admission
            ed_visit.save(update_fields=["disposition_at", "disposition_notes", "status", "admission"])

            charge_bay_time(ed_visit, user=request.user)

            if ed_visit.bay:
                ed_visit.bay.status = BayStatus.AVAILABLE
                ed_visit.bay.save(update_fields=["status"])

        return Response(EmergencyVisitSerializer(ed_visit).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], url_path="lama")
    def lama(self, request, pk=None):
        ed_visit = self.get_object()
        if ed_visit.status != EmergencyStatus.IN_ED:
            raise ValidationError({"detail": "This ED encounter is already closed."})
        serializer = LamaSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        with transaction.atomic():
            ed_visit.disposition_at = timezone.now()
            ed_visit.disposition_notes = serializer.validated_data.get("disposition_notes", "")
            ed_visit.status = EmergencyStatus.LAMA
            ed_visit.save(update_fields=["disposition_at", "disposition_notes", "status"])
            charge_bay_time(ed_visit, user=request.user)
            if ed_visit.bay:
                ed_visit.bay.status = BayStatus.AVAILABLE
                ed_visit.bay.save(update_fields=["status"])

        return Response(EmergencyVisitSerializer(ed_visit).data)

    @action(detail=True, methods=["post"], url_path="deceased")
    def deceased(self, request, pk=None):
        ed_visit = self.get_object()
        if ed_visit.status != EmergencyStatus.IN_ED:
            raise ValidationError({"detail": "This ED encounter is already closed."})
        serializer = DeceasedSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        with transaction.atomic():
            ed_visit.disposition_at = timezone.now()
            ed_visit.disposition_notes = serializer.validated_data.get("disposition_notes", "")
            ed_visit.status = EmergencyStatus.DECEASED
            ed_visit.save(update_fields=["disposition_at", "disposition_notes", "status"])
            charge_bay_time(ed_visit, user=request.user)
            if ed_visit.bay:
                ed_visit.bay.status = BayStatus.AVAILABLE
                ed_visit.bay.save(update_fields=["status"])

        return Response(EmergencyVisitSerializer(ed_visit).data)
    

LAB_PROCESSING_ROLES = (Role.LAB_TECHNOLOGIST, Role.SUPER_ADMIN, Role.GROUP_ADMIN)


class CanProcessEmergencyLab(BasePermission):
    message = "Only laboratory staff can process lab orders."

    def has_permission(self, request, view):
        u = request.user
        return bool(u and u.is_authenticated and u.role in LAB_PROCESSING_ROLES)



class EmergencyLabOrderViewSet(BaseModelViewSet):
    queryset = EmergencyLabOrder.objects.select_related(
        "test", "emergency_visit", "emergency_visit__patient", "emergency_visit__visit", "invoice",
    ).all()
    serializer_class = EmergencyLabOrderSerializer
    filterset_fields = ["emergency_visit", "status", "is_urgent"]
    http_method_names = ["get", "post", "head", "options"]  # created only via /order-lab/

    def get_queryset(self):
        qs = super().get_queryset()
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)
        if accessible is not None:
            qs = qs.filter(emergency_visit__visit__branch_id__in=accessible)
        return qs

    def create(self, request, *args, **kwargs):
        raise ValidationError({"detail": "Use POST /emergency-visits/{id}/order-lab/ to order tests."})

    def get_permissions(self):
        if self.action in ("collect", "enter_result"):
            return [IsAuthenticated(), CanProcessEmergencyLab()]
        return super().get_permissions()

    @action(detail=False, methods=["get"], url_path="pending")
    def pending(self, request):
        """Lab worklist: ED orders not yet completed/cancelled, urgent first."""
        qs = self.get_queryset().filter(
            status__in=[EmergencyLabOrderStatus.ORDERED, EmergencyLabOrderStatus.COLLECTED]
        )
        return Response(EmergencyLabOrderSerializer(qs, many=True, context={"request": request}).data)

    @action(detail=True, methods=["post"], url_path="collect")
    def collect(self, request, pk=None):
        order = self.get_object()
        if order.status != EmergencyLabOrderStatus.ORDERED:
            raise ValidationError({"detail": "Only ordered tests can be marked as collected."})
        order.status = EmergencyLabOrderStatus.COLLECTED
        order.collected_by = request.user
        order.collected_at = timezone.now()
        order.save(update_fields=["status", "collected_by", "collected_at"])
        return Response(EmergencyLabOrderSerializer(order, context={"request": request}).data)

    @action(detail=True, methods=["post"], url_path="enter-result",
            parser_classes=[MultiPartParser, FormParser, JSONParser])
    def enter_result(self, request, pk=None):
        order = self.get_object()
        if order.status == EmergencyLabOrderStatus.CANCELLED:
            raise ValidationError({"detail": "This lab order was cancelled."})

        serializer = EnterEmergencyLabResultSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        d = serializer.validated_data

        with transaction.atomic():
            result, _ = EmergencyLabResult.objects.get_or_create(lab_order=order)
            result.result_text = d.get("result_text", "")
            if d.get("result_file"):
                result.result_file = d["result_file"]
            result.technologist = request.user
            result.completed_at = timezone.now()
            result.save()

            order.status = EmergencyLabOrderStatus.COMPLETED
            order.save(update_fields=["status"])

        return Response(EmergencyLabOrderSerializer(order, context={"request": request}).data)

    @action(detail=True, methods=["post"], url_path="cancel")
    def cancel(self, request, pk=None):
        order = self.get_object()
        if order.status != EmergencyLabOrderStatus.ORDERED:
            raise ValidationError({"detail": "Only tests that haven't been collected can be cancelled."})
        with transaction.atomic():
            order.status = EmergencyLabOrderStatus.CANCELLED
            order.save(update_fields=["status"])
            inv = order.invoice
            if inv and inv.amount_paid <= 0:
                inv.status = "CANCELLED"
                inv.save(update_fields=["status"])
        return Response(EmergencyLabOrderSerializer(order, context={"request": request}).data)

    @action(detail=True, methods=["post"], url_path="adjust-amount")
    def adjust_amount(self, request, pk=None):
        """
        POST /emergency-lab-orders/{id}/adjust-amount/  { amount, reason? }
        Edit what the patient is billed for this test. Doctor / admin only, written to
        InvoiceAdjustment, and never allowed below what has already been paid.
        """
        order = self.get_object()
        adjust_order_invoice_amount(request, order)
        order.refresh_from_db()
        return Response(EmergencyLabOrderSerializer(order, context={"request": request}).data)


    
class TriageVitalsViewSet(BaseModelViewSet):
    queryset = TriageVitals.objects.all()
    serializer_class = TriageVitalsSerializer
    filterset_fields = ["emergency_visit"]

    def perform_create(self, serializer):
        serializer.save(recorded_by=self.request.user)


class EmergencyNoteViewSet(BaseModelViewSet):
    queryset = EmergencyNote.objects.select_related("author").all()
    serializer_class = EmergencyNoteSerializer
    filterset_fields = ["emergency_visit"]

    def perform_create(self, serializer):
        serializer.save(author=self.request.user)


EMERGENCY_PROCEDURE_ADD_ROLES = (
    Role.DOCTOR, Role.NURSE, Role.SUPER_ADMIN, Role.GROUP_ADMIN,
)


class CanAddEmergencyProcedure(BasePermission):
    message = "You are not permitted to add emergency procedures."

    def has_permission(self, request, view):
        u = request.user
        return bool(u and u.is_authenticated and u.role in EMERGENCY_PROCEDURE_ADD_ROLES)


class DuplicateEmergencyProcedureError(APIException):
    status_code = status.HTTP_409_CONFLICT
    default_detail = "A procedure with this name already exists."
    default_code = "duplicate_emergency_procedure"


class QuickAddEmergencyProcedureSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=150)
    # > 0 on purpose: a 0 price makes 0-amount invoices that auto-settle as paid.
    price = serializers.DecimalField(max_digits=10, decimal_places=2, min_value=Decimal("0.01"))
    code = serializers.CharField(max_length=20, required=False, allow_blank=True, default="")

    def validate_name(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Name is required.")
        return value


class EmergencyProcedureCatalogViewSet(BaseModelViewSet):
    queryset = EmergencyProcedureCatalog.objects.filter(is_active=True).order_by("name")
    serializer_class = EmergencyProcedureCatalogSerializer
    permission_classes = [ReadOnlyOrSuperAdmin]
    search_fields = ["name", "code"]
    pagination_class = None  # the catalog is small; the dropdown needs every row

    # Safety cap when the search box is empty (browse-everything mode).
    AUTOCOMPLETE_BROWSE_LIMIT = 5000
    AUTOCOMPLETE_SEARCH_LIMIT = 50

    def get_permissions(self):
        # The picker is used by clinical staff, not only Super Admin, so these two
        # actions get their own rules. Everything else keeps ReadOnlyOrSuperAdmin.
        if self.action == "autocomplete":
            return [IsAuthenticated()]
        if self.action == "quick_add":
            return [IsAuthenticated(), CanAddEmergencyProcedure()]
        return super().get_permissions()

    @action(detail=False, methods=["get"], url_path="autocomplete")
    def autocomplete(self, request):
        """
        GET /emergency-procedure-catalog/autocomplete/?q=<text>

        * q empty  -> browse mode: every active procedure, A-Z.
        * q given  -> matches on name or code.
        """
        query = request.query_params.get("q", "").strip()

        results = EmergencyProcedureCatalog.objects.filter(is_active=True)
        if query:
            results = results.filter(Q(name__icontains=query) | Q(code__icontains=query))

        results = results.order_by("name")
        limit = self.AUTOCOMPLETE_SEARCH_LIMIT if query else self.AUTOCOMPLETE_BROWSE_LIMIT
        return Response(EmergencyProcedureCatalogSerializer(results[:limit], many=True).data)

    @action(detail=False, methods=["post"], url_path="quick-add")
    def quick_add(self, request):
        """
        POST /emergency-procedure-catalog/quick-add/  { name, price, code? }
        Adds a missing procedure to the ED catalog so it can be ordered right away.
        """
        serializer = QuickAddEmergencyProcedureSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        d = serializer.validated_data

        existing = EmergencyProcedureCatalog.objects.filter(name__iexact=d["name"]).first()
        if existing:
            if existing.is_active:
                raise DuplicateEmergencyProcedureError(
                    f'"{existing.name}" already exists. Search for it and select it instead.'
                )
            raise DuplicateEmergencyProcedureError(
                f'"{existing.name}" already exists but is inactive. Ask an administrator to re-activate it.'
            )

        # all_objects so soft-deleted rows still count: `code` is unique at the DB level.
        code = (d.get("code") or "").strip()
        if code:
            if EmergencyProcedureCatalog.all_objects.filter(code__iexact=code).exists():
                raise ValidationError({"code": "This code is already used. Leave it blank to auto-generate."})
        else:
            for _ in range(5):
                candidate = f"EP-{uuid.uuid4().hex[:6].upper()}"
                if not EmergencyProcedureCatalog.all_objects.filter(code=candidate).exists():
                    code = candidate
                    break
            else:
                raise ValidationError({"code": "Could not generate a unique code. Please try again."})

        procedure = EmergencyProcedureCatalog.objects.create(
            name=d["name"], price=d["price"], code=code, is_active=True,
        )
        return Response(EmergencyProcedureCatalogSerializer(procedure).data, status=status.HTTP_201_CREATED)



class EmergencyProcedureViewSet(BaseModelViewSet):
    queryset = EmergencyProcedure.objects.select_related("procedure", "emergency_visit", "invoice").all()
    serializer_class = EmergencyProcedureSerializer
    filterset_fields = ["emergency_visit", "status"]

    @action(detail=True, methods=["post"], url_path="complete")
    def complete(self, request, pk=None):
        proc = self.get_object()
        if proc.status != EmergencyProcedureStatus.ORDERED:
            raise ValidationError({"detail": "Only ordered procedures can be marked complete."})
        proc.status = EmergencyProcedureStatus.COMPLETED
        proc.performed_by = request.user
        proc.completed_at = timezone.now()
        proc.save(update_fields=["status", "performed_by", "completed_at"])
        return Response(EmergencyProcedureSerializer(proc).data)

    @action(detail=True, methods=["post"], url_path="cancel")
    def cancel(self, request, pk=None):
        """
        POST /emergency-procedures/{id}/cancel/
        Cancels a procedure that has not been done yet and its invoice. Refused if the
        patient has already paid something towards it (refund first).
        """
        proc = self.get_object()
        if proc.status != EmergencyProcedureStatus.ORDERED:
            raise ValidationError({"detail": "Only procedures that haven't been done yet can be cancelled."})
        with transaction.atomic():
            if proc.invoice_id and proc.invoice.status != "CANCELLED":
                cancel_invoice_for_removal(proc.invoice)
            proc.status = EmergencyProcedureStatus.CANCELLED
            proc.save(update_fields=["status"])
        return Response(EmergencyProcedureSerializer(proc).data)

    

MED_ORDER_EDIT_ROLES = (Role.DOCTOR, Role.SUPER_ADMIN, Role.GROUP_ADMIN)

class EmergencyMedicationOrderViewSet(BaseModelViewSet):
    MED_ORDER_EDIT_ROLES = (Role.DOCTOR, Role.SUPER_ADMIN, Role.GROUP_ADMIN)
    queryset = EmergencyMedicationOrder.objects.select_related("medicine").prefetch_related("administrations")
    serializer_class = EmergencyMedicationOrderSerializer
    filterset_fields = ["emergency_visit", "is_active"]

    def _guard_editable(self, order):
        if self.request.user.role not in self.MED_ORDER_EDIT_ROLES:
            raise PermissionDenied("Only doctors can edit medication orders.")
        if order.administrations.exists() or not order.is_active:
            raise ValidationError({"detail": "This order has already been given and can no longer be edited."})

    def perform_update(self, serializer):
        self._guard_editable(serializer.instance)
        serializer.validated_data.pop("emergency_visit", None)
        serializer.save()

    def perform_destroy(self, instance):
        self._guard_editable(instance)
        super().perform_destroy(instance)

    def perform_create(self, serializer):
        serializer.save(ordered_by=self.request.user)


class EmergencyMedicationAdministrationViewSet(BaseModelViewSet):
    queryset = EmergencyMedicationAdministration.objects.select_related("medication_order__medicine").all()
    serializer_class = EmergencyMedicationAdministrationSerializer
    filterset_fields = ["medication_order", "status"]

    def perform_create(self, serializer):
        order = serializer.validated_data["medication_order"]
        status_value = serializer.validated_data.get("status", EmergencyAdministrationStatus.GIVEN)

        if status_value == EmergencyAdministrationStatus.GIVEN and not order.is_currently_due:
            raise ValidationError({"detail": "This dose was already given recently. Please wait before administering again."})

        medicine = order.medicine
        quantity = order.quantity
        batch = (
            MedicineBatch.objects.filter(medicine=medicine, quantity_remaining__gte=quantity)
            .order_by("expiry_date").first()
        )
        if not batch:
            raise OutOfStockError(f"{medicine.name} is out of stock.")

        with transaction.atomic():
            admin_record = serializer.save(administered_by=self.request.user, batch=batch)

            batch.quantity_remaining -= quantity
            batch.save(update_fields=["quantity_remaining"])

            StockTransaction.objects.create(
                medicine=medicine, batch=batch, transaction_type=StockTransactionType.STOCK_OUT,
                quantity=quantity, reason=f"ED administration - {order.emergency_visit.visit_number}",
                performed_by=self.request.user,
            )

            ed_visit = order.emergency_visit
            visit = ed_visit.visit or ensure_emergency_visit(ed_visit.patient, registered_by=self.request.user)
            if not ed_visit.visit:
                ed_visit.visit = visit
                ed_visit.save(update_fields=["visit"])

            # A custom agreed amount for the whole line wins over the list price.
            amount = order.line_amount if order.line_amount is not None else medicine.unit_price * quantity

            invoice = raise_emergency_invoice(
                ed_visit.patient, visit,
                f"ED Medication - {medicine.name} x{quantity} ({ed_visit.visit_number})",
                amount,
            )
            admin_record.invoice = invoice
            admin_record.save(update_fields=["invoice"])