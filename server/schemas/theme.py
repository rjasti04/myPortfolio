"""Bodies for the site default theme (ADR-033): `GET /theme` and
`PUT /admin/theme`. The colours are the theme customiser's three raw inputs;
each client derives its light and dark palettes from them."""

from datetime import datetime
from typing import Annotated, Literal, Optional

from pydantic import BaseModel, StringConstraints, field_validator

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
