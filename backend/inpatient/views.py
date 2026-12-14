#inpatient/views.py
from datetime import date
from django.db.models import Q, Case, When, Value, IntegerField
from rest_framework.exceptions import ValidationError, APIException
from rest_framework.permissions import IsAuthenticated, BasePermission
from django.db.models import Q, Case, When, Value, IntegerField, Prefetch
from django.db import transaction
from django.utils import timezone
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.exceptions import ValidationError
from inpatient.models import Bed, BedStatus, Admission, AdmissionDiagnosis
from api.views import BaseModelViewSet, OutOfStockError
from api.models import (
    Patient, Visit, VisitStatus, ConsultationType, Department, Role,
    User, Invoice, InvoiceSourceType, MedicineBatch, StockTransaction, StockTransactionType,
    Consultation, ConsultationStatus, LabOrder, LabOrderStatus, RadiologyOrder, RadiologyOrderStatus,
    LabTestCatalog, RadiologyTestCatalog,  ICD10Code
)
from api.views import BaseModelViewSet, OutOfStockError, cancel_invoice_for_removal
from rest_framework.exceptions import ValidationError, APIException, NotFound
from api.permissions import (
    HasRole, IsReceptionist, IsCashierOrAccountant, IsNurse, IsDoctor, ReadOnlyOrSuperAdmin, IsITSupportOrSuperAdmin,IsFrontOfficeStaff
)
from licensing.permissions import WithinBedLimit

from api.serializers import InvoiceSerializer, LabOrderSerializer, RadiologyOrderSerializer

from .services import generate_daily_bed_charges
from .services import generate_daily_bed_charges, ensure_admission_visit, ensure_admission_consultation, backfill_orphaned_invoices
from .models import (
    Ward, Bed, BedStatus, Admission, AdmissionStatus, BedTransfer,
    WardRound, NursingNote, InpatientVitals, MedicationOrder,
    MedicationAdministration, AdministrationStatus, BedCharge,
    ProcedureCatalog, InpatientProcedure, ProcedureStatus, AdmissionDiagnosis
)
from .serializers import (
    WardSerializer, BedSerializer, AdmissionSerializer, AdmissionListSerializer,
    AdmitPatientSerializer, DischargeSerializer, BedTransferSerializer,
    WardRoundSerializer, NursingNoteSerializer, InpatientVitalsSerializer,
    MedicationOrderSerializer, MedicationAdministrationSerializer, BedChargeSerializer,
    ProcedureCatalogSerializer, InpatientProcedureSerializer, BulkCreateBedsSerializer,
    OrderProcedureSerializer, OrderLabSerializer, OrderRadiologySerializer, QuickAddProcedureSerializer ,  AdmissionDiagnosisSerializer, AddAdmissionDiagnosisSerializer
)
from rest_framework.permissions import IsAuthenticated, BasePermission, SAFE_METHODS
from rest_framework.exceptions import ValidationError, APIException, NotFound, PermissionDenied
import re

# ---------------------------------------------------------------------------
# Wards & Beds
# ---------------------------------------------------------------------------
# Roles allowed to create/edit wards and beds. Everyone authenticated can still READ.
# IT support is kept because they already use /inpatient/beds.
INPATIENT_WARD_ROLES = (
    Role.DOCTOR, Role.NURSE, Role.RECEPTIONIST,
    Role.SUPER_ADMIN, Role.GROUP_ADMIN, Role.IT_SUPPORT_OFFICER,
)


class CanManageWardsAndBeds(BasePermission):
    message = "You are not permitted to create or edit wards and beds."

    def has_permission(self, request, view):
        u = request.user
        if not (u and u.is_authenticated):
            return False
        if request.method in SAFE_METHODS:
            return True
        return u.role in INPATIENT_WARD_ROLES


def _natural_key(text):
    return [int(p) if p.isdigit() else p.lower() for p in re.split(r"(\d+)", text or "")]


