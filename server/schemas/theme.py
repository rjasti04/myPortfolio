"""Bodies for the site default theme (ADR-033): `GET /theme` and
`PUT /admin/theme`, plus the admin's saved-theme library under
`/admin/theme/presets`. The colours are the theme customiser's three raw
inputs; each client derives its light and dark palettes from them."""

import unicodedata
from datetime import datetime
from typing import Annotated, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, StringConstraints, field_validator

from server.models.site_theme import PRESET_NAME_MAX

ThemeMode = Literal["light", "dark"]
# Exactly `#rrggbb`: nothing else may reach a CSS custom property.
Hex = Annotated[str, StringConstraints(pattern=r"^#[0-9a-fA-F]{6}$")]


class SiteThemeIn(BaseModel):
    # None: follow each visitor's system preference.
    mode: Optional[ThemeMode] = None
    primary: Hex
    secondary: Hex
    accent: Hex

    @field_validator("primary", "secondary", "accent")
    @classmethod
    def _lower(cls, value: str) -> str:
        return value.lower()


class SiteThemeOut(BaseModel):
    mode: Optional[ThemeMode]
    primary: str
    secondary: str
    accent: str
    updated_at: datetime


class NoSiteTheme(BaseModel):
    """No default saved: every visitor gets the built-in theme."""

    theme: None = None


# Stripped first, so a whitespace-only name is empty and refused.
PresetName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=PRESET_NAME_MAX)]


class PresetIn(BaseModel):
    name: PresetName
    mode: Optional[ThemeMode] = None
    primary: Hex
    secondary: Hex
    accent: Hex

    @field_validator("name")
    @classmethod
    def _printable(cls, value: str) -> str:
        # Category C is control, format, surrogate, private-use and unassigned:
        # nothing an admin means to type into a name, and some of it (bidi
        # overrides, zero-width joiners) can make two names look alike.
        if any(unicodedata.category(char).startswith("C") for char in value):
            raise ValueError("The name may not contain control or format characters.")
        # The route stores `name.lower()` in a VARCHAR(40), and lower-casing can
        # lengthen a string ("İ" becomes two code points). Postgres would refuse
        # the overlong key with a DataError, a 500; refuse it here as a 422.
        if len(value.lower()) > PRESET_NAME_MAX:
            raise ValueError(f"The name must be at most {PRESET_NAME_MAX} characters.")
        return value

    @field_validator("primary", "secondary", "accent")
    @classmethod
    def _lower(cls, value: str) -> str:
        return value.lower()


class PresetOut(BaseModel):
    id: UUID
    name: str
    mode: Optional[ThemeMode]
    primary: str
    secondary: str
    accent: str
    created_at: datetime
    updated_at: datetime


class PresetList(BaseModel):
    items: list[PresetOut]
    limit: int
