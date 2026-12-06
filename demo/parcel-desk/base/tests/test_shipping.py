import unittest

from parcel_desk.checkout.orders import order_total
from parcel_desk.reporting import shipment_total
from parcel_desk.shipping.carriers import DomesticCarrier, TrackedCarrier


class ShippingTests(unittest.TestCase):
    def test_checkout_uses_regional_base_rate(self):
        self.assertEqual(order_total(2500, 750, "regional"), 3050)

    def test_heavy_parcel_report_includes_surcharge(self):
        self.assertEqual(shipment_total(1000, 1200, "local"), 1550)

    def test_tracking_adds_service_fee(self):
        self.assertEqual(TrackedCarrier().label_price(200, "national"), 975)

    def test_invalid_weight_is_rejected(self):
        with self.assertRaises(ValueError):
            DomesticCarrier().label_price(0, "local")

    def test_unsupported_zone_is_rejected(self):
        with self.assertRaises(ValueError):
            order_total(1000, 250, "international")