class WardViewSet(BaseModelViewSet):
    queryset = Ward.objects.filter(is_active=True)
    serializer_class = WardSerializer
    permission_classes = [CanManageWardsAndBeds]
    search_fields = ["name"]
    http_method_names = ["get", "post", "patch", "delete", "head", "options"]  # <-- add "delete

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

    def perform_create(self, serializer):
        serializer.save(branch_id=self._branch_id())

    def perform_update(self, serializer):
        # A ward never changes branch after creation.
        serializer.save(branch_id=serializer.instance.branch_id)

    @action(detail=False, methods=["get"], url_path="occupancy")
    def occupancy(self, request):
        data = [
            {
                "id": str(w.id),
                "name": w.name,
                "ward_type": w.ward_type,
                "floor": w.floor,
                "gender_restriction": w.gender_restriction,
                "default_daily_rate": str(w.default_daily_rate),
                "capacity": w.bed_capacity,
                "occupied": w.occupied_beds,
                "available": w.bed_capacity - w.occupied_beds,
            }
            for w in self.get_queryset().order_by("name")
        ]
        return Response(data)

    @action(detail=True, methods=["get"], url_path="beds")
    def ward_beds(self, request, pk=None):
        """GET /wards/{id}/beds/ - every bed in the ward, with the admitted patient (if any)."""
        ward = self.get_object()
        beds = sorted(ward.beds.filter(is_deleted=False), key=lambda b: _natural_key(b.bed_number))

        admissions = (
            Admission.objects.filter(bed__in=beds, status=AdmissionStatus.ADMITTED)
            .select_related("patient", "attending_doctor")
        )
        by_bed = {a.bed_id: a for a in admissions}

        rows = []
        for bed in beds:
            a = by_bed.get(bed.id)
            patient = None
            if a:
                p = a.patient
                patient = {
                    "admission_id": str(a.id),
                    "admission_number": a.admission_number,
                    "admission_type": a.admission_type,
                    "admission_date": a.admission_date,
                    "length_of_stay_days": a.length_of_stay_days,
                    "diagnosis": a.admission_diagnosis,
                    "attending_doctor": a.attending_doctor.get_full_name() if a.attending_doctor else None,
                    "patient_id": str(p.id),
                    "patient_name": p.full_name,
                    "hospital_number": p.hospital_number,
                    "gender": p.gender,
                    "age": p.age,
                    "phone": p.phone,
                }
            rows.append({
                "id": str(bed.id),
                "bed_number": bed.bed_number,
                "status": bed.status,
                "daily_rate": str(bed.daily_rate),
                "daily_rate_override": str(bed.daily_rate_override) if bed.daily_rate_override is not None else None,
                "patient": patient,
            })

        occupied = sum(1 for r in rows if r["status"] == BedStatus.OCCUPIED)
        return Response({
            "ward": {
                "id": str(ward.id), "name": ward.name, "ward_type": ward.ward_type,
                "floor": ward.floor, "gender_restriction": ward.gender_restriction,
                "default_daily_rate": str(ward.default_daily_rate),
                "capacity": len(rows), "occupied": occupied, "available": len(rows) - occupied,
            },
            "beds": rows,
        })


    def perform_destroy(self, instance):
        # The queryset is already branch-scoped, so another branch's ward is a 404.
        blocking = Bed.objects.filter(
            ward=instance, status__in=[BedStatus.OCCUPIED, BedStatus.RESERVED]
        ).count()
        has_admitted = Admission.objects.filter(
            bed__ward=instance, status=AdmissionStatus.ADMITTED
        ).exists()
        if blocking or has_admitted:
            raise ValidationError({
                "detail": (
                    f"Cannot delete {instance.name}: it still has occupied or reserved beds. "
                    f"Discharge or transfer those patients first."
                )
            })

        import uuid
        with transaction.atomic():
            # Ward.name is globally unique, so rename the deleted row to free the
            # name for reuse (e.g. re-creating "General Ward" later).
            instance.name = f"{instance.name[:100]} [deleted {uuid.uuid4().hex[:6]}]"
            instance.save(update_fields=["name"])
            instance.soft_delete()
            # Take the ward's beds out of circulation too.
            Bed.objects.filter(ward=instance).update(is_deleted=True, deleted_at=timezone.now())


