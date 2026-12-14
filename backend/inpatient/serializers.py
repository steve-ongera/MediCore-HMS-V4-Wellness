from rest_framework import serializers
from decimal import Decimal
from api.models import Invoice, InvoiceSourceType
from .models import (
    Ward, Bed, Admission, BedTransfer, WardRound, NursingNote,
    InpatientVitals, MedicationOrder, MedicationAdministration, BedCharge, ProcedureCatalog, InpatientProcedure , AdmissionDiagnosis,
)
from api.models import LabOrder, RadiologyOrder


class WardSerializer(serializers.ModelSerializer):
    bed_capacity = serializers.IntegerField(read_only=True)
    occupied_beds = serializers.IntegerField(read_only=True)
    is_active = serializers.BooleanField(default=True)
    branch_name = serializers.CharField(source="branch.name", read_only=True, default=None)

    class Meta:
        model = Ward
        fields = [
            "id", "name", "ward_type", "floor", "gender_restriction",
            "default_daily_rate", "bed_capacity", "occupied_beds", "is_active",
            "branch", "branch_name",
        ]


class BedSerializer(serializers.ModelSerializer):
    ward_name = serializers.CharField(source="ward.name", read_only=True)
    branch_name = serializers.SerializerMethodField()
    daily_rate = serializers.DecimalField(max_digits=10, decimal_places=2, read_only=True)
    current_patient = serializers.SerializerMethodField()

    class Meta:
        model = Bed
        fields = [
            "id", "ward", "ward_name", "bed_number", "status",
            "daily_rate_override", "daily_rate", "current_patient", "branch_name",
        ]

    def get_branch_name(self, obj):
        return obj.ward.branch.name if obj.ward.branch_id else None

    def get_current_patient(self, obj):
        admission = obj.admissions.filter(status="ADMITTED").first()
        if not admission:
            return None
        return {"admission_id": str(admission.id), "patient_name": admission.patient.full_name}

class BedTransferSerializer(serializers.ModelSerializer):
    from_bed_label = serializers.CharField(source="from_bed.bed_number", read_only=True)
    to_bed_label = serializers.CharField(source="to_bed.bed_number", read_only=True)

    class Meta:
        model = BedTransfer
        fields = [
            "id", "admission", "from_bed", "from_bed_label", "to_bed", "to_bed_label",
            "reason", "transferred_by", "transferred_at",
        ]
        read_only_fields = ["id", "from_bed", "transferred_by", "transferred_at"]


class WardRoundSerializer(serializers.ModelSerializer):
    doctor_name = serializers.CharField(source="doctor.get_full_name", read_only=True)

    class Meta:
        model = WardRound
        fields = ["id", "admission", "doctor", "doctor_name", "notes", "plan", "round_date"]
        read_only_fields = ["id", "doctor", "round_date"]


class NursingNoteSerializer(serializers.ModelSerializer):
    nurse_name = serializers.CharField(source="nurse.get_full_name", read_only=True)

    class Meta:
        model = NursingNote
        fields = ["id", "admission", "nurse", "nurse_name", "shift", "note", "created_at"]
        read_only_fields = ["id", "nurse", "created_at"]


class InpatientVitalsSerializer(serializers.ModelSerializer):
    bmi = serializers.DecimalField(max_digits=5, decimal_places=2, read_only=True)

    class Meta:
        model = InpatientVitals
        fields = [
            "id", "admission", "shift", "weight_kg", "height_cm", "bmi", "temperature_c",
            "pulse_bpm", "respiratory_rate", "bp_systolic", "bp_diastolic",
            "oxygen_saturation", "recorded_by", "recorded_at",
        ]
        read_only_fields = ["id", "bmi", "recorded_by", "recorded_at"]


