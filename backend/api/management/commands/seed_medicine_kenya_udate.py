"""
Wipe all existing medicines and seed them from an Excel file, giving every
medicine one stock batch (random batch number + random expiry date).

Usage:
    python manage.py seed_medicine_kenya_udate

Branch handling (no flags needed):
  * no branch exists   -> a "Main Branch" is created and used
  * a branch exists    -> the first one is used
Optional overrides: --branch-id <PK> [<PK> ...], --all-branches, --file <path>,
--force-cascade, --no-input, --seed <int>.

Excel format (sheet "Inventory", else the first sheet; header row must contain):
    Name (or Medicine) | Quantity | Price (KES) (or Unit Price (KES))

Rules applied:
  * Blank quantity  -> 1
  * Blank price     -> 0 (reported at the end, fix in admin)
  * Each (medicine, branch) gets exactly one MedicineBatch, plus a STOCK_IN
    StockTransaction so the audit trail matches the stock on hand.
  * The file is read and validated BEFORE anything is deleted.
"""
import random
import re
import string
from datetime import timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path

from django.apps import apps
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.db.models import ProtectedError
from django.utils import timezone

from api.models import (
    Medicine,
    MedicineBatch,
    OTCSaleItem,
    Prescription,
    StockTransaction,
    StockTransactionType,
)

DEFAULT_FILE = Path(__file__).resolve().parents[2] / "data" / "medicines_kenya_update.xlsx"   # api/data/
REORDER_LEVEL = 5          # model default is 20, which would flag almost everything as low stock
EXPIRY_MIN_DAYS = 180      # earliest expiry  = today + ~6 months
EXPIRY_MAX_DAYS = 1095     # latest expiry    = today + ~36 months
DEFAULT_QTY = 1            # used when the quantity cell is blank


def guess_unit(name: str) -> str:
    n = name.lower()
    if "bandage" in n:
        return "roll"
    if "evohaler" in n:
        return "inhaler"
    if re.search(r"\d+\s*ml|syrup|suspension|expectorant|mixture|lotion|spirit|violet|"
                 r"solution|peroxide|benzoate|gripe|calpol|fricks|bonnisan|bonnilon", n):
        return "bottle"
    return "pack"


def to_int(value):
    try:
        return int(float(value)) if value not in (None, "") else None
    except (TypeError, ValueError):
        return None


def to_decimal(value):
    try:
        return Decimal(str(value).replace(",", "").strip()) if value not in (None, "") else None
    except (InvalidOperation, ValueError):
        return None