class BedViewSet(BaseModelViewSet):
    permission_classes = [CanManageWardsAndBeds, WithinBedLimit]
    queryset = Bed.objects.select_related("ward", "ward__branch").all()
    serializer_class = BedSerializer
    filterset_fields = ["ward", "status"]
    http_method_names = ["get", "post", "patch", "head", "options"]

    def get_queryset(self):
        qs = super().get_queryset()
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)
        if accessible is not None:
            qs = qs.filter(ward__branch_id__in=accessible)
        return qs

    def _check_ward_access(self, ward):
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)
        if accessible is not None and ward.branch_id not in accessible:
            raise PermissionDenied("This ward belongs to a different branch.")

    def perform_create(self, serializer):
        self._check_ward_access(serializer.validated_data["ward"])
        serializer.save()

    def perform_update(self, serializer):
        self._check_ward_access(serializer.instance.ward)
        serializer.save()

    @action(detail=False, methods=["get"], url_path="available")
    def available(self, request):
        ward_id = request.query_params.get("ward")
        qs = self.get_queryset().filter(status=BedStatus.AVAILABLE)
        if ward_id:
            qs = qs.filter(ward_id=ward_id)
        return Response(BedSerializer(qs, many=True).data)

    @action(detail=False, methods=["post"], url_path="bulk-create")
    def bulk_create(self, request):
        """POST /beds/bulk-create/ { ward, prefix, start, count, daily_rate_override? } -> A1, A2, A3..."""
        serializer = BulkCreateBedsSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        d = serializer.validated_data

        ward = Ward.objects.filter(pk=d["ward"], is_active=True).first()
        if not ward:
            raise ValidationError({"ward": "Ward not found."})
        self._check_ward_access(ward)

        names = [f"{d['prefix']}{n}" for n in range(d["start"], d["start"] + d["count"])]
        if any(len(n) > 20 for n in names):
            raise ValidationError({"prefix": "Bed numbers cannot be longer than 20 characters."})

        existing = list(Bed.all_objects.filter(ward=ward, bed_number__in=names).values_list("bed_number", flat=True))
        if existing:
            raise ValidationError({"bed_number": f"These beds already exist in this ward: {', '.join(existing[:10])}"})

        with transaction.atomic():
            created = [
                Bed.objects.create(ward=ward, bed_number=n, daily_rate_override=d.get("daily_rate_override"))
                for n in names
            ]
        return Response(BedSerializer(created, many=True).data, status=status.HTTP_201_CREATED)