class MedicationOrderSerializer(serializers.ModelSerializer):
    medicine_name = serializers.CharField(source="medicine.name", read_only=True)
    ordered_by_name = serializers.CharField(source="ordered_by.get_full_name", read_only=True)
    ordered_by_role = serializers.CharField(source="ordered_by.role", read_only=True)
    patient_name = serializers.CharField(source="admission.patient.full_name", read_only=True)
    admission_number = serializers.CharField(source="admission.admission_number", read_only=True)
    is_currently_due = serializers.BooleanField(read_only=True)
    next_due_at = serializers.DateTimeField(read_only=True)
    last_administered_at = serializers.DateTimeField(read_only=True)

    unit_price = serializers.DecimalField(source="medicine.unit_price", max_digits=12, decimal_places=2, read_only=True)
    # Writable: PATCH {"line_amount": 100} sets a custom total PER DOSE for the whole line,
    # PATCH {"line_amount": null} goes back to unit price x quantity.
    line_amount = serializers.DecimalField(
        max_digits=10, decimal_places=2, min_value=Decimal("0.01"),
        required=False, allow_null=True,
    )
    total_amount = serializers.SerializerMethodField()
    has_administrations = serializers.SerializerMethodField()
    is_locked = serializers.SerializerMethodField()

    def get_total_amount(self, obj):
        """Custom per-dose amount if one was set, otherwise list price x quantity."""
        if obj.line_amount is not None:
            return str(obj.line_amount)
        return str(obj.medicine.unit_price * obj.quantity)

    def get_has_administrations(self, obj):
        # .all() so a prefetch_related("administrations") is reused (no extra query)
        return len(obj.administrations.all()) > 0

    def get_is_locked(self, obj):
        # An inpatient order can be adjusted while it is active; only a
        # discontinued order is frozen.
        return not obj.is_active

    class Meta:
        model = MedicationOrder
        fields = [
            "id", "admission", "admission_number", "patient_name", "medicine", "medicine_name",
            "dosage", "route", "frequency", "quantity", "start_date", "end_date",
            "is_active", "ordered_by", "ordered_by_name", "ordered_by_role",
            "is_currently_due", "next_due_at", "last_administered_at",
            "unit_price", "line_amount", "total_amount", "has_administrations", "is_locked",
        ]
        read_only_fields = ["id", "start_date", "ordered_by"]

 
class MedicationAdministrationSerializer(serializers.ModelSerializer):
    administered_by_name = serializers.CharField(source="administered_by.get_full_name", read_only=True)
    administered_by_role = serializers.CharField(source="administered_by.role", read_only=True)
    medicine_name = serializers.CharField(source="medication_order.medicine.name", read_only=True)

    class Meta:
        model = MedicationAdministration
        fields = [
            "id", "medication_order", "medicine_name", "administered_by", "administered_by_name",
            "administered_by_role", "status", "notes", "batch", "invoice", "administered_at",
        ]
        read_only_fields = ["id", "administered_by", "batch", "invoice", "administered_at"]


class BedChargeSerializer(serializers.ModelSerializer):
    bed_label = serializers.CharField(source="bed.bed_number", read_only=True)

    class Meta:
        model = BedCharge
        fields = ["id", "admission", "bed", "bed_label", "charge_date", "amount", "invoice"]
        read_only_fields = ["id", "invoice"]




class AdmissionDiagnosisSerializer(serializers.ModelSerializer):
    diagnosed_by_name = serializers.CharField(source="diagnosed_by.get_full_name", read_only=True)

    class Meta:
        model = AdmissionDiagnosis
        fields = ["id", "admission", "icd10", "code", "description", "is_primary",
                  "notes", "diagnosed_by", "diagnosed_by_name", "diagnosed_at"]
        read_only_fields = fields


class AddAdmissionDiagnosisSerializer(serializers.Serializer):
    code = serializers.CharField(max_length=10)
    is_primary = serializers.BooleanField(default=False)
    notes = serializers.CharField(required=False, allow_blank=True, default="", max_length=255)


