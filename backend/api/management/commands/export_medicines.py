"""
Export every Medicine row (including soft-deleted ones) into ONE JSON file.

Place at: api/management/commands/export_medicines.py
(make sure api/management/__init__.py and api/management/commands/__init__.py exist)

Usage:
    python manage.py export_medicines
    python manage.py export_medicines --output /path/to/medicines.json
    python manage.py export_medicines --exclude-deleted
"""
import json
from datetime import datetime, timezone as dt_timezone

from django.core.management.base import BaseCommand

from api.models import Medicine


def iso(value):
    return value.isoformat() if value else None


def dec(value):
    # Decimals are stored as strings so no precision is lost.
    return None if value is None else str(value)


class Command(BaseCommand):
    help = "Export all Medicine records to a single JSON file."

    def add_arguments(self, parser):
        parser.add_argument("--output", default="medicines_export.json")
        parser.add_argument(
            "--exclude-deleted", action="store_true",
            help="Skip soft-deleted medicines (default: include them).",
        )

    def handle(self, *args, **opts):
        qs = Medicine.all_objects.all().order_by("name")
        if opts["exclude_deleted"]:
            qs = qs.filter(is_deleted=False)

        rows = []
        for m in qs:
            rows.append({
                "id": str(m.id),
                "name": m.name,
                "generic_name": m.generic_name,
                "category": m.category,
                "unit": m.unit,
                "unit_price": dec(m.unit_price),
                "insurance_price": dec(m.insurance_price),
                "reorder_level": m.reorder_level,
                "is_visible": m.is_visible,
                "is_deleted": m.is_deleted,
                "deleted_at": iso(m.deleted_at),
                "created_at": iso(m.created_at),
                "updated_at": iso(m.updated_at),
            })

        payload = {
            "model": "api.Medicine",
            "exported_at": datetime.now(dt_timezone.utc).isoformat(),
            "count": len(rows),
            "medicines": rows,
        }

        with open(opts["output"], "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=2, ensure_ascii=False)

        self.stdout.write(self.style.SUCCESS(
            f"Exported {len(rows)} medicines to {opts['output']}"
        ))