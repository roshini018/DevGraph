"""Shipping services used by the operations desk."""

from parcel_desk.shipping.rates import quote_shipping


class DomesticCarrier:
    def label_price(self, weight_grams: int, zone: str) -> int:
        """Price a shipping label using the domestic rate table."""
        return quote_shipping(weight_grams, zone)


class TrackedCarrier(DomesticCarrier):
    def label_price(self, weight_grams: int, zone: str) -> int:
        """Add a fixed tracking fee to the domestic label."""
        return super().label_price(weight_grams, zone) + 125
