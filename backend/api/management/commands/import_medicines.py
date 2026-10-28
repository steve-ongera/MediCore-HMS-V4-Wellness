"""
Import medicines from the JSON file produced by export_medicines.

Place at: api/management/commands/import_medicines.py

Usage:
    python manage.py import_medicines medicines_export.json --dry-run
    python manage.py import_medicines medicines_export.json
    python manage.py import_medicines medicines_export.json --match name

--match id    (default) keeps the same UUIDs; updates a row if that id exists.
--match name  matches existing rows by name (case-insensitive) instead, so you
              don't get duplicates if the target DB already has the same
              medicines under different UUIDs. Existing rows keep their UUID.
"""
import json
from decimal import Decimal

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils.dateparse import parse_datetime

from api.models import Medicine


def to_dec(v):
    return None if v in (None, "") else Decimal(v)


class Command(BaseCommand):
    help = "Import Medicine records from a JSON export."

    def add_arguments(self, parser):
        parser.add_argument("file")
        parser.add_argument("--match", choices=["id", "name"], default="id")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        try:
            with open(opts["file"], encoding="utf-8") as f:
                data = json.load(f)
        except (OSError, json.JSONDecodeError) as e:
            raise CommandError(f"Cannot read file: {e}")

        rows = data.get("medicines", [])
        created = updated = 0

        with transaction.atomic():
            for r in rows:
                fields = {
                    "name": r["name"],
                    "generic_name": r.get("generic_name", ""),
                    "category": r.get("category", ""),
                    "unit": r.get("unit", "tablet"),
                    "unit_price": to_dec(r["unit_price"]),
                    "insurance_price": to_dec(r.get("insurance_price")),
                    "reorder_level": r.get("reorder_level", 20),
                    "is_visible": r.get("is_visible", True),
                    "is_deleted": r.get("is_deleted", False),
                    "deleted_at": parse_datetime(r["deleted_at"]) if r.get("deleted_at") else None,
                }

                # all_objects so soft-deleted rows are found too
                if opts["match"] == "id":
                    obj = Medicine.all_objects.filter(pk=r["id"]).first()
                else:
                    obj = Medicine.all_objects.filter(name__iexact=r["name"]).first()

                if obj:
                    for k, v in fields.items():
                        setattr(obj, k, v)
                    obj.save()
                    updated += 1
                else:
                    obj = Medicine(id=r["id"], **fields)
                    obj.save()
                    created += 1

                # Preserve original timestamps (auto_now fields overwrite them on save)
                stamps = {}
                if r.get("created_at"):
                    stamps["created_at"] = parse_datetime(r["created_at"])
                if r.get("updated_at"):
                    stamps["updated_at"] = parse_datetime(r["updated_at"])
                if stamps:
                    Medicine.all_objects.filter(pk=obj.pk).update(**stamps)

            if opts["dry_run"]:
                transaction.set_rollback(True)
                self.stdout.write(self.style.WARNING("DRY RUN - nothing saved."))

        self.stdout.write(self.style.SUCCESS(
            f"{len(rows)} read | {created} created | {updated} updated"
        ))