# ---------------------------------------------------------------------------
# Admissions
# ---------------------------------------------------------------------------
class AdmissionViewSet(BaseModelViewSet):
    queryset = Admission.objects.select_related("patient", "bed__ward", "attending_doctor", "visit", "visit__branch").all()
    filterset_fields = ["status", "admission_type", "bed__ward"]
    search_fields = ["admission_number", "patient__full_name", "patient__hospital_number"]

    def get_queryset(self):
        qs = super().get_queryset()
        # Admission has no branch field of its own, so it is derived through
        # visit.branch. Applied here so it covers every detail action too.
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)
        if accessible is not None:  # None = GROUP_ADMIN/superuser, sees every branch
            qs = qs.filter(visit__branch_id__in=accessible)

        # The detail serializer nests procedures and medication orders. Load them
        # up front so a stay with many rows costs a fixed number of queries.
        if self.action not in ("list", "active"):
            qs = qs.prefetch_related(
                "procedures__procedure", "procedures__invoice",
                "medication_orders__medicine", "medication_orders__administrations",
            )
        return qs

    def get_serializer_class(self):
        if self.action == "list":
            return AdmissionListSerializer
        return AdmissionSerializer

    def create(self, request, *args, **kwargs):
        serializer = AdmitPatientSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        bed = Bed.objects.select_related("ward").filter(pk=data["bed"]).first()
        if not bed:
            raise ValidationError({"bed": "Bed not found."})
        if bed.status != BedStatus.AVAILABLE:
            raise ValidationError({"bed": "Bed is not available."})

        patient = Patient.objects.filter(pk=data["patient"]).first()
        if not patient:
            raise ValidationError({"patient": "Patient not found."})

        with transaction.atomic():
            explicit_visit = None
            if data.get("visit"):
                explicit_visit = Visit.objects.filter(pk=data["visit"]).first()
                if not explicit_visit:
                    raise ValidationError({"visit": "Visit not found."})

            admission = Admission.objects.create(
                patient=patient,
                visit=explicit_visit,
                bed=bed,
                admitting_doctor_id=data["admitting_doctor"],
                attending_doctor_id=data.get("attending_doctor") or data["admitting_doctor"],
                admitted_by=request.user,
                admission_type=data["admission_type"],
                admission_diagnosis=data.get("admission_diagnosis", ""),
                expected_discharge_date=data.get("expected_discharge_date"),
            )
            # The post_save signal already calls ensure_admission_visit if no
            # visit was supplied; this is a safe no-op confirming it.
            ensure_admission_visit(admission)

            # Only stamp branch when WE created a fresh Visit. If an explicit
            # visit was passed in (e.g. from ED) it keeps its own branch.
            if not explicit_visit:
                from branches.permissions import get_accessible_branch_ids
                accessible = get_accessible_branch_ids(request.user)
                if accessible is None:
                    branch_id = request.data.get("branch") or request.user.branch_id
                else:
                    branch_id = request.user.branch_id
                if branch_id and admission.visit and admission.visit.branch_id != branch_id:
                    admission.visit.branch_id = branch_id
                    admission.visit.save(update_fields=["branch"])

            bed.status = BedStatus.OCCUPIED
            bed.save(update_fields=["status"])

        return Response(AdmissionSerializer(admission).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], url_path="discharge")
    def discharge(self, request, pk=None):
        admission = self.get_object()
        if admission.status != AdmissionStatus.ADMITTED:
            raise ValidationError({"detail": "Admission is already closed."})

        serializer = DischargeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        with transaction.atomic():
            admission.status = (
                AdmissionStatus.DECEASED if serializer.validated_data["discharge_type"] == "DECEASED"
                else AdmissionStatus.DISCHARGED
            )
            admission.discharge_type = serializer.validated_data["discharge_type"]
            admission.discharge_summary = serializer.validated_data["discharge_summary"]
            admission.discharge_date = timezone.now()
            admission.discharge_by = request.user
            admission.save()

            admission.bed.status = BedStatus.AVAILABLE
            admission.bed.save(update_fields=["status"])

        return Response(AdmissionSerializer(admission).data)

    @action(detail=True, methods=["post"], url_path="transfer-bed")
    def transfer_bed(self, request, pk=None):
        admission = self.get_object()
        to_bed_id = request.data.get("to_bed")
        reason = request.data.get("reason", "")
        to_bed = Bed.objects.filter(pk=to_bed_id).first()
        if not to_bed:
            raise ValidationError({"to_bed": "Bed not found."})
        if to_bed.status != BedStatus.AVAILABLE:
            raise ValidationError({"to_bed": "Destination bed is not available."})

        with transaction.atomic():
            old_bed = admission.bed
            BedTransfer.objects.create(
                admission=admission, from_bed=old_bed, to_bed=to_bed,
                reason=reason, transferred_by=request.user,
            )
            old_bed.status = BedStatus.AVAILABLE
            old_bed.save(update_fields=["status"])
            to_bed.status = BedStatus.OCCUPIED
            to_bed.save(update_fields=["status"])
            admission.bed = to_bed
            admission.save(update_fields=["bed"])

        return Response(AdmissionSerializer(admission).data)

    @action(detail=False, methods=["get"], url_path="active")
    def active(self, request):
        qs = self.get_queryset().filter(status=AdmissionStatus.ADMITTED)
        return Response(AdmissionListSerializer(qs, many=True).data)

    @action(detail=True, methods=["get"], url_path="billing")
    def billing(self, request, pk=None):
        """
        Consolidated bill for this admission. Self-healing runs on every lookup.
        Cancelled ("deleted") invoices are excluded so they neither show up
        nor count towards the totals.
        """
        admission = self.get_object()

        with transaction.atomic():
            ensure_admission_visit(admission)
            backfill_orphaned_invoices(admission)

        invoices = (
            Invoice.objects.filter(visit=admission.visit)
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
            "admission_number": admission.admission_number,
            "patient_name": admission.patient.full_name,
            "has_visit": True,
            "visit_number": admission.visit.visit_number,
            "invoices": InvoiceSerializer(invoices, many=True).data,
            "breakdown": {
                k: {"count": v["count"], "total": str(v["total"]), "paid": str(v["paid"])}
                for k, v in breakdown.items()
            },
            "grand_total": str(grand_total),
            "amount_paid": str(amount_paid),
            "balance": str(grand_total - amount_paid),
        })

    @action(detail=True, methods=["post"], url_path="order-lab")
    def order_lab(self, request, pk=None):
        admission = self.get_object()
        serializer = OrderLabSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        test = LabTestCatalog.objects.filter(pk=serializer.validated_data["test"], is_active=True).first()
        if not test:
            raise ValidationError({"test": "Lab test not found."})

        with transaction.atomic():
            consultation = ensure_admission_consultation(admission)
            order = LabOrder.objects.create(
                consultation=consultation, test=test, ordered_by=request.user,
            )
            invoice = Invoice.objects.create(
                patient=admission.patient,
                visit=consultation.visit,
                source_type=InvoiceSourceType.LAB,
                description=f"Lab Test - {test.name} ({admission.admission_number})",
                amount=test.price,
            )
            order.invoice = invoice
            order.save(update_fields=["invoice"])

        return Response(LabOrderSerializer(order, context={"request": request}).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], url_path="order-radiology")
    def order_radiology(self, request, pk=None):
        admission = self.get_object()
        serializer = OrderRadiologySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        test = RadiologyTestCatalog.objects.filter(pk=serializer.validated_data["test"], is_active=True).first()
        if not test:
            raise ValidationError({"test": "Radiology test not found."})

        with transaction.atomic():
            consultation = ensure_admission_consultation(admission)
            order = RadiologyOrder.objects.create(
                consultation=consultation, test=test, ordered_by=request.user,
            )
            invoice = Invoice.objects.create(
                patient=admission.patient,
                visit=consultation.visit,
                source_type=InvoiceSourceType.RADIOLOGY,
                description=f"Radiology - {test.name} ({admission.admission_number})",
                amount=test.price,
            )
            order.invoice = invoice
            order.save(update_fields=["invoice"])

        return Response(RadiologyOrderSerializer(order).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], url_path="order-procedure")
    def order_procedure(self, request, pk=None):
        admission = self.get_object()
        serializer = OrderProcedureSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        procedure = ProcedureCatalog.objects.filter(pk=serializer.validated_data["procedure"], is_active=True).first()
        if not procedure:
            raise ValidationError({"procedure": "Procedure not found."})

        with transaction.atomic():
            visit = ensure_admission_visit(admission)
            proc = InpatientProcedure.objects.create(
                admission=admission, procedure=procedure,
                notes=serializer.validated_data.get("notes", ""),
                ordered_by=request.user,
            )
            invoice = Invoice.objects.create(
                patient=admission.patient,
                visit=visit,
                source_type=InvoiceSourceType.PROCEDURE,
                description=f"Procedure - {procedure.name} ({admission.admission_number})",
                amount=procedure.price,
            )
            proc.invoice = invoice
            proc.save(update_fields=["invoice"])

        return Response(InpatientProcedureSerializer(proc).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], url_path="add-diagnosis")
    def add_diagnosis(self, request, pk=None):
        # No "admission closed" check: diagnoses can be corrected after discharge.
        admission = self.get_object()

        serializer = AddAdmissionDiagnosisSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        d = serializer.validated_data

        icd = ICD10Code.objects.filter(code__iexact=d["code"].strip()).first()
        if not icd:
            raise ValidationError({"code": "ICD-10 code not found. Add it from the search box first."})
        if admission.diagnoses.filter(code__iexact=icd.code).exists():
            raise ValidationError({"code": f"{icd.code} is already on this admission."})

        with transaction.atomic():
            # The first diagnosis is always primary; otherwise only if asked.
            make_primary = d["is_primary"] or not admission.diagnoses.exists()
            if make_primary:
                admission.diagnoses.filter(is_primary=True).update(is_primary=False)
            diagnosis = AdmissionDiagnosis.objects.create(
                admission=admission, icd10=icd, code=icd.code, description=icd.description,
                is_primary=make_primary, notes=d.get("notes", ""), diagnosed_by=request.user,
            )
            admission.icd10_codes.add(icd)  # keep the existing M2M in sync
            # Fill the free-text field only if nobody has typed one.
            if make_primary and not admission.admission_diagnosis.strip():
                admission.admission_diagnosis = f"{icd.code} — {icd.description}"
                admission.save(update_fields=["admission_diagnosis"])

        return Response(AdmissionDiagnosisSerializer(diagnosis).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["delete"], url_path=r"diagnoses/(?P<diagnosis_id>[^/.]+)")
    def remove_diagnosis(self, request, pk=None, diagnosis_id=None):
        # No "admission closed" check: diagnoses can be corrected after discharge.
        admission = self.get_object()

        diagnosis = admission.diagnoses.filter(pk=diagnosis_id).first()
        if not diagnosis:
            raise NotFound("Diagnosis not found on this admission.")

        with transaction.atomic():
            was_primary = diagnosis.is_primary
            icd = diagnosis.icd10
            diagnosis.delete()
            if icd:
                admission.icd10_codes.remove(icd)
            if was_primary:  # promote the oldest remaining one
                nxt = admission.diagnoses.order_by("diagnosed_at").first()
                if nxt:
                    nxt.is_primary = True
                    nxt.save(update_fields=["is_primary"])
        return Response(status=status.HTTP_204_NO_CONTENT)
    
    
