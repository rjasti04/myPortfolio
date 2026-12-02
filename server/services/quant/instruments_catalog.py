"""Curated fund facts the Sharadar lake does not carry (PR 3 contract A1).

The lake has no fund *name*, so "leveraged or inverse" and "cash-like" cannot
be read off the data: they come from these curated lists. **They are not
exhaustive** - a leveraged, inverse or cash-like fund missing here passes the
§8 rules (stated in `docs/SECURITY.md` and on the page). Additions are a code
change, reviewed like any other.

`ASSET_CLASS_BY_TICKER` gives the asset class for the presets' members and
the common ETFs. A stock (`SEP`) is `equity`; a fund missing here is assumed
`equity` and the validation warns (`asset_class_assumed`); the owner's
per-ticker override always wins.
"""

from types import MappingProxyType

# Leveraged (2x, 3x) and inverse funds: refused (`leveraged_or_inverse`).
LEVERAGED_INVERSE: frozenset[str] = frozenset("""
    SSO SDS UPRO SPXU SPXL SPXS SH SDOW UDOW DDM DXD DOG QLD QID TQQQ SQQQ PSQ UWM TWM TNA TZA
    URTY SRTY RWM MVV MZZ FAS FAZ UYG SKF TECL TECS ROM REW SOXL SOXS LABU LABD CURE ERX ERY DIG
    DUG GUSH DRIP NUGT DUST JNUG JDST TMF TMV TYD TYO UBT TBT TBF PST UGL GLL AGQ ZSL UCO SCO BOIL
    KOLD UVXY SVXY SVIX UVIX YINN YANG EDC EDZ EUO YCS YCL URE SRS DRN DRV FNGU FNGD BULZ TSLL
    TSLQ NVDL NVDS CONL MSTU MSTX BITX SBIT BITI
""".split())

# T-bill, floating-rate and ultra-short funds: asset class `cash`; the trend templates
# refuse them (`cash_like`, R25).
CASH_LIKE: frozenset[str] = frozenset("""
    BIL SHV SGOV BILS TFLO USFR ICSH MINT JPST GBIL CLTL NEAR GSY FLOT TBIL XBIL BOXX ULST PULS
""".split())

SECTOR_SPDRS: tuple[str, ...] = ("XLB", "XLC", "XLE", "XLF", "XLI", "XLK", "XLP", "XLRE", "XLU", "XLV", "XLY")

_BY_CLASS: dict[str, tuple[str, ...]] = {
    "equity": tuple("""
        SPY IVV VOO VTI QQQ DIA IWM IWB MDY IJH IJR EFA VEA IEFA EEM VWO IEMG EWJ EWZ EWG EWU FXI
        ACWI VT VXUS MTUM QUAL USMV VLUE
    """.split()) + SECTOR_SPDRS,
    "bond": tuple("""
        TLT IEF SHY AGG BND LQD HYG JNK TIP MUB EMB BWX IGOV VGSH VGIT VGLT GOVT SCHP STIP
    """.split()),
    "commodity": tuple("GLD IAU SLV DBC GSG USO DBA PDBC DBB UNG CPER PPLT".split()),
    "real_estate": tuple("VNQ IYR RWX VNQI REET SCHH".split()),
    "currency": tuple("UUP FXE FXY FXB FXF UDN".split()),
    "cash": tuple(sorted(CASH_LIKE)),
}


def _index() -> dict[str, str]:
    out: dict[str, str] = {}
    for asset_class, tickers in _BY_CLASS.items():
        for ticker in tickers:
            if ticker in out:
                raise AssertionError(f"{ticker} is listed under two asset classes")
            out[ticker] = asset_class
    return out


ASSET_CLASS_BY_TICKER = MappingProxyType(_index())
