"""Domestic parcel rates expressed in cents."""

ZONE_FEES = {"local": 350, "regional": 550, "national": 850}


def quote_shipping(weight_grams: int, zone: str) -> int:
    """Return the base zone fee and surcharge for parcels over one kilogram."""
    if weight_grams <= 0:
        raise ValueError("Parcel weight must be positive")
    if zone not in ZONE_FEES:
        raise ValueError(f"Unknown shipping zone: {zone}")
    return ZONE_FEES[zone] + (200 if weight_grams > 1000 else 0)