class BedTransferViewSet(BaseModelViewSet):
    queryset = BedTransfer.objects.select_related("from_bed", "to_bed").all()
    serializer_class = BedTransferSerializer
    filterset_fields = ["admission"]
    http_method_names = ["get", "head", "options"]  # created only via Admission.transfer-bed


# ---------------------------------------------------------------------------
# Clinical activity while admitted
# ---------------------------------------------------------------------------
class WardRoundViewSet(BaseModelViewSet):
    queryset = WardRound.objects.select_related("doctor").all()
    serializer_class = WardRoundSerializer
    filterset_fields = ["admission", "doctor"]

    def perform_create(self, serializer):
        serializer.save(doctor=self.request.user)


class NursingNoteViewSet(BaseModelViewSet):
    queryset = NursingNote.objects.select_related("nurse").all()
    serializer_class = NursingNoteSerializer
    filterset_fields = ["admission", "shift"]

    def perform_create(self, serializer):
        serializer.save(nurse=self.request.user)


class InpatientVitalsViewSet(BaseModelViewSet):
    queryset = InpatientVitals.objects.all()
    serializer_class = InpatientVitalsSerializer
    filterset_fields = ["admission"]

    def perform_create(self, serializer):
        serializer.save(recorded_by=self.request.user)


# ---------------------------------------------------------------------------
# Inpatient medication (separate from OPD Prescription/PharmacyDispense)
# ---------------------------------------------------------------------------
MED_ORDER_EDIT_ROLES = (Role.DOCTOR, Role.SUPER_ADMIN, Role.GROUP_ADMIN)
 
 
class MedicationOrderViewSet(BaseModelViewSet):
    queryset = (
        MedicationOrder.objects
        .select_related("medicine", "ordered_by", "admission", "admission__patient",
                        "admission__visit", "admission__visit__branch")
        .prefetch_related("administrations")
        .all()
    )
    serializer_class = MedicationOrderSerializer
    filterset_fields = ["admission", "is_active"]
    pagination_class = None
 
    def get_queryset(self):
        qs = super().get_queryset()
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)
        if accessible is not None:
            qs = qs.filter(admission__visit__branch_id__in=accessible)
        return qs
 
    def perform_create(self, serializer):
        serializer.save(ordered_by=self.request.user)
 
    def _guard_editable(self, order):
        if self.request.user.role not in MED_ORDER_EDIT_ROLES:
            raise PermissionDenied("Only doctors can edit medication orders.")
        if not order.is_active:
            raise ValidationError({"detail": "This order was discontinued and can no longer be edited."})
 
    def perform_update(self, serializer):
        order = serializer.instance
        self._guard_editable(order)
        data = serializer.validated_data
        data.pop("admission", None)  # an order never moves to another admission
        new_medicine = data.get("medicine")
        if new_medicine and new_medicine.pk != order.medicine_id and order.administrations.exists():
            raise ValidationError({
                "medicine": "Doses of this medicine were already given. Discontinue the order and create a new one."
            })
        serializer.save()
 
    @action(detail=True, methods=["post"], url_path="discontinue")
    def discontinue(self, request, pk=None):
        order = self.get_object()
        order.is_active = False
        order.end_date = timezone.now()
        order.save(update_fields=["is_active", "end_date"])
        return Response(MedicationOrderSerializer(order).data)


 

