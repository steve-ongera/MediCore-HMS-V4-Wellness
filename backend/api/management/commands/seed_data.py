# api/management/commands/seed_data.py
"""
Initial setup for Wellness Medical Center (Kenya Level 2 facility).

Seeds:
  * 1 branch (named from settings.HOSPITAL_NAME)
  * Level 2 departments
  * 7 staff users: group admin/owner, super admin, cashier, 2 doctors,
    pharmacist, ICT support
  * ICD-10 codes (by calling the existing `seed_icd10_codes` command)

Does NOT seed patients, medicines, lab/radiology catalogs or any test data.

Safe to re-run: existing branch / departments / users are left untouched.

Usage:
    python manage.py seed_data
    python manage.py seed_data --password "Other#2026"     # override the default password (password123)
    python manage.py seed_data --reset-passwords           # re-issue passwords for the seeded users
    python manage.py seed_data --skip-icd10
"""
from datetime import date

from django.conf import settings
from django.core.management import call_command
from django.core.management.base import BaseCommand, CommandError
from django.db import models, transaction
from django.utils.text import slugify

from api.models import Department, Role, User

EMAIL_DOMAIN = "wellness.local"  # placeholder - replace with real staff emails after setup
DEFAULT_PASSWORD = "password123"  # initial password for every seeded user - change after first login

# (name, consultation_fee in KES, description)
# Fees are placeholders - adjust to your price list. Only departments patients
# are registered into for a consultation need a non-zero fee.
DEPARTMENTS = [
    ("General Outpatient (OPD)", 500, "General consultation for adults and children."),
    ("Maternal & Child Health / Family Planning", 300, "Antenatal, postnatal and family planning services."),
    ("Child Welfare & Immunization", 0, "Under-five clinic, growth monitoring and immunization."),
    ("Dental / Oral Health", 800, "Basic oral health services."),
    ("Nursing & Triage", 0, "Triage, vitals, injections, dressings and minor procedures."),
    ("Laboratory", 0, "Basic laboratory diagnostics."),
    ("Pharmacy", 0, "Dispensing and stock control."),
    ("Health Records", 0, "Patient registration and health information."),
    ("Accounts & Billing", 0, "Cash office, invoicing and reconciliation."),
    ("Administration", 0, "Facility management."),
    ("ICT", 0, "Systems, devices and user support."),
]

OPD = "General Outpatient (OPD)"

USERS = [
    # username, first, last, role, department, is_staff, is_superuser, has_branch
    dict(username="owner", first="Group", last="Owner", role=Role.GROUP_ADMIN,
         dept="Administration", staff=True, superuser=True, branch=False),
    dict(username="superadmin", first="Super", last="Admin", role=Role.SUPER_ADMIN,
         dept="Administration", staff=True, superuser=False, branch=True),
    dict(username="cashier", first="Main", last="Cashier", role=Role.CASHIER,
         dept="Accounts & Billing", staff=False, superuser=False, branch=True),
    dict(username="doctor1", first="Doctor", last="One", role=Role.DOCTOR,
         dept=OPD, staff=False, superuser=False, branch=True),
    dict(username="doctor2", first="Doctor", last="Two", role=Role.DOCTOR,
         dept=OPD, staff=False, superuser=False, branch=True),
    dict(username="pharmacist", first="Main", last="Pharmacist", role=Role.PHARMACIST,
         dept="Pharmacy", staff=False, superuser=False, branch=True),
    dict(username="ictsupport", first="ICT", last="Support", role=Role.IT_SUPPORT_OFFICER,
         dept="ICT", staff=False, superuser=False, branch=True),
]