class InpatientProcedureSerializer(serializers.ModelSerializer):
    procedure_name = serializers.CharField(source="procedure.name", read_only=True)
    procedure_price = serializers.DecimalField(source="procedure.price", max_digits=10, decimal_places=2, read_only=True)
    amount = serializers.SerializerMethodField()
    invoice_status = serializers.CharField(source="invoice.status", read_only=True, default=None)
    ordered_by_name = serializers.CharField(source="ordered_by.get_full_name", read_only=True)
    performed_by_name = serializers.CharField(source="performed_by.get_full_name", read_only=True)

    class Meta:
        model = InpatientProcedure
        fields = [
            "id", "admission", "procedure", "procedure_name", "procedure_price", "amount",
            "status", "notes", "ordered_by", "ordered_by_name", "performed_by", "performed_by_name",
            "invoice", "invoice_status", "ordered_at", "completed_at",
        ]
        read_only_fields = ["id", "ordered_by", "invoice", "ordered_at", "completed_at"]

    def get_amount(self, obj):
        """What the patient is actually billed: the invoice amount, falling back to the list price."""
        return str(obj.invoice.amount) if obj.invoice_id else str(obj.procedure.price)


class AdmissionSerializer(serializers.ModelSerializer):
    patient_name = serializers.CharField(source="patient.full_name", read_only=True)
    hospital_number = serializers.CharField(source="patient.hospital_number", read_only=True)
    ward_name = serializers.CharField(source="bed.ward.name", read_only=True)
    bed_number = serializers.CharField(source="bed.bed_number", read_only=True)
    admitting_doctor_name = serializers.CharField(source="admitting_doctor.get_full_name", read_only=True)
    attending_doctor_name = serializers.CharField(source="attending_doctor.get_full_name", read_only=True)
    length_of_stay_days = serializers.IntegerField(read_only=True)
    consultation_id = serializers.SerializerMethodField()
    lab_orders = serializers.SerializerMethodField()
    radiology_orders = serializers.SerializerMethodField()

    ward_rounds = WardRoundSerializer(many=True, read_only=True)
    nursing_notes = NursingNoteSerializer(many=True, read_only=True)
    vitals = InpatientVitalsSerializer(many=True, read_only=True)
    medication_orders = MedicationOrderSerializer(many=True, read_only=True)
    bed_transfers = BedTransferSerializer(many=True, read_only=True)
    procedures = InpatientProcedureSerializer(many=True, read_only=True)
    diagnoses = AdmissionDiagnosisSerializer(many=True, read_only=True)

    class Meta:
        model = Admission
        fields = [
            "id", "admission_number", "patient", "patient_name", "hospital_number", "visit",
            "consultation_id", "bed", "ward_name", "bed_number", "admitting_doctor", "admitting_doctor_name",
            "attending_doctor", "attending_doctor_name", "admitted_by", "admission_type",
            "admission_diagnosis", "icd10_codes", "admission_date", "expected_discharge_date",
            "status", "discharge_date", "discharge_type", "discharge_summary", "discharge_by",
            "length_of_stay_days", "ward_rounds", "nursing_notes", "vitals",
            "medication_orders", "bed_transfers", "procedures", "lab_orders", "radiology_orders", "diagnoses",
        ]
        read_only_fields = [
            "id", "admission_number", "admitted_by", "admission_date", "status",
            "discharge_date", "discharge_by",
        ]

    def get_consultation_id(self, obj):
        if obj.visit and hasattr(obj.visit, "consultation"):
            return str(obj.visit.consultation.id)
        return None

    def get_lab_orders(self, obj):
        from api.serializers import LabOrderSerializer
        if obj.visit and hasattr(obj.visit, "consultation"):
            orders = obj.visit.consultation.lab_orders.all().order_by("-ordered_at")
            return LabOrderSerializer(orders, many=True, context=self.context).data
        return []

    def get_radiology_orders(self, obj):
        from api.serializers import RadiologyOrderSerializer
        if obj.visit and hasattr(obj.visit, "consultation"):
            orders = obj.visit.consultation.radiology_orders.all().order_by("-ordered_at")
            return RadiologyOrderSerializer(orders, many=True, context=self.context).data
        return []

