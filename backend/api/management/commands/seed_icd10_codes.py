"""
Seeds the icd10_codes table from the bundled XLSX data file.

Default mode: existing codes are left untouched — only codes not already in
the database are inserted. Safe to re-run at any time.

--flush mode: replaces the ICD-10 table with the contents of the XLSX file,
WITHOUT breaking records that already use a code:
  * codes that nothing references are deleted;
  * codes referenced by other records (e.g. ConsultationDiagnosis, which is
    PROTECTed) are kept so those records stay valid; if the same code exists
    in the new file, its description/category are updated from the file;
  * every code in the file that is not in the database is inserted.
Everything runs in one transaction, so a failure leaves the old data intact.

Requires openpyxl (pip install openpyxl) to read the .xlsx file.

Usage:
    python manage.py seed_icd10_codes
    python manage.py seed_icd10_codes --dry-run
    python manage.py seed_icd10_codes --flush --dry-run
    python manage.py seed_icd10_codes --flush
    python manage.py seed_icd10_codes --file /path/to/other_codes.xlsx
"""
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from api.models import ICD10Code

try:
    from openpyxl import load_workbook
except ImportError:  # pragma: no cover
    load_workbook = None

DEFAULT_XLSX_PATH = Path(__file__).resolve().parent / "data" / "new_icd10_codes.xlsx"

REQUIRED_COLUMNS = {"code", "description", "category"}


