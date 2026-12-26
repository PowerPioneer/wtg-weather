"""Read-only Google Search Console client and report builder.

Security: the service-account credential is read from the environment, requested with the
read-only scope only, and is never logged, printed or written anywhere.
"""

from __future__ import annotations

import json
import os
from collections.abc import Mapping
from dataclasses import asdict, dataclass, field
from datetime import date, timedelta
from pathlib import Path
from typing import Any

SCOPE = "https://www.googleapis.com/auth/webmasters.readonly"
ENV_CREDENTIALS = "GSC_SERVICE_ACCOUNT_JSON"
ENV_SITE = "GSC_SITE_URL"
ROW_LIMIT = 25000


class GscConfigError(RuntimeError):
    """Missing or invalid configuration. Messages never contain credential contents."""


# --------------------------------------------------------------------------- auth


def load_credentials_info(env: Mapping[str, str] | None = None) -> dict[str, Any]:
    """Return the service-account info dict from a JSON string or a file path."""
    env = os.environ if env is None else env
    raw = (env.get(ENV_CREDENTIALS) or "").strip()
    if not raw:
        raise GscConfigError(f"{ENV_CREDENTIALS} is not set (JSON string or path to a JSON file)")
    if raw.startswith("{"):
        text = raw
    else:
        path = Path(raw).expanduser()
        if not path.is_file():
            raise GscConfigError(f"{ENV_CREDENTIALS} is not JSON and is not an existing file path")
        text = path.read_text(encoding="utf-8")
    try:
        info = json.loads(text)
    except json.JSONDecodeError:
        # Do not chain: the decoder error can quote parts of the credential.
        raise GscConfigError(f"{ENV_CREDENTIALS} does not contain valid JSON") from None
    if not isinstance(info, dict) or info.get("type") != "service_account":
        raise GscConfigError(f"{ENV_CREDENTIALS} is not a service-account key")
    return info


def get_site_url(env: Mapping[str, str] | None = None) -> str:
    env = os.environ if env is None else env
    site = (env.get(ENV_SITE) or "").strip()
    if not site:
        raise GscConfigError(f"{ENV_SITE} is not set (e.g. sc-domain:example.com)")
    return site


def build_service(info: Mapping[str, Any]) -> Any:
    """Build the Search Console API client (imports Google libs lazily)."""
    from google.oauth2 import service_account
    from googleapiclient.discovery import build

    creds = service_account.Credentials.from_service_account_info(dict(info), scopes=[SCOPE])
    return build("searchconsole", "v1", credentials=creds, cache_discovery=False)


# ------------------------------------------------------------------------ periods


def last_full_week(today: date) -> tuple[date, date]:
    """Monday..Sunday of the last completed ISO week before ``today``."""
    this_monday = today - timedelta(days=today.weekday())
    start = this_monday - timedelta(days=7)
    return start, start + timedelta(days=6)


def previous_period(start: date, end: date) -> tuple[date, date]:
    length = (end - start).days + 1
    return start - timedelta(days=length), start - timedelta(days=1)


# ------------------------------------------------------------------------- models


@dataclass(frozen=True)
class Totals:
    clicks: float
    impressions: float
    ctr: float
    position: float


@dataclass(frozen=True)
class TotalsDelta:
    current: Totals
    previous: Totals
    clicks_delta: float
    impressions_delta: float
    ctr_delta: float
    position_delta: float
    clicks_pct: float | None
    impressions_pct: float | None


@dataclass(frozen=True)
class QueryDelta:
    query: str
    clicks: float
    previous_clicks: float
    delta: float


@dataclass(frozen=True)
class LowCtrPage:
    page: str
    impressions: float
    clicks: float
    ctr: float
    position: float


@dataclass(frozen=True)
class SitemapStatus:
    path: str
    errors: int
    warnings: int
    last_downloaded: str | None
    is_pending: bool


@dataclass(frozen=True)
class InspectionResult:
    url: str
    verdict: str
    coverage_state: str | None
    indexing_state: str | None
    last_crawl_time: str | None


@dataclass
class GscReport:
    site: str
    start: str
    end: str
    previous_start: str
    previous_end: str
    totals: TotalsDelta
    rising: list[QueryDelta] = field(default_factory=list)
    falling: list[QueryDelta] = field(default_factory=list)
    low_ctr_pages: list[LowCtrPage] = field(default_factory=list)
    sitemaps: list[SitemapStatus] = field(default_factory=list)
    inspected: int = 0
    inspection_problems: list[InspectionResult] = field(default_factory=list)
    inspection_errors: int = 0

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


# ------------------------------------------------------------------- pure helpers


def pct_change(current: float, previous: float) -> float | None:
    if previous == 0:
        return None
    return (current - previous) / previous * 100


def compute_totals_delta(current: Totals, previous: Totals) -> TotalsDelta:
    return TotalsDelta(
        current=current,
        previous=previous,
        clicks_delta=current.clicks - previous.clicks,
        impressions_delta=current.impressions - previous.impressions,
        ctr_delta=current.ctr - previous.ctr,
        # Negative position delta = ranking improved (lower position number).
        position_delta=current.position - previous.position,
        clicks_pct=pct_change(current.clicks, previous.clicks),
        impressions_pct=pct_change(current.impressions, previous.impressions),
    )


