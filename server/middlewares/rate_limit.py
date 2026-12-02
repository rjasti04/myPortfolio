import ipaddress
import os
import time
import random
from collections import defaultdict
from fastapi import Request
from fastapi.responses import JSONResponse
from server.config.settings import (
    CHAT_RATE_LIMIT_PER_MINUTE,
    CONTACT_RATE_LIMIT_PER_HOUR,
    RATE_LIMIT_PER_MINUTE,
    TRUSTED_PROXY_NETWORKS,
)
from server.utils.ip_utils import client_ip_from_request

# Credential-guessing surfaces, held to the stricter budget below. Kept as
# unprefixed paths and matched after normalisation - see `_normalise_path`.
AUTH_RATE_LIMITED_PATHS = frozenset({
    "/auth/login",
    "/auth/register",
    "/auth/forgot-password",
    "/auth/reset-password",
    # Both hand out a login on a guessable secret, so they belong on the
    # strict budget alongside the password routes.
    "/auth/2fa/verify",
    "/auth/magic-link/request",
    # Sends mail on an address the caller names, and redeems a mailed
    # credential respectively - the same shape as the two above.
    "/auth/resend-verification",
    "/auth/verify-email",
    # Both check a password *and* six digits, so both are guessing surfaces
    # even though they sit behind `get_current_user`. An access token is not a
    # password, and these are the two routes that can turn the second factor
    # on or off.
    #
    # `/auth/2fa/setup` is deliberately NOT here. It guesses nothing - it hands
    # the caller a secret they already have the right to - and this budget is
    # 5 requests per minute shared across every path in this set, so putting
    # setup on it would spend the allowance the enable step needs seconds
    # later.
    "/auth/2fa/enable",
    "/auth/2fa/disable",
    # The same password-and-six-digits check, minting a new recovery-code set.
    "/auth/2fa/recovery-codes",
    # Re-authentication. Each checks the current password, so a stolen access
    # token on the general budget could guess at about a thousand a minute.
    # `/auth/account` carries only DELETE, so matching the path alone is exact.
    "/auth/change-password",
    "/auth/delete-account",
    "/auth/account",
    # Signed-in username rename/set. Sits in the strict auth bucket.
    "/auth/username",
    # Hunter's step-up re-checks the password and TOTP before a vault reveal,
    # export or forget - the same guessing surface as the routes above.
    "/hunter/step-up",
    # Quant's step-up (ADR-035) runs the same password-and-TOTP re-check.
    "/quant/step-up",
})

# Dedicated sliding-window limit for live username availability queries (~20/min/IP).
USERNAME_CHECK_PATHS = frozenset({
    "/auth/username-available",
    "/auth/username-available/",
})
USERNAME_CHECK_RATE_LIMIT_PER_MINUTE = 20

# The admin Logs tab. Live tail polls every 3 s (20/min), and each request may
# scan 5,000 buffered entries, so it gets a budget of its own: generous for one
# admin with a couple of tabs open, and off the general bucket so tailing does
# not spend the rest of the dashboard's allowance.
ADMIN_LOGS_PATHS = frozenset({
    "/admin/logs",
    "/admin/logs/",
})
ADMIN_LOGS_RATE_LIMIT_PER_MINUTE = 120

# Bedrock inference. These sat on the general 60/min budget, which is far too
# generous for the only endpoint on the service that spends money per call and
# takes no authentication. Paired with the size caps in `schemas/chat.py`, this
# is what bounds the worst case an anonymous IP can bill.
CHAT_RATE_LIMITED_PATHS = frozenset({
    "/chat",
    "/chat/",
    "/chat/stream",
    "/chat/summarize",
})

# The contact form. Unauthenticated by necessity - a stranger is the point -
# and every accepted request sends mail, so it gets an hourly budget of its
# own rather than the general per-minute one.
CONTACT_RATE_LIMITED_PATHS = frozenset({
    "/contact",
    "/contact/",
})
CONTACT_WINDOW_SECONDS = 3600


