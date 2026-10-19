from django.db import transaction

from api.models import (
    InvoiceStatus, InvoiceSourceType, Payment, PaymentMethod,
    VisitStatus, QueueEntry, QueueType, QueueStatus,
)
from api.utils import generate_qr_code


def settle_zero_invoice(invoice, cashier=None):
    """
    Auto-pay an invoice whose amount is 0: creates a KES 0 Payment (with
    receipt number + QR code) so it appears in Payments, marks the invoice
    PAID, and for consultation invoices moves the visit into the nurse
    (triage) queue. Idempotent — safe to call more than once.
    """
    if invoice.amount != 0 or invoice.status == InvoiceStatus.CANCELLED:
        return None

    with transaction.atomic():
        payment = invoice.payments.first()
        if payment is None:
            payment = Payment.objects.create(
                invoice=invoice,
                amount=0,
                method=PaymentMethod.CASH,
                reference_number="AUTO-ZERO-VALUE",
                cashier=cashier,
            )
            qr_payload = (
                f"RECEIPT:{payment.receipt_number}|AMOUNT:{payment.amount}"
                f"|INVOICE:{invoice.invoice_number}"
            )
            payment.qr_code = generate_qr_code(qr_payload, f"receipt_{payment.receipt_number}")
            payment.save(update_fields=["qr_code"])

        # Make sure the invoice ends up PAID even if no signal handled it.
        invoice.refresh_from_db()
        if invoice.status != InvoiceStatus.PAID:
            invoice.amount_paid = 0
            invoice.status = InvoiceStatus.PAID
            invoice.save(update_fields=["status", "amount_paid"])

        # Consultation invoice -> patient goes to triage.
        visit = invoice.visit
        if visit and invoice.source_type == InvoiceSourceType.CONSULTATION:
            visit.refresh_from_db()
            if visit.status in (VisitStatus.REGISTERED, VisitStatus.AWAITING_PAYMENT):
                visit.status = VisitStatus.IN_QUEUE
                visit.save(update_fields=["status"])
            QueueEntry.objects.get_or_create(
                visit=visit,
                queue_type=QueueType.NURSE,
                defaults={"patient": visit.patient, "status": QueueStatus.WAITING},
            )

    return payment