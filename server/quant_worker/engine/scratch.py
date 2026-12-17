"""File-backed arrays for one job's wide (T, N) data (R116).

A rule-universe panel is every common stock with a bar in the window - thousands of
columns - and its price fields, market caps and the arrays the templates and the
simulator memoise are each one dense float64 (T, N) array: about 120 MB apiece at 8,000
columns over eight years, some twenty of them by the end of a run. Held as anonymous
memory they pass the unit's `MemoryMax` before the first diagnostic runs, which is how
every `us_stocks_rule` backtest died on 2026-12-13.

A `Scratch` puts each array of at least `min_bytes` in a file of its own under
`<QUANT_DATA_DIR>/research/scratch/`, unlinked as soon as it is made, and maps it shared.
The values are the same float64s and every computation reads them unchanged, but the
pages are file-backed page cache: the kernel writes them back and drops them under memory
pressure rather than killing the process, and they do not count towards the job's own
cap, which `child.py` reads from the anonymous RSS. The file's space is freed with the
array - at the latest when the job's process exits, killed or not - so nothing is ever
left to sweep. An array under `min_bytes` stays in memory: an ETF panel never touches the
disk.
"""

from __future__ import annotations

import mmap
import os
import tempfile
from pathlib import Path
from typing import Any

import numpy as np

SCRATCH_DIR = ("research", "scratch")
# 16 MiB: a sector-ETF panel's arrays (tens of columns) stay in memory; a stock panel's
# (thousands of columns over years) go to disk.
MIN_BYTES = 16 << 20


def reserve(fd: int, nbytes: int) -> None:
    """Allocate `nbytes` of disk to the file: ENOSPC raises OSError now. `posix_fallocate` is
    Linux's (the worker's); elsewhere the file is only sized."""
    allocate = getattr(os, "posix_fallocate", None)
    if allocate is None:
        os.ftruncate(fd, nbytes)
    else:
        allocate(fd, 0, nbytes)


def directory_for(data_dir: Path) -> Path:
    return Path(data_dir).joinpath(*SCRATCH_DIR)


def file_backed(array: Any) -> bool:
    """Whether `array` (or the array it is a view of) lives in a scratch file."""
    base = array
    while isinstance(base, np.ndarray):
        base = base.base
    if isinstance(base, memoryview):  # np.frombuffer's base
        base = base.obj
    return isinstance(base, mmap.mmap)


class Scratch:
    """File-backed array factory for one job (module docstring)."""

    def __init__(self, directory: Path, *, min_bytes: int | None = None):
        self.directory = Path(directory)
        self.min_bytes = max(1, int(MIN_BYTES if min_bytes is None else min_bytes))
        self.filed_bytes = 0  # what has gone to disk, for the profile script and tests

    @classmethod
    def for_data_dir(cls, data_dir: Path, **kwargs: Any) -> "Scratch":
        return cls(directory_for(data_dir), **kwargs)

    def _wants(self, nbytes: int) -> bool:
        return nbytes >= self.min_bytes

    def empty(self, shape: Any, dtype: Any = np.float64) -> np.ndarray:
        """An uninitialised writable array: file-backed when large enough, else `np.empty`."""
        dtype = np.dtype(dtype)
        shape = tuple(int(n) for n in np.atleast_1d(shape))
        nbytes = int(np.prod(shape, dtype=np.int64)) * dtype.itemsize
        if not self._wants(nbytes):
            return np.empty(shape, dtype)
        self.directory.mkdir(parents=True, exist_ok=True)
        # Unlinked at creation (O_TMPFILE where the filesystem has it); the mapping keeps
        # the inode alive, and its pages are the file's, written back under pressure.
        with tempfile.TemporaryFile(dir=self.directory, prefix="panel-") as handle:
            # The blocks are reserved now, so a full disk is an OSError here - a job error -
            # not a SIGBUS on the first write to a hole in a sparse file.
            reserve(handle.fileno(), nbytes)
            buffer = mmap.mmap(handle.fileno(), nbytes, flags=mmap.MAP_SHARED,
                               prot=mmap.PROT_READ | mmap.PROT_WRITE)
        self.filed_bytes += nbytes
        return np.frombuffer(buffer, dtype=dtype).reshape(shape)

    def full(self, shape: Any, value: Any, dtype: Any = np.float64) -> np.ndarray:
        out = self.empty(shape, dtype)
        out.fill(value)
        return out

    def keep(self, value: Any) -> Any:
        """`value` moved to a file when it is a large in-memory ndarray (a memoised array, a
        placebo's prices), with its dtype, shape and write flag; anything else as it is."""
        if not isinstance(value, np.ndarray) or value.dtype.hasobject or not self._wants(value.nbytes) \
                or file_backed(value):
            return value
        out = self.empty(value.shape, value.dtype)
        np.copyto(out, value)
        if not value.flags.writeable:
            out.flags.writeable = False
        return out


def empty(scratch: Scratch | None, shape: Any, dtype: Any = np.float64) -> np.ndarray:
    return np.empty(shape, dtype) if scratch is None else scratch.empty(shape, dtype)


def full(scratch: Scratch | None, shape: Any, value: Any, dtype: Any = np.float64) -> np.ndarray:
    return np.full(shape, value, dtype=dtype) if scratch is None else scratch.full(shape, value, dtype)
