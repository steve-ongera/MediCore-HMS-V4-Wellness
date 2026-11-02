#emergency/serializers.py
from rest_framework import serializers

from .models import (
    EmergencyBay, EmergencyVisit, TriageVitals, EmergencyNote,
    EmergencyProcedureCatalog, EmergencyProcedure,
    EmergencyMedicationOrder, EmergencyMedicationAdministration,
    EmergencyBayCharge, EmergencyLabOrder, EmergencyLabResult,  EmergencyDiagnosis,
)
from decimal import Decimal

class EmergencyBaySerializer(serializers.ModelSerializer):
    is_active = serializers.BooleanField(default=True)
    branch_name = serializers.CharField(source="branch.name", read_only=True, default=None)
    current_patient = serializers.SerializerMethodField()

    class Meta:
        model = EmergencyBay
        fields = [
            "id", "bay_number", "zone", "hourly_rate", "status", "is_active",
            "branch", "branch_name", "current_patient",
        ]
        # status changes only via disposition flows or /set-status/; branch is server-set
        read_only_fields = ["id", "status", "branch"]
        validators = []  # uniqueness is checked in the viewset (per branch, ignoring deleted)

    def validate_bay_number(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Bay number is required.")
        return value

    def get_current_patient(self, obj):
        ev = (
            obj.emergency_visits.filter(status="IN_ED")
            .select_related("patient", "attending_doctor").first()
        )
        if not ev:
            return None
        p = ev.patient
        return {
            "emergency_visit_id": str(ev.id),
            "patient_name": p.full_name,           # kept: existing screens use these two
            "visit_number": ev.visit_number,
            "hospital_number": p.hospital_number,
            "gender": p.gender,
            "age": p.age,
            "phone": p.phone,
            "triage_level": ev.triage_level,
            "arrival_mode": ev.arrival_mode,
            "chief_complaint": ev.chief_complaint,
            "arrived_at": ev.arrived_at,
            "duration_hours": round(ev.duration_hours, 2),
            "attending_doctor": ev.attending_doctor.get_full_name() if ev.attending_doctor else None,
        }

    

class TriageVitalsSerializer(serializers.ModelSerializer):
    recorded_by_name = serializers.CharField(source="recorded_by.get_full_name", read_only=True)

    class Meta:
        model = TriageVitals
        fields = [
            "id", "emergency_visit", "weight_kg", "temperature_c", "pulse_bpm",
            "respiratory_rate", "bp_systolic", "bp_diastolic", "oxygen_saturation",
            "gcs_score", "pain_score", "recorded_by", "recorded_by_name", "recorded_at",
        ]
        read_only_fields = ["id", "recorded_by", "recorded_at"]


class EmergencyNoteSerializer(serializers.ModelSerializer):
    author_name = serializers.CharField(source="author.get_full_name", read_only=True)

    class Meta:
        model = EmergencyNote
        fields = ["id", "emergency_visit", "author", "author_name", "note", "created_at"]
        read_only_fields = ["id", "author", "created_at"]


class EmergencyProcedureCatalogSerializer(serializers.ModelSerializer):
    is_active = serializers.BooleanField(default=True)

    class Meta:
        model = EmergencyProcedureCatalog
        fields = ["id", "code", "name", "price", "is_active"]


class EmergencyProcedureSerializer(serializers.ModelSerializer):
    procedure_name = serializers.CharField(source="procedure.name", read_only=True)
    procedure_price = serializers.DecimalField(source="procedure.price", max_digits=10, decimal_places=2, read_only=True)
    ordered_by_name = serializers.CharField(source="ordered_by.get_full_name", read_only=True)

    class Meta:
        model = EmergencyProcedure
        fields = [
            "id", "emergency_visit", "procedure", "procedure_name", "procedure_price",
            "status", "notes", "ordered_by", "ordered_by_name", "performed_by",
            "invoice", "ordered_at", "completed_at",
        ]
        read_only_fields = ["id", "ordered_by", "invoice", "ordered_at", "completed_at"]



class EmergencyMedicationOrderSerializer(serializers.ModelSerializer):
    medicine_name = serializers.CharField(source="medicine.name", read_only=True)
    ordered_by_name = serializers.CharField(source="ordered_by.get_full_name", read_only=True)
    patient_name = serializers.CharField(source="emergency_visit.patient.full_name", read_only=True)
    emergency_visit_number = serializers.CharField(source="emergency_visit.visit_number", read_only=True)

    unit_price = serializers.DecimalField(source="medicine.unit_price", max_digits=12, decimal_places=2, read_only=True)
    # Writable: PATCH {"line_amount": 100} sets a custom total for the whole line,
    # PATCH {"line_amount": null} goes back to unit price x quantity.
    line_amount = serializers.DecimalField(
        max_digits=10, decimal_places=2, min_value=Decimal("0.01"),
        required=False, allow_null=True,
    )
    total_amount = serializers.SerializerMethodField()
    is_locked = serializers.SerializerMethodField()

    def get_total_amount(self, obj):
        """Custom line amount if one was set, otherwise list price x quantity."""
        if obj.line_amount is not None:
            return str(obj.line_amount)
        return str(obj.medicine.unit_price * obj.quantity)

    def get_is_locked(self, obj):
        return obj.administrations.exists() or not obj.is_active

    class Meta:
        model = EmergencyMedicationOrder
        fields = [
            "id", "emergency_visit", "emergency_visit_number", "patient_name", "medicine", "medicine_name",
            "dosage", "route", "quantity", "is_active", "ordered_by", "ordered_by_name", "ordered_at",
            "unit_price", "line_amount", "total_amount", "is_locked",
        ]
        read_only_fields = ["id", "ordered_by", "ordered_at"]



class EmergencyMedicationAdministrationSerializer(serializers.ModelSerializer):
    medicine_name = serializers.CharField(source="medication_order.medicine.name", read_only=True)
    administered_by_name = serializers.CharField(source="administered_by.get_full_name", read_only=True)

    class Meta:
        model = EmergencyMedicationAdministration
        fields = [
            "id", "medication_order", "medicine_name", "administered_by", "administered_by_name",
            "status", "batch", "invoice", "administered_at",
        ]
        read_only_fields = ["id", "administered_by", "batch", "invoice", "administered_at"]


class EmergencyBayChargeSerializer(serializers.ModelSerializer):
    bay_number = serializers.CharField(source="bay.bay_number", read_only=True)

    class Meta:
        model = EmergencyBayCharge
        fields = ["id", "emergency_visit", "bay", "bay_number", "hours_charged", "amount", "invoice", "charged_at"]
        read_only_fields = ["id", "invoice", "charged_at"]


class EmergencyLabResultSerializer(serializers.ModelSerializer):
    technologist_name = serializers.CharField(source="technologist.get_full_name", read_only=True)

    class Meta:
        model = EmergencyLabResult
        fields = ["id", "lab_order", "result_text", "result_file", "technologist", "technologist_name", "completed_at"]
        read_only_fields = ["id", "lab_order", "technologist", "completed_at"]



class EmergencyLabOrderSerializer(serializers.ModelSerializer):
    test_name = serializers.CharField(source="test.name", read_only=True)
    test_code = serializers.CharField(source="test.code", read_only=True)
    test_price = serializers.DecimalField(source="test.price", max_digits=10, decimal_places=2, read_only=True)
    amount = serializers.SerializerMethodField()
    patient_name = serializers.CharField(source="emergency_visit.patient.full_name", read_only=True)
    emergency_visit_number = serializers.CharField(source="emergency_visit.visit_number", read_only=True)
    ordered_by_name = serializers.CharField(source="ordered_by.get_full_name", read_only=True)
    invoice_status = serializers.CharField(source="invoice.status", read_only=True, default=None)
    result = serializers.SerializerMethodField()

    class Meta:
        model = EmergencyLabOrder
        fields = [
            "id", "emergency_visit", "emergency_visit_number", "patient_name",
            "test", "test_name", "test_code", "test_price", "amount",
            "status", "is_urgent", "clinical_notes",
            "invoice", "invoice_status", "ordered_by", "ordered_by_name",
            "collected_at", "ordered_at", "result",
        ]
        read_only_fields = fields

    def get_amount(self, obj):
        """What the patient is actually billed: the invoice amount, falling back to the list price."""
        return str(obj.invoice.amount) if obj.invoice_id else str(obj.test.price)

    def get_result(self, obj):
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

    


class OrderEmergencyLabSerializer(serializers.Serializer):
    tests = serializers.ListField(child=serializers.UUIDField(), min_length=1)
    is_urgent = serializers.BooleanField(default=True)
    clinical_notes = serializers.CharField(required=False, allow_blank=True, default="", max_length=255)


class EnterEmergencyLabResultSerializer(serializers.Serializer):
    result_text = serializers.CharField(required=False, allow_blank=True, default="")
    result_file = serializers.FileField(required=False, allow_null=True)

    def validate(self, attrs):
        if not attrs.get("result_text", "").strip() and not attrs.get("result_file"):
            raise serializers.ValidationError("Enter result text or attach a file.")
        return attrs



class EmergencyDiagnosisSerializer(serializers.ModelSerializer):
    diagnosed_by_name = serializers.CharField(source="diagnosed_by.get_full_name", read_only=True)

    class Meta:
        model = EmergencyDiagnosis
        fields = ["id", "emergency_visit", "icd10", "code", "description", "is_primary",
                  "notes", "diagnosed_by", "diagnosed_by_name", "diagnosed_at"]
        read_only_fields = fields


class AddEmergencyDiagnosisSerializer(serializers.Serializer):
    code = serializers.CharField(max_length=10)
    is_primary = serializers.BooleanField(default=False)
    notes = serializers.CharField(required=False, allow_blank=True, default="", max_length=255)



class EmergencyVisitSerializer(serializers.ModelSerializer):
    patient_name = serializers.CharField(source="patient.full_name", read_only=True)
    hospital_number = serializers.CharField(source="patient.hospital_number", read_only=True)
    bay_number = serializers.CharField(source="bay.bay_number", read_only=True)
    attending_doctor_name = serializers.CharField(source="attending_doctor.get_full_name", read_only=True)
    duration_hours = serializers.SerializerMethodField()
    branch_name = serializers.SerializerMethodField()
    lab_orders = EmergencyLabOrderSerializer(many=True, read_only=True)
    diagnoses = EmergencyDiagnosisSerializer(many=True, read_only=True)

    vitals = TriageVitalsSerializer(many=True, read_only=True)
    notes = EmergencyNoteSerializer(many=True, read_only=True)
    procedures = EmergencyProcedureSerializer(many=True, read_only=True)
    medication_orders = EmergencyMedicationOrderSerializer(many=True, read_only=True)
    bay_charges = EmergencyBayChargeSerializer(many=True, read_only=True)

    class Meta:
        model = EmergencyVisit
        fields = [
            "id", "visit_number", "patient", "patient_name", "hospital_number", "visit",
            "bay", "bay_number", "triage_level", "arrival_mode", "chief_complaint",
            "attending_doctor", "attending_doctor_name", "registered_by", "status",
            "arrived_at", "disposition_at", "disposition_notes", "admission", "duration_hours",
            "vitals", "notes", "procedures", "medication_orders", "bay_charges", "branch_name", "lab_orders", "diagnoses",
        ]
        read_only_fields = [
            "id", "visit_number", "registered_by", "status", "arrived_at",
            "disposition_at", "admission",
        ]

    def get_duration_hours(self, obj):
        return round(obj.duration_hours, 2)

    def get_branch_name(self, obj):
        return obj.visit.branch.name if obj.visit_id and obj.visit.branch_id else None


class EmergencyVisitListSerializer(serializers.ModelSerializer):
    patient_name = serializers.CharField(source="patient.full_name", read_only=True)
    hospital_number = serializers.CharField(source="patient.hospital_number", read_only=True)
    bay_number = serializers.CharField(source="bay.bay_number", read_only=True)
    duration_hours = serializers.SerializerMethodField()
    branch_name = serializers.SerializerMethodField()

    class Meta:
        model = EmergencyVisit
        fields = [
            "id", "visit_number", "patient_name", "hospital_number", "bay_number",
            "triage_level", "arrival_mode", "status", "arrived_at", "duration_hours", "branch_name",
        ]

    def get_duration_hours(self, obj):
        return round(obj.duration_hours, 2)

    def get_branch_name(self, obj):
        return obj.visit.branch.name if obj.visit_id and obj.visit.branch_id else None
    
    
class EmergencyVisitListSerializer(serializers.ModelSerializer):
    patient_name = serializers.CharField(source="patient.full_name", read_only=True)
    hospital_number = serializers.CharField(source="patient.hospital_number", read_only=True)
    bay_number = serializers.CharField(source="bay.bay_number", read_only=True)
    duration_hours = serializers.SerializerMethodField()

    class Meta:
        model = EmergencyVisit
        fields = [
            "id", "visit_number", "patient_name", "hospital_number", "bay_number",
            "triage_level", "arrival_mode", "status", "arrived_at", "duration_hours",
        ]

    def get_duration_hours(self, obj):
        return round(obj.duration_hours, 2)


class RegisterEmergencySerializer(serializers.Serializer):
    patient = serializers.UUIDField()
    bay = serializers.UUIDField(required=False, allow_null=True)
    triage_level = serializers.ChoiceField(choices=[1, 2, 3, 4, 5], required=False, allow_null=True)
    arrival_mode = serializers.ChoiceField(choices=["WALK_IN", "AMBULANCE", "POLICE", "REFERRAL", "OTHER"], default="WALK_IN")
    chief_complaint = serializers.CharField(required=False, allow_blank=True, default="")
    attending_doctor = serializers.UUIDField(required=False, allow_null=True)


class DischargeHomeSerializer(serializers.Serializer):
    disposition_notes = serializers.CharField(required=False, allow_blank=True, default="")


class TransferToAdmissionSerializer(serializers.Serializer):
    bed = serializers.UUIDField()
    admitting_doctor = serializers.UUIDField()
    attending_doctor = serializers.UUIDField(required=False, allow_null=True)
    admission_type = serializers.ChoiceField(choices=["EMERGENCY", "ELECTIVE", "TRANSFER_IN", "MATERNITY"], default="EMERGENCY")
    admission_diagnosis = serializers.CharField(required=False, allow_blank=True, default="")
    disposition_notes = serializers.CharField(required=False, allow_blank=True, default="")


class LamaSerializer(serializers.Serializer):
    disposition_notes = serializers.CharField(required=False, allow_blank=True, default="")


class DeceasedSerializer(serializers.Serializer):
    disposition_notes = serializers.CharField(required=False, allow_blank=True, default="")


class OrderEmergencyProcedureSerializer(serializers.Serializer):
    procedure = serializers.UUIDField()
    notes = serializers.CharField(required=False, allow_blank=True, default="")


class AddEmergencyChargeSerializer(serializers.Serializer):
    description = serializers.CharField(max_length=255)
    amount = serializers.DecimalField(max_digits=10, decimal_places=2, min_value=0.01)