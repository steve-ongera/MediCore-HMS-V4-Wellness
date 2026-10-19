"""
Seed the Medicine table from an Excel file.

Usage:
    python manage.py seed_medicine
    python manage.py seed_medicine --file /path/to/medicines_kenya.xlsx
    python manage.py seed_medicine --skip-existing
    python manage.py seed_medicine --dry-run

Default file location: <BASE_DIR>/api/data/medicines_kenya.xlsx
Expected columns (header row):
    name, generic_name, category, unit, unit_price, reorder_level, insurance_price
"""
from decimal import Decimal, InvalidOperation
from pathlib import Path

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from openpyxl import load_workbook

from api.models import Medicine

REQUIRED = ["name", "unit_price"]


def to_decimal(value):
    if value in (None, ""):
        return None
    try:
        return Decimal(str(value)).quantize(Decimal("0.01"))
    except (InvalidOperation, ValueError):
        return None


def to_int(value, default):
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def clean(value):
    return str(value).strip() if value is not None else ""


class Command(BaseCommand):
    help = "Seed medicines from an Excel (.xlsx) file."

    def add_arguments(self, parser):
        default = Path(settings.BASE_DIR) / "api" / "data" / "medicines_kenya.xlsx"
        parser.add_argument("--file", type=str, default=str(default),
                            help=f"Path to the .xlsx file (default: {default})")
        parser.add_argument("--sheet", type=str, default="Medicines",
                            help="Worksheet name (default: Medicines)")
        parser.add_argument("--skip-existing", action="store_true",
                            help="Do not update medicines that already exist (matched by name).")
        parser.add_argument("--dry-run", action="store_true",
                            help="Parse and validate the file without writing to the database.")

    def handle(self, *args, **opts):
        path = Path(opts["file"])
        if not path.exists():
            raise CommandError(f"File not found: {path}")

        wb = load_workbook(path, read_only=True, data_only=True)
        sheet = opts["sheet"]
        ws = wb[sheet] if sheet in wb.sheetnames else wb.worksheets[0]

        rows = ws.iter_rows(values_only=True)
        header = [clean(h).lower() for h in next(rows)]
        missing = [c for c in REQUIRED if c not in header]
        if missing:
            raise CommandError(f"Missing required column(s): {', '.join(missing)}")
        idx = {name: header.index(name) for name in header if name}

        def get(row, col):
            i = idx.get(col)
            return row[i] if i is not None and i < len(row) else None

        created = updated = skipped = invalid = 0

        with transaction.atomic():
            for line_no, row in enumerate(rows, start=2):
                name = clean(get(row, "name"))
                unit_price = to_decimal(get(row, "unit_price"))
                if not name or unit_price is None:
                    invalid += 1
                    self.stderr.write(self.style.WARNING(f"Row {line_no}: skipped (missing name/unit_price)"))
                    continue

                defaults = {
                    "generic_name": clean(get(row, "generic_name"))[:150],
                    "category": clean(get(row, "category"))[:100],
                    "unit": (clean(get(row, "unit")) or "tablet")[:30],
                    "unit_price": unit_price,
                    "reorder_level": to_int(get(row, "reorder_level"), 20),
                    "insurance_price": to_decimal(get(row, "insurance_price")),
                }
                name = name[:150]

                if opts["dry_run"]:
                    exists = Medicine.objects.filter(name=name).exists()
                    created += 0 if exists else 1
                    updated += 1 if exists else 0
                    continue

                if opts["skip_existing"]:
                    _, was_created = Medicine.objects.get_or_create(name=name, defaults=defaults)
                    if was_created:
                        created += 1
                    else:
                        skipped += 1
                else:
                    _, was_created = Medicine.objects.update_or_create(name=name, defaults=defaults)
                    if was_created:
                        created += 1
                    else:
                        updated += 1

            if opts["dry_run"]:
                transaction.set_rollback(True)

        label = "DRY RUN - " if opts["dry_run"] else ""
        self.stdout.write(self.style.SUCCESS(
            f"{label}Medicines: {created} created, {updated} updated, {skipped} skipped, {invalid} invalid."
        ))