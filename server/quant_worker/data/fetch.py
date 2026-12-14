"""Nasdaq Data Link datatables bulk-export client (Sharadar), on httpx.

One export is: ask the datatable for `qopts.export=true` (with the daily
`lastupdated` filter when incremental), poll until the file's status is fresh,
download the zip from the link the API returns, and extract its one CSV.

Egress rules, all enforced here:
- https only, on port 443, and only to `ALLOWED_HOSTS`. `BULK_EXPORT_HOSTS` holds
  the confirmed Nasdaq Data Link export host
  (`aws-gis-link-pro-us-east-1-datahub.s3.amazonaws.com`): a link to any other
  host is refused, and so is a redirect to one (redirects are followed by hand,
  never by httpx).
- The API key goes only to the datatables endpoint, as the `api_key` query
  parameter, never to the download host. It is never logged and never in an
  exception message: `FetchError` carries the dataset and a status, nothing from
  the URL. httpx's own request log line includes the query string, so its logger
  is held at WARNING.
- Every request has a timeout; 429, 5xx and transport errors are retried a
  bounded number of times with exponential backoff (Retry-After honoured up
  to the cap).
- Nothing is written, downloaded or extracted, unless the work directory's
  filesystem has room for it plus `DISK_MARGIN_BYTES`.
"""

from __future__ import annotations

import asyncio
import logging
import math
import shutil
import zipfile
from collections.abc import Awaitable, Callable, Mapping
from pathlib import Path
from urllib.parse import urljoin, urlsplit

import httpx

from server.quant_worker.data.sharadar import DATATABLES

logger = logging.getLogger(__name__)

NASDAQ_API_HOST = "data.nasdaq.com"
# Confirmed against a live SHARADAR/TICKERS bulk-export response: presigned S3
# URLs point at this host, `file.status` is "fresh", and the key goes as `api_key`.
BULK_EXPORT_HOSTS: frozenset[str] = frozenset({"aws-gis-link-pro-us-east-1-datahub.s3.amazonaws.com"})
ALLOWED_HOSTS = frozenset({NASDAQ_API_HOST}) | BULK_EXPORT_HOSTS
DATATABLES_URL = f"https://{NASDAQ_API_HOST}/api/v3/datatables/{{code}}.json"
API_KEY_PARAM = "api_key"
EXPORT_PARAMS = {"qopts.export": "true"}
FRESH_STATUS = "fresh"

REQUEST_TIMEOUT = httpx.Timeout(30.0, connect=10.0)
DOWNLOAD_TIMEOUT = httpx.Timeout(600.0, connect=10.0)
MAX_ATTEMPTS = 5
BACKOFF_BASE_SECONDS = 2.0
BACKOFF_MAX_SECONDS = 60.0
POLL_INTERVAL_SECONDS = 15.0
POLL_MAX_ATTEMPTS = 120  # 30 minutes for the vendor to build the file
MAX_REDIRECTS = 3
MAX_DOWNLOAD_BYTES = 16 * 1024**3
MAX_CSV_BYTES = 64 * 1024**3
CHUNK_BYTES = 1024 * 1024
# Head-room left on the work directory's filesystem after a download or an extract.
DISK_MARGIN_BYTES = 1024**3
RETRY_STATUSES = frozenset({429, 500, 502, 503, 504})

Sleep = Callable[[float], Awaitable[None]]


class FetchError(RuntimeError):
    """A vendor fetch failed. The message never contains a URL or the key."""


def _check_url(url: str) -> None:
    """https, an allowlisted host, and the default port: the first request and every redirect."""
    parts = urlsplit(url)
    try:
        port = parts.port
    except ValueError:  # a port that is not a number, or out of range
        port = -1
    if parts.scheme != "https" or (parts.hostname or "") not in ALLOWED_HOSTS or port not in (None, 443):
        raise FetchError(f"refused a URL outside the allowlist (host {parts.hostname or '?'})")


def _backoff(attempt: int, retry_after: str | None) -> float:
    """Retry-After in seconds, clamped to [0, BACKOFF_MAX_SECONDS]; anything else
    (an HTTP date, nan, inf, garbage) falls back to exponential backoff."""
    if retry_after:
        try:
            seconds = float(retry_after)
        except ValueError:
            seconds = math.nan
        if math.isfinite(seconds):
            return min(max(seconds, 0.0), BACKOFF_MAX_SECONDS)
    return min(BACKOFF_BASE_SECONDS * 2**attempt, BACKOFF_MAX_SECONDS)


def _ensure_free_space(dataset: str, directory: Path, expected_bytes: int) -> None:
    """Fail cleanly, before writing, when `directory`'s filesystem cannot take
    `expected_bytes` plus `DISK_MARGIN_BYTES` - rather than filling the disk
    the lake and PostgreSQL may share."""
    if shutil.disk_usage(directory).free < expected_bytes + DISK_MARGIN_BYTES:
        raise FetchError(f"{dataset} download: not enough free disk space")


def _content_length(response: httpx.Response) -> int:
    try:
        return max(int(response.headers.get("content-length", "0")), 0)
    except ValueError:
        return 0