class AdmissionListSerializer(serializers.ModelSerializer):
    """Lightweight shape for the admissions/ward board list."""
    patient_name = serializers.CharField(source="patient.full_name", read_only=True)
    hospital_number = serializers.CharField(source="patient.hospital_number", read_only=True)
    ward_name = serializers.CharField(source="bed.ward.name", read_only=True)
    bed_number = serializers.CharField(source="bed.bed_number", read_only=True)
    attending_doctor_name = serializers.CharField(source="attending_doctor.get_full_name", read_only=True)
    length_of_stay_days = serializers.IntegerField(read_only=True)
    branch_name = serializers.SerializerMethodField()

    class Meta:
        model = Admission
        fields = [
            "id", "admission_number", "patient_name", "hospital_number", "ward_name",
            "bed_number", "attending_doctor_name", "admission_type", "status",
            "admission_date", "length_of_stay_days", "branch_name",
        ]

    def get_branch_name(self, obj):
        return obj.visit.branch.name if obj.visit_id and obj.visit.branch_id else None


class DischargeSerializer(serializers.Serializer):
    discharge_type = serializers.ChoiceField(choices=["NORMAL", "DAMA", "REFERRED", "DECEASED", "ABSCONDED"])
    discharge_summary = serializers.CharField()


class AdmitPatientSerializer(serializers.Serializer):
    """Accepts patient + bed + clinical info in one shot to open an Admission."""
    patient = serializers.UUIDField()
    visit = serializers.UUIDField(required=False, allow_null=True)
    bed = serializers.UUIDField()
    admitting_doctor = serializers.UUIDField()
    attending_doctor = serializers.UUIDField(required=False, allow_null=True)
    admission_type = serializers.ChoiceField(choices=["EMERGENCY", "ELECTIVE", "TRANSFER_IN", "MATERNITY"])
    admission_diagnosis = serializers.CharField(required=False, allow_blank=True, default="")
    expected_discharge_date = serializers.DateField(required=False, allow_null=True)
    
    

class ProcedureCatalogSerializer(serializers.ModelSerializer):
    is_active = serializers.BooleanField(default=True)

    class Meta:
        model = ProcedureCatalog
        fields = ["id", "code", "name", "price", "is_active"]

class QuickAddProcedureSerializer(serializers.Serializer):
    """A missing procedure, added on the spot by clinical staff."""
    name = serializers.CharField(max_length=150)
    # > 0 on purpose: a 0 price makes 0-amount invoices.
    price = serializers.DecimalField(max_digits=10, decimal_places=2, min_value=Decimal("0.01"))
    code = serializers.CharField(max_length=20, required=False, allow_blank=True, default="")

    def validate_name(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Name is required.")
        return value

    def validate_code(self, value):
        return value.strip().upper()


class OrderProcedureSerializer(serializers.Serializer):
    procedure = serializers.UUIDField()
    notes = serializers.CharField(required=False, allow_blank=True, default="")


class OrderLabSerializer(serializers.Serializer):
    test = serializers.UUIDField()


class OrderRadiologySerializer(serializers.Serializer):
    test = serializers.UUIDField()



class BulkCreateBedsSerializer(serializers.Serializer):
    ward = serializers.UUIDField()
    prefix = serializers.CharField(max_length=10, required=False, allow_blank=True, default="")
    start = serializers.IntegerField(min_value=0, default=1)
    count = serializers.IntegerField(min_value=1, max_value=100)
    daily_rate_override = serializers.DecimalField(
        max_digits=10, decimal_places=2, min_value=Decimal("0"), required=False, allow_null=True
    )

    def validate_prefix(self, value):
        return value.strip()