def _rate_bucket(client_ip: str) -> str:
    """The key a client's budgets are counted under.

    An IPv6 address is keyed on its /64. Keying on the full address gave anyone
    holding one ordinary IPv6 allocation 2^64 separate budgets - a fresh 5/min
    auth allowance per address, which removed the online brute-force bound for
    anyone who bothered to rotate. An IPv4-mapped address counts as the IPv4 it
    carries, and anything unparseable (`"unknown"`) is used as it is.
    """
    try:
        address = ipaddress.ip_address(client_ip)
    except ValueError:
        return client_ip
    if isinstance(address, ipaddress.IPv6Address):
        if address.ipv4_mapped is not None:
            return str(address.ipv4_mapped)
        return str(ipaddress.IPv6Network(f"{address}/64", strict=False))
    return client_ip


def _normalise_path(path: str) -> str:
    """Strips the optional `/api` mount prefix before matching.

    Every router is mounted twice, at `/x` and at `/api/x`. Matching the raw
    path meant `/api/auth/login` missed the strict auth budget entirely and
    fell through to the general limit, so the brute-force guard could be
    sidestepped by adding four characters to the URL.
    """
    if path == "/api":
        return "/"
    if path.startswith("/api/"):
        return path[len("/api"):]
    return path


class RateLimitMiddleware:
    """Simple sliding-window rate limiter, bucketed per client IP.

    Good enough for single-instance deployments; use Redis-backed limiting for
    multi-instance.

    "Per client" depends on `TRUSTED_PROXY_IPS` naming the reverse proxy -
    without it `client_ip_from_request` falls back to the direct peer, which
    behind a proxy is one address for every visitor and turns each of these
    budgets into a single shared bucket. It now defaults to loopback, which is
    the documented production topology.

    The general budget is `RATE_LIMIT_PER_MINUTE` (1000). The three below it
    are deliberately far stricter and are not affected by that number: chat
    because it is the only endpoint that spends money per call and takes no
    authentication, auth because it is the brute-force surface, and contact
    because every accepted request sends mail.
    """

    def __init__(
        self,
        app,
        max_requests: int = RATE_LIMIT_PER_MINUTE,
        window_seconds: int = 60,
    ):
        self.app = app
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self._hits: dict[str, list[float]] = defaultdict(list)
        self._auth_hits: dict[str, list[float]] = defaultdict(list)
        self._chat_hits: dict[str, list[float]] = defaultdict(list)
        self._contact_hits: dict[str, list[float]] = defaultdict(list)
        self._username_hits: dict[str, list[float]] = defaultdict(list)
        self._admin_logs_hits: dict[str, list[float]] = defaultdict(list)

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or os.getenv("TESTING") == "true":
            await self.app(scope, receive, send)
            return

        request = Request(scope, receive)
        path = scope.get("path", "")
        normalised_path = _normalise_path(path)
        is_auth_route = normalised_path in AUTH_RATE_LIMITED_PATHS
        is_chat_route = normalised_path in CHAT_RATE_LIMITED_PATHS
        is_contact_route = normalised_path in CONTACT_RATE_LIMITED_PATHS
        is_username_check = normalised_path in USERNAME_CHECK_PATHS
        is_admin_logs = normalised_path in ADMIN_LOGS_PATHS
        client_ip = _rate_bucket(client_ip_from_request(request, TRUSTED_PROXY_NETWORKS))

        now = time.time()

        if is_username_check:
            window = 60
            self._username_hits[client_ip] = [
                t for t in self._username_hits[client_ip] if now - t < window
            ]
            if len(self._username_hits[client_ip]) >= USERNAME_CHECK_RATE_LIMIT_PER_MINUTE:
                response = JSONResponse(
                    {"detail": "Too many username checks. Try again in a minute."},
                    status_code=429,
                )
                await response(scope, receive, send)
                return
            self._username_hits[client_ip].append(now)
        elif is_admin_logs:
            self._admin_logs_hits[client_ip] = [
                t for t in self._admin_logs_hits[client_ip] if now - t < 60
            ]
            if len(self._admin_logs_hits[client_ip]) >= ADMIN_LOGS_RATE_LIMIT_PER_MINUTE:
                response = JSONResponse(
                    {"detail": "Too many log requests. Try again in a minute."},
                    status_code=429,
                )
                await response(scope, receive, send)
                return
            self._admin_logs_hits[client_ip].append(now)
        elif is_chat_route:
            chat_window = 60
            self._chat_hits[client_ip] = [
                t for t in self._chat_hits[client_ip] if now - t < chat_window
            ]
            if len(self._chat_hits[client_ip]) >= CHAT_RATE_LIMIT_PER_MINUTE:
                response = JSONResponse(
                    {"detail": "Too many AI requests. Try again in a minute."},
                    status_code=429,
                )
                await response(scope, receive, send)
                return
            self._chat_hits[client_ip].append(now)
        elif is_contact_route:
            self._contact_hits[client_ip] = [
                t for t in self._contact_hits[client_ip]
                if now - t < CONTACT_WINDOW_SECONDS
            ]
            if len(self._contact_hits[client_ip]) >= CONTACT_RATE_LIMIT_PER_HOUR:
                response = JSONResponse(
                    {"detail": "Too many messages sent. Try again later."},
                    status_code=429,
                )
                await response(scope, receive, send)
                return
            self._contact_hits[client_ip].append(now)
        elif is_auth_route:
            # Stricter limit: 5 requests per 60 seconds for login/registration
            auth_window = 60
            max_auth_requests = 5
            self._auth_hits[client_ip] = [
                t for t in self._auth_hits[client_ip] if now - t < auth_window
            ]
            if len(self._auth_hits[client_ip]) >= max_auth_requests:
                response = JSONResponse(
                    {"detail": "Too many login or registration attempts. Try again later."},
                    status_code=429,
                )
                await response(scope, receive, send)
                return
            self._auth_hits[client_ip].append(now)
        else:
            # Standard limit
            window = self.window_seconds
            self._hits[client_ip] = [
                t for t in self._hits[client_ip] if now - t < window
            ]
            if len(self._hits[client_ip]) >= self.max_requests:
                response = JSONResponse(
                    {"detail": "Rate limit exceeded. Try again later."},
                    status_code=429,
                )
                await response(scope, receive, send)
                return
            self._hits[client_ip].append(now)

        # Prune empty or expired entries to prevent unbounded memory growth
        if random.random() < 0.01:
            for ip in list(self._hits.keys()):
                self._hits[ip] = [t for t in self._hits[ip] if now - t < self.window_seconds]
                if not self._hits[ip]:
                    del self._hits[ip]
            for ip in list(self._auth_hits.keys()):
                self._auth_hits[ip] = [t for t in self._auth_hits[ip] if now - t < 60]
                if not self._auth_hits[ip]:
                    del self._auth_hits[ip]
            for ip in list(self._chat_hits.keys()):
                self._chat_hits[ip] = [t for t in self._chat_hits[ip] if now - t < 60]
                if not self._chat_hits[ip]:
                    del self._chat_hits[ip]
            for ip in list(self._admin_logs_hits.keys()):
                self._admin_logs_hits[ip] = [t for t in self._admin_logs_hits[ip] if now - t < 60]
                if not self._admin_logs_hits[ip]:
                    del self._admin_logs_hits[ip]
            for ip in list(self._username_hits.keys()):
                self._username_hits[ip] = [t for t in self._username_hits[ip] if now - t < 60]
                if not self._username_hits[ip]:
                    del self._username_hits[ip]
            for ip in list(self._contact_hits.keys()):
                self._contact_hits[ip] = [
                    t for t in self._contact_hits[ip]
                    if now - t < CONTACT_WINDOW_SECONDS
                ]
                if not self._contact_hits[ip]:
                    del self._contact_hits[ip]

        await self.app(scope, receive, send)
