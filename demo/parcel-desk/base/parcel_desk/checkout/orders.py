"""Generate order totals for the customer checkout."""

from parcel_desk.shipping.rates import quote_shipping


def order_total(subtotal_cents: int, weight_grams: int, zone: str) -> int:
    """Add the current shipping quote to a validated merchandise subtotal."""
    if subtotal_cents < 0:
        raise ValueError("Subtotal cannot be negative")
    delivery_cents = quote_shipping(weight_grams, zone)
    return subtotal_cents + delivery_cents