class MedicationAdministrationViewSet(BaseModelViewSet):
    queryset = MedicationAdministration.objects.select_related(
        "medication_order__medicine", "medication_order__admission__visit__branch", "batch", "invoice",
        "administered_by",
    ).all()
    serializer_class = MedicationAdministrationSerializer
    filterset_fields = ["medication_order", "status"]

    def get_queryset(self):
        qs = super().get_queryset()
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)
        if accessible is not None:
            qs = qs.filter(medication_order__admission__visit__branch_id__in=accessible)
        return qs

    def perform_create(self, serializer):
        order = serializer.validated_data["medication_order"]
        status_value = serializer.validated_data.get("status", AdministrationStatus.GIVEN)
        admission = order.admission

        # The queryset above is branch-scoped, but the order arrives as an id in
        # the payload, so enforce the same scope here: you cannot record a dose
        # against another branch's admission by guessing its order id.
        from branches.permissions import get_accessible_branch_ids
        accessible = get_accessible_branch_ids(self.request.user)
        if accessible is not None:
            order_branch_id = admission.visit.branch_id if admission.visit_id else None
            if order_branch_id not in accessible:
                raise PermissionDenied("This medication order belongs to a different branch.")

        # A discontinued order (the DC button, or an edit-then-discontinue) must
        # not keep being given or billed.
        if not order.is_active:
            raise ValidationError({"detail": "This medication order was discontinued. Create a new order to give it again."})

        if admission.status != AdmissionStatus.ADMITTED:
            raise ValidationError({"detail": "This admission is already closed. Doses can no longer be recorded."})

        if status_value == AdministrationStatus.GIVEN and not order.is_currently_due:
            raise ValidationError({
                "detail": f"This dose was already given at {order.last_administered_at:%H:%M} and is not due again until {order.next_due_at:%H:%M}."
            })

        # MISSED / REFUSED / HELD: record only - no stock movement, no billing.
        if status_value != AdministrationStatus.GIVEN:
            serializer.save(administered_by=self.request.user)
            return

        # Read the order's CURRENT medicine and quantity. Doctors can now edit
        # these while the order is active, so a dose always uses the latest
        # values; doses already given keep the invoice they were billed with.
        medicine = order.medicine
        quantity = order.quantity
        admission_branch_id = admission.visit.branch_id if admission.visit_id else None

        # Without a branch we can't know which stock to draw from, so say so
        # instead of reporting a misleading "out of stock".
        if admission_branch_id is None:
            raise OutOfStockError(
                "This admission's visit has no branch set, so stock cannot be located. "
                "Ask an administrator to assign the branch."
            )

        today = timezone.localdate()

        with transaction.atomic():
            # Unexpired stock at the admitting branch only, FEFO (earliest expiry first).
            # select_for_update locks the rows so two nurses can't draw the same stock
            # at the same moment.
            branch_batches = list(
                MedicineBatch.objects.select_for_update()
                .filter(
                    medicine=medicine,
                    branch_id=admission_branch_id,
                    expiry_date__gte=today,
                    quantity_remaining__gt=0,
                )
                .order_by("expiry_date")
            )

            batch = next((b for b in branch_batches if b.quantity_remaining >= quantity), None)

            if batch is None:
                available = sum(b.quantity_remaining for b in branch_batches)
                if available == 0:
                    raise OutOfStockError(
                        f"{medicine.name} has no unexpired stock at this branch."
                    )
                raise OutOfStockError(
                    f"{medicine.name}: {quantity} needed but no single batch has that many "
                    f"({available} in total across batches at this branch). "
                    f"Receive the stock as one batch or reduce the order quantity."
                )

            admin_record = serializer.save(administered_by=self.request.user, batch=batch)

            batch.quantity_remaining -= quantity
            batch.save(update_fields=["quantity_remaining"])

            StockTransaction.objects.create(
                medicine=medicine, batch=batch, transaction_type=StockTransactionType.STOCK_OUT,
                quantity=quantity, reason=f"Inpatient administration - {admission.admission_number}",
                performed_by=self.request.user,
            )

            # A custom agreed amount per dose wins over the list price.
            amount = order.line_amount if order.line_amount is not None else medicine.unit_price * quantity

            invoice = Invoice.objects.create(
                patient=admission.patient,
                visit=admission.visit,
                source_type=InvoiceSourceType.PHARMACY,
                description=f"Inpatient Medication - {medicine.name} x{quantity} ({admission.admission_number})",
                amount=amount,
            )
            admin_record.invoice = invoice
            admin_record.save(update_fields=["invoice"])


