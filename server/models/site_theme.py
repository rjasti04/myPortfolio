import uuid

from sqlalchemy import CheckConstraint, Column, DateTime, ForeignKey, Integer, String, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import UUID

from server.db.database import Base

SITE_THEME_ID = 1
SITE_THEME_MODES = ("light", "dark")
# The admin's library of saved themes: a bounded list, and a name short
# enough to sit on one row of the library card.
PRESET_LIMIT = 24
PRESET_NAME_MAX = 40


class SiteTheme(Base):
    """The site's default theme (ADR-033): one row, set by the admin, read by
    every visitor through the anonymous `GET /theme`. No row means the
    built-in theme. A visitor's own saved theme, in their browser, wins."""

    __tablename__ = "site_theme"

    id = Column(Integer, primary_key=True, default=SITE_THEME_ID, autoincrement=False)
    # NULL is "follow the visitor's system preference".
    mode = Column(String(5), nullable=True)
    primary_hex = Column(String(7), nullable=False)
    secondary_hex = Column(String(7), nullable=False)
    accent_hex = Column(String(7), nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    # ON DELETE SET NULL: the theme outlives the account that saved it.
    updated_by = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True)

    __table_args__ = (
        CheckConstraint(f"id = {SITE_THEME_ID}", name="ck_site_theme_single_row"),
        CheckConstraint("mode IS NULL OR mode IN ('light', 'dark')", name="ck_site_theme_mode"),
    )


class SiteThemePreset(Base):
    """A saved theme in the admin's library. Saving one never publishes it:
    only `PUT /admin/theme` changes the `site_theme` row visitors read."""

    __tablename__ = "site_theme_preset"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    name = Column(String(PRESET_NAME_MAX), nullable=False)
    # `name.lower()`, set by the route: names are unique case-insensitively.
    name_key = Column(String(PRESET_NAME_MAX), nullable=False)
    # NULL is "follow the visitor's system preference", as on `site_theme`.
    mode = Column(String(5), nullable=True)
    primary_hex = Column(String(7), nullable=False)
    secondary_hex = Column(String(7), nullable=False)
    accent_hex = Column(String(7), nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    # ON DELETE SET NULL: a saved theme outlives the account that saved it.
    created_by = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True)

    __table_args__ = (
        UniqueConstraint("name_key", name="uq_site_theme_preset_name_key"),
        CheckConstraint("mode IS NULL OR mode IN ('light', 'dark')", name="ck_site_theme_preset_mode"),
    )