class Command(BaseCommand):
    help = "Initial setup data for Wellness Medical Center (Level 2): branch, departments, staff users, ICD-10."

    def add_arguments(self, parser):
        parser.add_argument("--password", help=f"Password for every seeded user (default: {DEFAULT_PASSWORD}).")
        parser.add_argument("--reset-passwords", action="store_true",
                            help="Also re-issue passwords for seeded users that already exist.")
        parser.add_argument("--skip-icd10", action="store_true", help="Do not run seed_icd10_codes.")

    # ------------------------------------------------------------------
    def handle(self, *args, **options):
        hospital_name = getattr(settings, "HOSPITAL_NAME", "Wellness Medical")

        with transaction.atomic():
            branch = self._get_or_create_branch(hospital_name)
            departments = self._seed_departments(branch)
            credentials = self._seed_users(branch, departments, options)

        if not options["skip_icd10"]:
            self._seed_icd10()

        self._print_credentials(credentials)

    # ------------------------------------------------------------------
    # Branch
    # ------------------------------------------------------------------
    def _get_or_create_branch(self, name):
        from branches.models import Branch

        manager = Branch._default_manager
        branch = manager.filter(name=name).first()
        if branch:
            self.stdout.write(f"Branch exists: {branch}")
            return branch

        kwargs = {}
        for field in Branch._meta.concrete_fields:
            if field.primary_key or field.auto_created:
                continue
            if getattr(field, "auto_now", False) or getattr(field, "auto_now_add", False):
                continue
            if field.name == "name":
                kwargs["name"] = name
                continue
            # leave optional fields and fields with defaults alone
            if field.has_default() or field.null or field.blank:
                continue
            if "code" in field.name:
                kwargs[field.name] = (slugify(name).replace("-", "").upper() or "MAIN")[: field.max_length or 10]
            elif "slug" in field.name:
                kwargs[field.name] = slugify(name)
            elif isinstance(field, (models.CharField, models.TextField)):
                kwargs[field.name] = ""
            elif isinstance(field, models.BooleanField):
                kwargs[field.name] = True
            elif isinstance(field, (models.IntegerField, models.DecimalField, models.FloatField)):
                kwargs[field.name] = 0
            elif isinstance(field, models.DateField):
                kwargs[field.name] = date.today()
            else:
                raise CommandError(
                    f"Branch has a required field '{field.name}' that this command can't fill automatically. "
                    "Add it to the branch creation in seed_data.py."
                )

        branch = manager.create(**kwargs)
        self.stdout.write(self.style.SUCCESS(f"Created branch: {branch}"))
        return branch

    # ------------------------------------------------------------------
    # Departments
    # ------------------------------------------------------------------
    def _seed_departments(self, branch):
        result = {}
        created_count = 0
        for name, fee, description in DEPARTMENTS:
            # all_objects so soft-deleted rows don't trip the (name, branch) unique constraint
            dept = Department.all_objects.filter(name=name, branch=branch).first()
            if dept is None:
                dept = Department.all_objects.create(
                    name=name, branch=branch, consultation_fee=fee, description=description, is_active=True
                )
                created_count += 1
            elif dept.is_deleted:
                dept.is_deleted = False
                dept.deleted_at = None
                dept.save(update_fields=["is_deleted", "deleted_at"])
            result[name] = dept
        self.stdout.write(self.style.SUCCESS(f"Departments: {created_count} created, {len(DEPARTMENTS) - created_count} already existed"))
        return result

    # ------------------------------------------------------------------
    # Users
    # ------------------------------------------------------------------
    def _seed_users(self, branch, departments, options):
        credentials = []
        first_doctor = None

        for spec in USERS:
            user = User.objects.filter(username=spec["username"]).first()
            created = user is None

            if not created and not options["reset_passwords"]:
                self.stdout.write(f"User exists, skipped: {spec['username']}")
                if spec["username"] == "doctor1":
                    first_doctor = user
                continue

            if created:
                user = User(username=spec["username"])
                user.first_name = spec["first"]
                user.last_name = spec["last"]
                user.email = f"{spec['username']}@{EMAIL_DOMAIN}"
                user.role = spec["role"]
                user.department = departments[spec["dept"]]
                user.branch = branch if spec["branch"] else None
                user.is_staff = spec["staff"]
                user.is_superuser = spec["superuser"]
                user.is_active = True
                user.is_active_staff = True

            password = options["password"] or DEFAULT_PASSWORD
            user.set_password(password)
            user.save()

            credentials.append((spec["role"].label, spec["username"], password, "created" if created else "password reset"))
            if spec["username"] == "doctor1":
                first_doctor = user

        # Make doctor1 head of OPD if nobody is set yet
        opd = departments[OPD]
        if first_doctor and opd.head_of_department_id is None:
            opd.head_of_department = first_doctor
            opd.save(update_fields=["head_of_department"])

        return credentials

    # ------------------------------------------------------------------
    # ICD-10
    # ------------------------------------------------------------------
    def _seed_icd10(self):
        self.stdout.write("Seeding ICD-10 codes...")
        try:
            call_command("seed_icd10_codes")
        except Exception as exc:  # keep the rest of the setup even if this fails
            self.stdout.write(self.style.WARNING(
                f"ICD-10 seeding failed ({exc}). Run `python manage.py seed_icd10_codes` separately."
            ))

    # ------------------------------------------------------------------
    def _print_credentials(self, credentials):
        if not credentials:
            self.stdout.write(self.style.SUCCESS("\nSetup complete. No new users were created."))
            return

        self.stdout.write(self.style.SUCCESS("\nSetup complete. Login credentials (shown once - save them now):\n"))
        self.stdout.write(f"{'ROLE':<26}{'USERNAME':<14}{'PASSWORD':<16}STATUS")
        self.stdout.write("-" * 70)
        for role, username, password, status in credentials:
            self.stdout.write(f"{role:<26}{username:<14}{password:<16}{status}")
        self.stdout.write(self.style.WARNING(
            "\nChange these passwords after the first login and replace the placeholder "
            f"@{EMAIL_DOMAIN} emails and staff names with real ones."
        ))