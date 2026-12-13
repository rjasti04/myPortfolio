from pydantic import AfterValidator, BaseModel, EmailStr, Field, ConfigDict, field_validator, model_validator
from typing import Annotated, Any, Optional
import datetime
import re
from uuid import UUID

from server.services import recovery_codes

RESERVED_USERNAMES = frozenset({
    "admin", "root", "support", "rjasti", "api", "system",
    "help", "moderator", "staff", "superuser",
})
USERNAME_REGEX = re.compile(r"^[a-z0-9][a-z0-9._-]{2,29}$")


def validate_username(value: str) -> str:
    if not isinstance(value, str):
        raise ValueError("Username must be a string")
    cleaned = value.strip().lower()
    if len(cleaned) < 3 or len(cleaned) > 30:
        raise ValueError("Username must be between 3 and 30 characters")
    if not USERNAME_REGEX.match(cleaned):
        raise ValueError(
            "Username must start with a letter or digit and contain only "
            "lowercase letters, digits, underscores, dots, or hyphens"
        )
    if cleaned in RESERVED_USERNAMES:
        raise ValueError("This username is reserved")
    return cleaned


class UserCreate(BaseModel):
    email: EmailStr
    password: str = Field(..., min_length=8, description="Password must be at least 8 characters long")
    username: Optional[str] = Field(None, min_length=3, max_length=30)

    @field_validator("username")
    @classmethod
    def check_username(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        return validate_username(v)


class UserLogin(BaseModel):
    identifier: Optional[str] = Field(None, min_length=1, max_length=255)
    email: Optional[EmailStr] = None
    password: str

    @model_validator(mode="before")
    @classmethod
    def resolve_identifier(cls, data: Any) -> Any:
        if isinstance(data, dict):
            ident = data.get("identifier") or data.get("email")
            if not ident or not str(ident).strip():
                raise ValueError("Email or username is required")
            data["identifier"] = str(ident).strip()
            if not data.get("email") and "@" in data["identifier"]:
                data["email"] = data["identifier"]
        return data


class UsernameChangeRequest(BaseModel):
    username: str = Field(..., min_length=3, max_length=30)

    @field_validator("username")
    @classmethod
    def check_username(cls, v: str) -> str:
        return validate_username(v)


class UsernameAvailabilityResponse(BaseModel):
    available: bool
    reason: Optional[str] = None

class Token(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"

class RefreshTokenRequest(BaseModel):
    refresh_token: str

class LogoutRequest(BaseModel):
    # Optional so a client still running the pre-body auth.js, which sends only
    # its bearer header, keeps working through a deploy.
    refresh_token: Optional[str] = None

class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str = Field(..., min_length=8, description="Password must be at least 8 characters long")

class ForgotPasswordRequest(BaseModel):
    email: EmailStr

class ResetPasswordRequest(BaseModel):
    token: str
    new_password: str = Field(..., min_length=8, description="Password must be at least 8 characters long")

class DeleteAccountRequest(BaseModel):
    current_password: str
    confirmation_phrase: str

class Setup2FAResponse(BaseModel):
    secret: str
    qr_code: str

class Enable2FARequest(BaseModel):
    # Re-authentication, not decoration. Without it an access token was on its
    # own enough to bind an authenticator to an account that had no second
    # factor - which locks the real owner out rather than merely reading their
    # data. `change-password` and `delete-account` already re-auth; this is the
    # third credential change and it belongs on the same footing.
    current_password: str
    code: str = Field(..., min_length=6, max_length=6, pattern=r"^\d{6}$")

TOTP_CODE_REGEX = re.compile(r"^\d{6}$")


def is_totp_code(code: str) -> bool:
    return bool(TOTP_CODE_REGEX.fullmatch(code))


def _totp_or_recovery_code(value: str) -> str:
    """A six-digit TOTP, or a raw recovery code that normalises to a valid one.

    The two never overlap: six digits are always a TOTP, and a recovery code
    is ten characters once normalised. Anything else is a 422 before it reaches
    the lockout tally.
    """
    if is_totp_code(value) or recovery_codes.normalise(value) is not None:
        return value
    raise ValueError("Enter a 6-digit code or a recovery code")


# Sign-in and disable take either factor. Enable, regenerate and Hunter's
# step-up take a TOTP only: a recovery code exists to get back into an
# account, not to re-authenticate a sensitive action.
TotpOrRecoveryCode = Annotated[
    str,
    Field(..., max_length=recovery_codes.MAX_RAW_LENGTH),
    AfterValidator(_totp_or_recovery_code),
]


class Disable2FARequest(BaseModel):
    current_password: str
    code: TotpOrRecoveryCode

class Verify2FARequest(BaseModel):
    pre_auth_token: str = Field(..., max_length=2048)
    code: TotpOrRecoveryCode

class RecoveryCodesRequest(BaseModel):
    current_password: str
    code: str = Field(..., min_length=6, max_length=6, pattern=r"^\d{6}$")

class RecoveryCodesResponse(BaseModel):
    recovery_codes: list[str]

class Enable2FAResponse(BaseModel):
    message: str
    recovery_codes: list[str]

class MagicLinkRequest(BaseModel):
    email: EmailStr

class MagicLinkVerifyRequest(BaseModel):
    token: str

class VerifyEmailRequest(BaseModel):
    token: str

class ResendVerificationRequest(BaseModel):
    email: EmailStr

class UserSessionResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    session_id: UUID
    ip_address: str
    user_agent: Optional[str] = None
    device_type: Optional[str] = None
    started_at: datetime.datetime
    last_active_at: datetime.datetime
    is_current: bool = False

class TokenResponseOr2FA(BaseModel):
    requires_2fa: bool = False
    pre_auth_token: Optional[str] = None
    access_token: Optional[str] = None
    refresh_token: Optional[str] = None
    token_type: str = "bearer"

class RegisterResponse(BaseModel):
    """The same body for a new address and for one that already has an account.

    Registration used to return the created `UserResponse`, and "Email already
    registered" otherwise - which told anyone which addresses have accounts.
    """

    message: str


class UserResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    email: EmailStr
    username: Optional[str] = None
    created_at: datetime.datetime
    is_active: bool
    is_totp_enabled: bool = False
    # Exposed so the account UI can say why a login was refused, and offer to
    # send another link. NULL until the address is confirmed.
    email_verified_at: Optional[datetime.datetime] = None
    # Resolved from configuration + DB on every request; never a JWT claim.
    role: str = "user"
    # `permissions_of`, in canonical order (ADR-037): what the menus and page
    # gates show. Empty for a user and for everyone under the kill switch.
    permissions: list[str] = []