def rank_query_deltas(
    current: Mapping[str, float], previous: Mapping[str, float], top: int = 10
) -> tuple[list[QueryDelta], list[QueryDelta]]:
    """Top ``top`` rising and falling queries by click delta (zero deltas excluded)."""
    deltas = [
        QueryDelta(
            q, current.get(q, 0.0), previous.get(q, 0.0), current.get(q, 0.0) - previous.get(q, 0.0)
        )
        for q in set(current) | set(previous)
    ]
    rising = sorted((d for d in deltas if d.delta > 0), key=lambda d: (-d.delta, d.query))
    falling = sorted((d for d in deltas if d.delta < 0), key=lambda d: (d.delta, d.query))
    return rising[:top], falling[:top]


def filter_low_ctr(
    rows: list[dict[str, Any]], min_impressions: int = 100, max_ctr: float = 0.02
) -> list[LowCtrPage]:
    """Pages with >= ``min_impressions`` and CTR < ``max_ctr`` (a fraction), most impressions first."""
    pages = [
        LowCtrPage(
            page=r["keys"][0],
            impressions=r["impressions"],
            clicks=r["clicks"],
            ctr=r["ctr"],
            position=r["position"],
        )
        for r in rows
        if r["impressions"] >= min_impressions and r["ctr"] < max_ctr
    ]
    return sorted(pages, key=lambda p: (-p.impressions, p.page))


def parse_inspection(url: str, response: Mapping[str, Any]) -> InspectionResult:
    status = (response.get("inspectionResult") or {}).get("indexStatusResult") or {}
    return InspectionResult(
        url=url,
        verdict=status.get("verdict", "VERDICT_UNSPECIFIED"),
        coverage_state=status.get("coverageState"),
        indexing_state=status.get("indexingState"),
        last_crawl_time=status.get("lastCrawlTime"),
    )


def parse_sitemap(entry: Mapping[str, Any]) -> SitemapStatus:
    return SitemapStatus(
        path=entry.get("path", ""),
        errors=int(entry.get("errors", 0) or 0),
        warnings=int(entry.get("warnings", 0) or 0),
        last_downloaded=entry.get("lastDownloaded"),
        is_pending=bool(entry.get("isPending", False)),
    )


# ------------------------------------------------------------------ API wrappers


def _analytics(
    service: Any, site: str, start: date, end: date, dimensions: list[str]
) -> list[dict[str, Any]]:
    body: dict[str, Any] = {
        "startDate": start.isoformat(),
        "endDate": end.isoformat(),
        "dimensions": dimensions,
        "rowLimit": ROW_LIMIT,
        "dataState": "final",
    }
    resp = service.searchanalytics().query(siteUrl=site, body=body).execute()
    return list(resp.get("rows", []))


def fetch_totals(service: Any, site: str, start: date, end: date) -> Totals:
    rows = _analytics(service, site, start, end, [])
    if not rows:
        return Totals(0.0, 0.0, 0.0, 0.0)
    r = rows[0]
    return Totals(r["clicks"], r["impressions"], r["ctr"], r["position"])


def fetch_dimension_clicks(
    service: Any, site: str, start: date, end: date, dim: str
) -> dict[str, float]:
    return {r["keys"][0]: r["clicks"] for r in _analytics(service, site, start, end, [dim])}


def fetch_sitemaps(service: Any, site: str) -> list[SitemapStatus]:
    resp = service.sitemaps().list(siteUrl=site).execute()
    return [parse_sitemap(e) for e in resp.get("sitemap", [])]


def inspect_urls(service: Any, site: str, urls: list[str]) -> tuple[list[InspectionResult], int]:
    """Inspect URLs one by one. Returns (results, number of failed calls)."""
    results: list[InspectionResult] = []
    failures = 0
    for url in urls:
        try:
            resp = (
                service.urlInspection()
                .index()
                .inspect(body={"inspectionUrl": url, "siteUrl": site})
                .execute()
            )
        except Exception:  # noqa: BLE001 - count it; never log the response/credentials
            failures += 1
            continue
        results.append(parse_inspection(url, resp))
    return results, failures


