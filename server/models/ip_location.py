from sqlalchemy import Column, DateTime, String, func

from server.db.database import Base


class IpLocation(Base):
    """An address's approximate location, looked up once from GeoJS the first
    time the address appears on the admin Visitors tab (geoip_service). A row
    with every field null is an answer too ("no location"), so the address is
    never asked about again. No refresh, no expiry, never joined to an account."""

    __tablename__ = "ip_locations"

    ip_address = Column(String(64), primary_key=True)
    city = Column(String(128), nullable=True)
    region = Column(String(128), nullable=True)
    country = Column(String(128), nullable=True)
    country_code = Column(String(2), nullable=True)
    looked_up_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