class Command(BaseCommand):
    help = (
        "Seed ICD-10 codes from XLSX. Skips codes that already exist, or "
        "replaces the table (keeping codes still in use) when --flush is given."
    )

    def add_arguments(self, parser):
        parser.add_argument("--file", type=str, default=None,
                            help=f"Path to the XLSX file to load (default: {DEFAULT_XLSX_PATH}).")
        parser.add_argument("--flush", action="store_true",
                            help="Replace existing codes with the file contents, keeping codes "
                                 "that other records still reference.")
        parser.add_argument("--dry-run", action="store_true",
                            help="Show what would happen without writing to the database.")
        parser.add_argument("--batch-size", type=int, default=500,
                            help="Number of rows per bulk_create batch (default: 500).")

    def handle(self, *args, **options):
        if load_workbook is None:
            raise CommandError("openpyxl is required to read .xlsx files. "
                               "Install it with: pip install openpyxl")

        xlsx_path = Path(options["file"]) if options["file"] else DEFAULT_XLSX_PATH
        dry_run = options["dry_run"]
        flush = options["flush"]
        batch_size = options["batch_size"]

        if not xlsx_path.exists():
            raise CommandError(f"XLSX file not found: {xlsx_path}")

        rows = self._read_xlsx(xlsx_path)
        self.stdout.write(f"Read {len(rows)} rows from {xlsx_path}")
        self.stdout.write(f"{ICD10Code.objects.count()} ICD-10 codes currently in the database")

        # --- parse and validate the file ---
        file_rows = {}  # code -> (description, category), first occurrence wins
        skipped_duplicate_in_file = 0
        skipped_invalid = 0
        for row in rows:
            code = str(row.get("code") or "").strip()
            description = str(row.get("description") or "").strip()
            category = str(row.get("category") or "").strip()

            if not code or not description:
                skipped_invalid += 1
                continue
            if len(code) > 10:
                self.stdout.write(self.style.WARNING(f"Skipping {code!r}: exceeds 10-char code limit"))
                skipped_invalid += 1
                continue
            if code in file_rows:
                skipped_duplicate_in_file += 1
                continue
            file_rows[code] = (description, category)

        if flush and not file_rows:
            raise CommandError("Refusing to flush: the file produced no valid rows.")

        # --- work out what to delete / keep / update / insert ---
        protected_pks = self._referenced_pks() if flush else set()
        to_delete_qs = ICD10Code.objects.none()
        kept = []

        if flush:
            to_delete_qs = ICD10Code.objects.exclude(pk__in=protected_pks)
            kept = list(ICD10Code.objects.filter(pk__in=protected_pks))
            existing_codes = {obj.code for obj in kept}
        else:
            existing_codes = set(ICD10Code.objects.values_list("code", flat=True))

        new_objects = [
            ICD10Code(code=code, description=desc, category=cat)
            for code, (desc, cat) in file_rows.items()
            if code not in existing_codes
        ]
        skipped_existing = len(file_rows) - len(new_objects)

        kept_to_update = []
        kept_not_in_file = []
        for obj in kept:
            if obj.code in file_rows:
                desc, cat = file_rows[obj.code]
                if obj.description != desc or obj.category != cat:
                    obj.description, obj.category = desc, cat
                    kept_to_update.append(obj)
            else:
                kept_not_in_file.append(obj.code)

        # --- report ---
        if flush:
            self.stdout.write(f"Codes to delete (not referenced anywhere): {to_delete_qs.count()}")
            self.stdout.write(f"Codes kept because records use them: {len(kept)}")
            self.stdout.write(f"  of which updated from the new file: {len(kept_to_update)}")
            if kept_not_in_file:
                self.stdout.write(self.style.WARNING(
                    "  in use but NOT in the new file (kept as-is): " + ", ".join(sorted(kept_not_in_file))))
        self.stdout.write(f"New codes to insert: {len(new_objects)}")
        if not flush:
            self.stdout.write(f"Skipped (already in DB): {skipped_existing}")
        if skipped_duplicate_in_file:
            self.stdout.write(f"Skipped (duplicate within file): {skipped_duplicate_in_file}")
        if skipped_invalid:
            self.stdout.write(f"Skipped (invalid row): {skipped_invalid}")

        if dry_run:
            self.stdout.write(self.style.WARNING("Dry run — no changes written."))
            return

        if not flush and not new_objects:
            self.stdout.write(self.style.SUCCESS("Nothing to insert. Database is up to date."))
            return

        with transaction.atomic():
            if flush:
                deleted_total, _ = to_delete_qs.delete()
                self.stdout.write(self.style.WARNING(f"Deleted {deleted_total} unreferenced rows."))
                if kept_to_update:
                    ICD10Code.objects.bulk_update(kept_to_update, ["description", "category"],
                                                  batch_size=batch_size)
            ICD10Code.objects.bulk_create(new_objects, batch_size=batch_size, ignore_conflicts=True)

        self.stdout.write(self.style.SUCCESS(
            f"Done. ICD-10 codes in database: {ICD10Code.objects.count()}."))

    def _referenced_pks(self) -> set:
        """Primary keys of ICD10Code rows referenced by any foreign key elsewhere."""
        pks = set()
        for rel in ICD10Code._meta.related_objects:
            if not rel.one_to_many:  # skip M2M / one-to-one reverse; through models appear as FKs
                continue
            qs = rel.related_model._default_manager.filter(
                **{f"{rel.field.name}__isnull": False}
            ).values_list(rel.field.name, flat=True)
            pks.update(qs)
        return pks

    def _read_xlsx(self, path: Path) -> list[dict]:
        wb = load_workbook(filename=str(path), read_only=True, data_only=True)
        ws = wb.active
        rows_iter = ws.iter_rows(values_only=True)
        try:
            header_row = next(rows_iter)
        except StopIteration:
            raise CommandError(f"XLSX file is empty: {path}")

        headers = [str(h).strip().lower() if h is not None else "" for h in header_row]
        if not REQUIRED_COLUMNS.issubset(set(headers)):
            raise CommandError(f"XLSX must have columns {REQUIRED_COLUMNS}, found {headers}")

        col_index = {h: i for i, h in enumerate(headers)}
        rows = []
        for values in rows_iter:
            if values is None or all(v is None for v in values):
                continue
            rows.append({
                "code": values[col_index["code"]],
                "description": values[col_index["description"]],
                "category": values[col_index["category"]],
            })
        wb.close()
        return rows