class NasdaqDataLinkClient:
    """Use as `async with NasdaqDataLinkClient(key) as client: await client.export(...)`."""

    def __init__(
        self,
        api_key: str,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        sleep: Sleep = asyncio.sleep,
    ):
        if not api_key:
            raise FetchError("no Nasdaq Data Link API key configured")
        self._key = api_key
        self._sleep = sleep
        # httpx logs every request URL, query string included, at INFO.
        for name in ("httpx", "httpcore"):
            if logging.getLogger(name).getEffectiveLevel() < logging.WARNING:
                logging.getLogger(name).setLevel(logging.WARNING)
        self._client = httpx.AsyncClient(
            transport=transport,
            timeout=REQUEST_TIMEOUT,
            follow_redirects=False,
            trust_env=False,  # no proxy or CA bundle from the environment sees the key (R100)
            headers={"User-Agent": "quant-worker"},
        )

    async def __aenter__(self) -> "NasdaqDataLinkClient":
        return self

    async def __aexit__(self, *exc) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        await self._client.aclose()

    async def _send(self, label: str, url: str, *, params: Mapping[str, str] | None, timeout: httpx.Timeout, stream: bool) -> httpx.Response:
        """One logical request: allowlist, manual redirects, bounded retries."""
        for attempt in range(MAX_ATTEMPTS):
            target, query = url, params
            try:
                for _ in range(MAX_REDIRECTS + 1):
                    _check_url(target)
                    request = self._client.build_request("GET", target, params=query, timeout=timeout)
                    response = await self._client.send(request, stream=stream)
                    if response.is_redirect:
                        location = response.headers.get("location", "")
                        await response.aclose()
                        target, query = urljoin(target, location), None
                        continue
                    break
                else:
                    raise FetchError(f"{label}: too many redirects")
            except httpx.HTTPError as exc:
                if attempt + 1 >= MAX_ATTEMPTS:
                    raise FetchError(f"{label}: {type(exc).__name__} after {MAX_ATTEMPTS} attempts") from None
                await self._sleep(_backoff(attempt, None))
                continue
            if response.status_code in RETRY_STATUSES and attempt + 1 < MAX_ATTEMPTS:
                retry_after = response.headers.get("retry-after")
                await response.aclose()
                await self._sleep(_backoff(attempt, retry_after))
                continue
            if response.status_code != 200:
                await response.aclose()
                raise FetchError(f"{label}: HTTP {response.status_code}")
            return response
        raise FetchError(f"{label}: no response")  # unreachable: the loop returns or raises

    async def export_link(self, dataset: str, filters: Mapping[str, str] | None = None) -> str:
        """Poll the export until its file is fresh; return the download link."""
        url = DATATABLES_URL.format(code=DATATABLES[dataset])
        params = {**EXPORT_PARAMS, **(filters or {}), API_KEY_PARAM: self._key}
        for _ in range(POLL_MAX_ATTEMPTS):
            response = await self._send(f"{dataset} export", url, params=params, timeout=REQUEST_TIMEOUT, stream=False)
            try:
                file_info = response.json()["datatable_bulk_download"]["file"]
                status, link = file_info.get("status"), file_info.get("link")
            except (ValueError, KeyError, TypeError):
                raise FetchError(f"{dataset} export: unexpected response shape") from None
            if status == FRESH_STATUS and link:
                return str(link)
            await self._sleep(POLL_INTERVAL_SECONDS)
        raise FetchError(f"{dataset} export: file not ready after {POLL_MAX_ATTEMPTS} polls")

    async def download(self, dataset: str, link: str, dest: Path) -> Path:
        """Stream the zip to `dest` (size-capped), extract its CSV next to it."""
        dest.parent.mkdir(parents=True, exist_ok=True)
        response = await self._send(f"{dataset} download", link, params=None, timeout=DOWNLOAD_TIMEOUT, stream=True)
        expected = _content_length(response)
        try:
            if expected > MAX_DOWNLOAD_BYTES:
                raise FetchError(f"{dataset} download: larger than the {MAX_DOWNLOAD_BYTES} byte cap")
            await asyncio.to_thread(_ensure_free_space, dataset, dest.parent, expected)
        except BaseException:
            await response.aclose()
            raise
        written = 0
        fh = await asyncio.to_thread(dest.open, "wb")
        try:
            async for chunk in response.aiter_bytes(CHUNK_BYTES):
                written += len(chunk)
                if written > MAX_DOWNLOAD_BYTES:
                    raise FetchError(f"{dataset} download: larger than the {MAX_DOWNLOAD_BYTES} byte cap")
                await asyncio.to_thread(fh.write, chunk)
        except httpx.HTTPError as exc:
            raise FetchError(f"{dataset} download: {type(exc).__name__}") from None
        finally:
            await asyncio.to_thread(fh.close)
            await response.aclose()
        return await asyncio.to_thread(extract_csv, dataset, dest, dest.with_suffix(".csv"))

    async def export(self, dataset: str, dest_dir: Path, filters: Mapping[str, str] | None = None) -> Path:
        link = await self.export_link(dataset, filters)
        path = await self.download(dataset, link, Path(dest_dir) / f"{dataset}.zip")
        logger.info("quant_export_downloaded", extra={"dataset": dataset, "bytes": path.stat().st_size})
        return path


def extract_csv(dataset: str, archive: Path, target: Path) -> Path:
    """The one CSV inside the export zip, written to `target` (our name, not
    the archive's, so a member path cannot escape the work directory)."""
    try:
        with zipfile.ZipFile(archive) as zf:
            members = [m for m in zf.infolist() if m.filename.lower().endswith(".csv")]
            if len(members) != 1:
                raise FetchError(f"{dataset} download: expected one CSV, found {len(members)}")
            if members[0].file_size > MAX_CSV_BYTES:
                raise FetchError(f"{dataset} download: CSV larger than the {MAX_CSV_BYTES} byte cap")
            _ensure_free_space(dataset, target.parent, members[0].file_size)
            with zf.open(members[0]) as src, open(target, "wb") as out:
                shutil.copyfileobj(src, out, CHUNK_BYTES)
    except zipfile.BadZipFile:
        raise FetchError(f"{dataset} download: not a zip archive") from None
    archive.unlink(missing_ok=True)
    return target