# ---------------------------------------------------------------------------
# Procedures (catalog + performed)
# ---------------------------------------------------------------------------
PROCEDURE_ADD_ROLES = (Role.DOCTOR, Role.NURSE, Role.SUPER_ADMIN, Role.GROUP_ADMIN)


class CanAddProcedure(BasePermission):
    message = "You are not permitted to add procedures."

    def has_permission(self, request, view):
        u = request.user
        return bool(u and u.is_authenticated and u.role in PROCEDURE_ADD_ROLES)


class DuplicateProcedureError(APIException):
    status_code = status.HTTP_409_CONFLICT
    default_detail = "A procedure with this name already exists."
    default_code = "duplicate_procedure"


class ProcedureCatalogViewSet(BaseModelViewSet):
    queryset = ProcedureCatalog.objects.filter(is_active=True)
    serializer_class = ProcedureCatalogSerializer
    permission_classes = [ReadOnlyOrSuperAdmin]
    search_fields = ["name", "code"]
    pagination_class = None

    AUTOCOMPLETE_LIMIT = 1000  # well above the catalog size: "show me everything" works

    def get_permissions(self):
        if self.action == "autocomplete":
            return [IsAuthenticated()]
        if self.action == "quick_add":
            return [IsAuthenticated(), CanAddProcedure()]
        return super().get_permissions()

    @action(detail=False, methods=["get"], url_path="autocomplete")
    def autocomplete(self, request):
        """All active procedures, or those matching ?q= on name/code (prefix matches first)."""
        q = request.query_params.get("q", "").strip()
        qs = ProcedureCatalog.objects.filter(is_active=True)
        if q:
            qs = qs.filter(Q(name__icontains=q) | Q(code__icontains=q)).annotate(
                _rank=Case(
                    When(name__istartswith=q, then=Value(0)),
                    default=Value(1),
                    output_field=IntegerField(),
                )
            ).order_by("_rank", "name")
        else:
            qs = qs.order_by("name")
        return Response(ProcedureCatalogSerializer(qs[: self.AUTOCOMPLETE_LIMIT], many=True).data)

    @action(detail=False, methods=["post"], url_path="quick-add")
    def quick_add(self, request):
        import uuid
        serializer = QuickAddProcedureSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        d = serializer.validated_data

        existing = ProcedureCatalog.objects.filter(name__iexact=d["name"]).first()
        if existing:
            if existing.is_active:
                raise DuplicateProcedureError(
                    f'"{existing.name}" already exists (KES {existing.price}). Search for it and select it instead.'
                )
            raise DuplicateProcedureError(
                f'"{existing.name}" already exists but is deactivated. Ask an administrator to reactivate it.'
            )

        code = d["code"]
        if code:
            # all_objects so a soft-deleted procedure's code is also treated as taken
            if ProcedureCatalog.all_objects.filter(code__iexact=code).exists():
                raise ValidationError({"code": f'The code "{code}" is already used. Leave it blank to auto-generate one.'})
        else:
            while True:
                code = f"PRC-{uuid.uuid4().hex[:6].upper()}"
                if not ProcedureCatalog.all_objects.filter(code=code).exists():
                    break

        procedure = ProcedureCatalog.objects.create(
            code=code, name=d["name"], price=d["price"], is_active=True,
        )
        return Response(ProcedureCatalogSerializer(procedure).data, status=status.HTTP_201_CREATED)