class Command(BaseCommand):
    help = "Delete existing medicines and seed them from the Excel file (each with a randomly generated batch)."

    def add_arguments(self, parser):
        parser.add_argument("--file", default=None,
                            help=f"Path to the Excel file. Default: {DEFAULT_FILE}")
        parser.add_argument("--sheet", default=None, help="Sheet name. Default: 'Inventory', else the first sheet.")
        parser.add_argument("--branch-id", nargs="*", default=[],
                            help="Branch primary key(s) to receive the stock batches.")
        parser.add_argument("--all-branches", action="store_true",
                            help="Create a batch for every medicine in EVERY branch.")
        parser.add_argument("--force-cascade", action="store_true",
                            help="Also delete Prescriptions (and their dispenses) and OTC sale items that "
                                 "reference medicines, otherwise the wipe is refused (PROTECT).")
        parser.add_argument("--no-input", action="store_true", help="Do not ask for confirmation.")
        parser.add_argument("--seed", type=int, default=None, help="Random seed for reproducible batch data.")

    # ------------------------------------------------------------------
    def handle(self, *args, **opts):
        if opts["seed"] is not None:
            random.seed(opts["seed"])

        rows = self._read_excel(opts["file"], opts["sheet"])      # validate first, delete later

        existing = Medicine.all_objects.count()
        if not opts["no_input"]:
            self.stdout.write(self.style.WARNING(
                f"This will PERMANENTLY delete {existing} existing medicine(s) with their batches and "
                f"stock transactions, then create {len(rows)} medicines from the Excel file."))
            if input("Type 'yes' to continue: ").strip().lower() != "yes":
                raise CommandError("Aborted.")

        with transaction.atomic():
            branches = self._resolve_branches(opts)
            self._wipe(opts["force_cascade"])
            zero_price = self._seed(rows, branches)

        self.stdout.write(self.style.SUCCESS(
            f"Seeded {len(rows)} medicines, {len(rows) * len(branches)} batch(es)."))
        if zero_price:
            self.stdout.write(self.style.WARNING(
                "Blank price in the file -> unit_price set to 0. Please set these prices:"))
            for name in zero_price:
                self.stdout.write(f"   - {name}")

    # ------------------------------------------------------------------
    def _read_excel(self, file_opt, sheet_opt):
        try:
            from openpyxl import load_workbook
        except ImportError:
            raise CommandError("openpyxl is required: pip install openpyxl")

        path = Path(file_opt) if file_opt else DEFAULT_FILE
        if not path.exists():
            raise CommandError(f"Excel file not found: {path}  (use --file to point to it)")

        wb = load_workbook(path, data_only=True)
        if sheet_opt:
            if sheet_opt not in wb.sheetnames:
                raise CommandError(f"Sheet '{sheet_opt}' not found. Available: {wb.sheetnames}")
            ws = wb[sheet_opt]
        else:
            ws = wb["Inventory"] if "Inventory" in wb.sheetnames else wb.worksheets[0]

        # locate the header row by column names (case-insensitive)
        header_row, cols = None, {}
        for r in range(1, min(ws.max_row, 30) + 1):
            labels = {str(c.value).strip().lower(): c.column for c in ws[r] if c.value is not None}
            name_col = next((labels[k] for k in ("medicine", "name", "medicine name") if k in labels), None)
            if name_col:
                header_row = r
                cols["name"] = name_col
                cols["qty"] = labels.get("quantity") or labels.get("qty")
                cols["price"] = next((col for lbl, col in labels.items() if lbl.startswith(("unit price", "price"))
                                      or lbl == "amount"), None)
                break
        if header_row is None or cols["qty"] is None or cols["price"] is None:
            raise CommandError("Could not find the header columns 'Name' (or 'Medicine'), 'Quantity' and "
                               "'Price (KES)' (or 'Unit Price (KES)').")

        rows = []
        for r in range(header_row + 1, ws.max_row + 1):
            name = ws.cell(r, cols["name"]).value
            if not name or not str(name).strip():
                continue
            name = str(name).strip()
            if name.upper() == "TOTAL":
                break
            qty = to_int(ws.cell(r, cols["qty"]).value)
            price = to_decimal(ws.cell(r, cols["price"]).value)
            rows.append({"name": name[:150], "qty": qty if qty and qty > 0 else DEFAULT_QTY, "price": price})

        if not rows:
            raise CommandError("No medicine rows found in the Excel file.")
        self.stdout.write(f"Read {len(rows)} medicines from {path}")
        return rows

    def _resolve_branches(self, opts):
        Branch = apps.get_model("branches", "Branch")

        if opts["all_branches"]:
            branches = list(Branch.objects.all())
            if not branches:
                raise CommandError("No branches exist.")
            return branches

        if opts["branch_id"]:
            branches = list(Branch.objects.filter(pk__in=opts["branch_id"]))
            if len(branches) != len(set(opts["branch_id"])):
                raise CommandError("One or more --branch-id values were not found.")
            return branches

        # Default: use the existing branch, or create one if there is none.
        branch = Branch.objects.order_by("pk").first()
        if branch is not None:
            self.stdout.write(f"Using existing branch: {branch}")
            return [branch]

        branch = self._create_default_branch(Branch)
        self.stdout.write(self.style.WARNING(
            f"No branch existed - created '{branch}'. Review its details (address, phone, ...) in the admin."))
        return [branch]

    def _create_default_branch(self, Branch):
        """Create a branch, filling any required field we know nothing about with a safe placeholder."""
        from django.db import models as m

        values = {}
        for f in Branch._meta.concrete_fields:
            if f.primary_key or f.auto_created or f.has_default() or f.null or f.blank:
                continue
            if isinstance(f, m.ForeignKey):
                raise CommandError(
                    f"Branch requires a '{f.name}' relation, so one can't be created automatically. "
                    "Create a branch manually (admin/shell) and re-run.")
            if isinstance(f, m.EmailField):
                values[f.name] = "main@example.com"
            elif isinstance(f, (m.CharField, m.TextField)):
                values[f.name] = "MAIN" if f.unique or "code" in f.name else "Main Branch" if f.name == "name" else "N/A"
            elif isinstance(f, m.BooleanField):
                values[f.name] = True
            elif isinstance(f, (m.IntegerField, m.DecimalField, m.FloatField)):
                values[f.name] = 0
            elif isinstance(f, m.DateTimeField):
                values[f.name] = timezone.now()
            elif isinstance(f, m.DateField):
                values[f.name] = timezone.localdate()

        # make sure the common fields are set sensibly if they exist
        names = {f.name for f in Branch._meta.concrete_fields}
        if "name" in names:
            values["name"] = "Main Branch"
        if "code" in names and "code" not in values:
            values["code"] = "MAIN"
        return Branch.objects.create(**values)

    def _wipe(self, force_cascade):
        try:
            if force_cascade:
                # Prescription.medicine and OTCSaleItem.medicine are PROTECT.
                Prescription.all_objects.all().delete()   # cascades to PharmacyDispense
                OTCSaleItem.all_objects.all().delete()
            Medicine.all_objects.all().delete()           # hard delete; cascades batches + stock transactions
        except ProtectedError:
            raise CommandError(
                "Medicines are still referenced by prescriptions or OTC sales. Re-run with --force-cascade "
                "to delete those records too (clinical/sales history will be lost).")

    # ------------------------------------------------------------------
    def _seed(self, rows, branches):
        today = timezone.localdate()
        used_batch_numbers = set()
        medicines, batches, txns, zero_price = [], [], [], []

        for row in rows:
            if row["price"] is None:
                zero_price.append(row["name"])
            med = Medicine(
                name=row["name"],
                unit=guess_unit(row["name"]),
                unit_price=row["price"] if row["price"] is not None else Decimal("0"),
                reorder_level=REORDER_LEVEL,
            )
            medicines.append(med)

            for branch in branches:
                batch = MedicineBatch(
                    medicine=med,
                    supplier=None,
                    branch=branch,
                    batch_number=self._batch_number(today, used_batch_numbers),
                    quantity_received=row["qty"],
                    quantity_remaining=row["qty"],
                    expiry_date=today + timedelta(days=random.randint(EXPIRY_MIN_DAYS, EXPIRY_MAX_DAYS)),
                )
                batches.append(batch)
                txns.append(StockTransaction(
                    medicine=med,
                    batch=batch,
                    transaction_type=StockTransactionType.STOCK_IN,
                    quantity=row["qty"],
                    reason="Initial stock - Kenya medicine seed (Excel)",
                ))

        Medicine.objects.bulk_create(medicines)
        MedicineBatch.objects.bulk_create(batches)
        StockTransaction.objects.bulk_create(txns)
        return zero_price

    @staticmethod
    def _batch_number(today, used):
        while True:
            suffix = "".join(random.choices(string.ascii_uppercase + string.digits, k=5))
            number = f"BN{today:%y%m}-{suffix}"
            if number not in used and not MedicineBatch.all_objects.filter(batch_number=number).exists():
                used.add(number)
                return number