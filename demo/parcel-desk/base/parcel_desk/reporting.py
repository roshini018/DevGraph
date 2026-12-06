"""Build totals for the operations desk's daily quote report."""

from parcel_desk.checkout.orders import order_total


def shipment_total(subtotal_cents: int, weight_grams: int, zone: str) -> int:
    """Calculate the same total shown at checkout."""
    return order_total(subtotal_cents, weight_grams, zone)