def build_report(
    service: Any,
    site: str,
    start: date,
    end: date,
    *,
    min_impressions: int = 100,
    max_ctr: float = 0.02,
    inspect_limit: int = 50,
    sitemap_urls: list[str] | None = None,
) -> GscReport:
    prev_start, prev_end = previous_period(start, end)
    totals = compute_totals_delta(
        fetch_totals(service, site, start, end), fetch_totals(service, site, prev_start, prev_end)
    )
    cur_q = fetch_dimension_clicks(service, site, start, end, "query")
    prev_q = fetch_dimension_clicks(service, site, prev_start, prev_end, "query")
    rising, falling = rank_query_deltas(cur_q, prev_q)

    page_rows = _analytics(service, site, start, end, ["page"])
    low_ctr = filter_low_ctr(page_rows, min_impressions, max_ctr)

    sitemaps = fetch_sitemaps(service, site)

    # Inspection sample: sitemap URLs first (if supplied), then top pages by clicks.
    top_pages = [r["keys"][0] for r in sorted(page_rows, key=lambda r: -r["clicks"])]
    candidates = list(dict.fromkeys([*(sitemap_urls or []), *top_pages]))[: max(inspect_limit, 0)]
    inspected, failures = inspect_urls(service, site, candidates) if candidates else ([], 0)
    problems = [i for i in inspected if i.verdict != "PASS"]

    return GscReport(
        site=site,
        start=start.isoformat(),
        end=end.isoformat(),
        previous_start=prev_start.isoformat(),
        previous_end=prev_end.isoformat(),
        totals=totals,
        rising=rising,
        falling=falling,
        low_ctr_pages=low_ctr,
        sitemaps=sitemaps,
        inspected=len(inspected),
        inspection_problems=problems,
        inspection_errors=failures,
    )


# --------------------------------------------------------------------- rendering


def _signed(value: float, digits: int = 0) -> str:
    return f"{value:+,.{digits}f}"


def _pct(value: float | None) -> str:
    return "n.v.t." if value is None else f"{value:+.1f}%"


def render_markdown(report: GscReport, top_pages: int = 20) -> str:
    t = report.totals
    c, p = t.current, t.previous
    lines = [
        "## Google Search Console",
        "",
        (
            f"Property: `{report.site}` — {report.start} t/m {report.end} "
            f"(vergeleken met {report.previous_start} t/m {report.previous_end})"
        ),
        "",
        "### Totalen",
        "",
        "| Metric | Deze week | Vorige week | Verschil |",
        "|---|---:|---:|---:|",
        f"| Klikken | {c.clicks:,.0f} | {p.clicks:,.0f} | {_signed(t.clicks_delta)} ({_pct(t.clicks_pct)}) |",
        (
            f"| Vertoningen | {c.impressions:,.0f} | {p.impressions:,.0f} | "
            f"{_signed(t.impressions_delta)} ({_pct(t.impressions_pct)}) |"
        ),
        f"| CTR | {c.ctr * 100:.2f}% | {p.ctr * 100:.2f}% | {_signed(t.ctr_delta * 100, 2)} pp |",
        f"| Gem. positie | {c.position:.1f} | {p.position:.1f} | {_signed(t.position_delta, 1)} |",
        "",
    ]
    for title, items in (
        ("Stijgende zoektermen", report.rising),
        ("Dalende zoektermen", report.falling),
    ):
        lines += [f"### {title}", ""]
        if items:
            lines += ["| Zoekterm | Klikken | Vorige week | Verschil |", "|---|---:|---:|---:|"]
            lines += [
                f"| {_cell(q.query)} | {q.clicks:,.0f} | {q.previous_clicks:,.0f} | {_signed(q.delta)} |"
                for q in items
            ]
        else:
            lines.append("Geen.")
        lines.append("")
    lines += ["### Pagina's met lage CTR", ""]
    if report.low_ctr_pages:
        lines += [
            "| Pagina | Vertoningen | Klikken | CTR | Gem. positie |",
            "|---|---:|---:|---:|---:|",
        ]
        lines += [
            f"| {_cell(pg.page)} | {pg.impressions:,.0f} | {pg.clicks:,.0f} | {pg.ctr * 100:.2f}% | {pg.position:.1f} |"
            for pg in report.low_ctr_pages[:top_pages]
        ]
        if len(report.low_ctr_pages) > top_pages:
            lines.append(
                f"\n_{len(report.low_ctr_pages) - top_pages} extra pagina's niet getoond._"
            )
    else:
        lines.append("Geen.")
    lines += ["", "### Indexering", ""]
    lines.append(
        "_Let op: de API heeft geen dekkingsrapport; dit is sitemap-status plus een steekproef "
        "via URL-inspectie._"
    )
    lines.append("")
    if report.sitemaps:
        lines += [
            "| Sitemap | Fouten | Waarschuwingen | Laatst gedownload |",
            "|---|---:|---:|---|",
        ]
        lines += [
            f"| {_cell(s.path)} | {s.errors} | {s.warnings} | {s.last_downloaded or '-'} |"
            for s in report.sitemaps
        ]
    else:
        lines.append("Geen sitemaps ingediend.")
    failed = f", {report.inspection_errors} aanroepen mislukt" if report.inspection_errors else ""
    lines += [
        "",
        (
            f"URL-inspectie: {report.inspected} URL's gecontroleerd, "
            f"{len(report.inspection_problems)} met een niet-PASS verdict{failed}."
        ),
    ]
    if report.inspection_problems:
        lines += ["", "| URL | Verdict | Dekkingsstatus |", "|---|---|---|"]
        lines += [
            f"| {_cell(i.url)} | {i.verdict} | {_cell(i.coverage_state or '-')} |"
            for i in report.inspection_problems
        ]
    return "\n".join(lines) + "\n"


def _cell(text: str) -> str:
    return text.replace("|", "\\|").replace("\n", " ")