class InpatientProcedureViewSet(BaseModelViewSet):
    queryset = InpatientProcedure.objects.select_related("procedure", "admission", "invoice").all()
    serializer_class = InpatientProcedureSerializer
    filterset_fields = ["admission", "status"]
    pagination_class = None

    @action(detail=True, methods=["post"], url_path="complete")
    def complete(self, request, pk=None):
        proc = self.get_object()
        if proc.status != ProcedureStatus.ORDERED:
            raise ValidationError({"detail": "Only ordered procedures can be marked complete."})
        proc.status = ProcedureStatus.COMPLETED
        proc.performed_by = request.user
        proc.completed_at = timezone.now()
        proc.save(update_fields=["status", "performed_by", "completed_at"])
        return Response(InpatientProcedureSerializer(proc).data)

    @action(detail=True, methods=["post"], url_path="cancel")
    def cancel(self, request, pk=None):
        """
        POST /inpatient-procedures/{id}/cancel/
        Cancels a procedure that has not been done yet and its invoice. Refused if the
        patient has already paid something towards it (refund first).
        """
        proc = self.get_object()
        if proc.status != ProcedureStatus.ORDERED:
            raise ValidationError({"detail": "Only procedures that haven't been done yet can be cancelled."})
        with transaction.atomic():
            if proc.invoice_id and proc.invoice.status != "CANCELLED":
                cancel_invoice_for_removal(proc.invoice)
            proc.status = ProcedureStatus.CANCELLED
            proc.save(update_fields=["status"])
        return Response(InpatientProcedureSerializer(proc).data)

# ---------------------------------------------------------------------------
# Bed / ward billing
# ---------------------------------------------------------------------------
class BedChargeViewSet(BaseModelViewSet):
    queryset = BedCharge.objects.select_related("bed").all()
    serializer_class = BedChargeSerializer
    filterset_fields = ["admission"]
    permission_classes = [IsCashierOrAccountant]
    http_method_names = ["get", "post", "head", "options"]

    @action(detail=False, methods=["post"], url_path="generate-today")
    def generate_today(self, request):
        created = generate_daily_bed_charges()
        return Response({"generated": len(created), "charge_ids": created})