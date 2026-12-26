from __future__ import annotations

import json
from datetime import date
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock, patch

import pytest

from wtg_seo import gsc

SA = {"type": "service_account", "client_email": "x@y.iam", "private_key": "SECRET-KEY-MATERIAL"}


# ---- auth


def test_auth_from_env_json() -> None:
    assert gsc.load_credentials_info({gsc.ENV_CREDENTIALS: json.dumps(SA)}) == SA


def test_auth_from_file_path(tmp_path: Path) -> None:
    f = tmp_path / "sa.json"
    f.write_text(json.dumps(SA))
    assert gsc.load_credentials_info({gsc.ENV_CREDENTIALS: str(f)}) == SA


def test_auth_missing() -> None:
    with pytest.raises(gsc.GscConfigError, match="GSC_SERVICE_ACCOUNT_JSON is not set"):
        gsc.load_credentials_info({})


def test_auth_bad_path_and_bad_json_do_not_leak() -> None:
    with pytest.raises(gsc.GscConfigError, match="existing file"):
        gsc.load_credentials_info({gsc.ENV_CREDENTIALS: "/nonexistent/sa.json"})
    with pytest.raises(gsc.GscConfigError) as exc:
        gsc.load_credentials_info({gsc.ENV_CREDENTIALS: '{"private_key": "SECRET-KEY-MATERIAL"'})
    assert "SECRET-KEY-MATERIAL" not in str(exc.value)
    assert exc.value.__cause__ is None


def test_auth_rejects_non_service_account() -> None:
    with pytest.raises(gsc.GscConfigError, match="service-account"):
        gsc.load_credentials_info({gsc.ENV_CREDENTIALS: '{"type": "authorized_user"}'})


def test_site_url_missing() -> None:
    with pytest.raises(gsc.GscConfigError, match="GSC_SITE_URL"):
        gsc.get_site_url({})
    assert gsc.get_site_url({gsc.ENV_SITE: " sc-domain:a.com "}) == "sc-domain:a.com"


def test_build_service_uses_readonly_scope_only() -> None:
    with (
        patch("google.oauth2.service_account.Credentials.from_service_account_info") as creds,
        patch("googleapiclient.discovery.build") as build,
    ):
        gsc.build_service(SA)
    assert creds.call_args.kwargs["scopes"] == [
        "https://www.googleapis.com/auth/webmasters.readonly"
    ]
    assert build.call_args.args[:2] == ("searchconsole", "v1")


# ---- periods


def test_last_full_week() -> None:
    # Saturday 2026-12-26 -> previous Mon-Sun is 14..20 Dec
    assert gsc.last_full_week(date(2026, 12, 26)) == (date(2026, 12, 14), date(2026, 12, 20))
    # On a Monday, the week that just ended
    assert gsc.last_full_week(date(2026, 12, 21)) == (date(2026, 12, 14), date(2026, 12, 20))
    # On a Sunday the current week is not yet complete
    assert gsc.last_full_week(date(2026, 12, 20)) == (date(2026, 12, 7), date(2026, 12, 13))


def test_previous_period() -> None:
    assert gsc.previous_period(date(2026, 12, 14), date(2026, 12, 20)) == (
        date(2026, 12, 7),
        date(2026, 12, 13),
    )


# ---- delta math


def test_totals_delta() -> None:
    cur = gsc.Totals(150, 3000, 0.05, 8.0)
    prev = gsc.Totals(100, 2000, 0.05, 10.0)
    d = gsc.compute_totals_delta(cur, prev)
    assert d.clicks_delta == 50 and d.clicks_pct == 50.0
    assert d.impressions_delta == 1000 and d.impressions_pct == 50.0
    assert d.position_delta == -2.0  # improved
    assert d.ctr_delta == pytest.approx(0)


def test_totals_delta_zero_previous() -> None:
    d = gsc.compute_totals_delta(gsc.Totals(5, 10, 0.5, 3), gsc.Totals(0, 0, 0, 0))
    assert d.clicks_delta == 5 and d.clicks_pct is None and d.impressions_pct is None


# ---- ranking


def test_rank_query_deltas() -> None:
    cur = {"a": 10, "b": 5, "new": 7, "same": 3}
    prev = {"a": 2, "b": 9, "gone": 6, "same": 3}
    rising, falling = gsc.rank_query_deltas(cur, prev)
    assert [(q.query, q.delta) for q in rising] == [("a", 8), ("new", 7)]
    assert [(q.query, q.delta) for q in falling] == [("gone", -6), ("b", -4)]
    assert rising[1].previous_clicks == 0


def test_rank_query_deltas_top_limit() -> None:
    cur = {f"q{i}": i for i in range(1, 16)}
    rising, falling = gsc.rank_query_deltas(cur, {}, top=10)
    assert len(rising) == 10 and rising[0].query == "q15" and falling == []


# ---- low CTR


def _row(page: str, imp: float, clicks: float) -> dict[str, Any]:
    return {
        "keys": [page],
        "impressions": imp,
        "clicks": clicks,
        "ctr": clicks / imp,
        "position": 7.0,
    }


def test_low_ctr_filter_thresholds() -> None:
    rows = [
        _row("/low", 1000, 10),  # 1% -> yes
        _row("/edge-imp", 100, 1),  # exactly 100 imp, 1% -> yes
        _row("/few", 99, 0),  # too few impressions
        _row("/edge-ctr", 1000, 20),  # exactly 2% -> no (strictly below)
        _row("/good", 1000, 100),
    ]
    out = gsc.filter_low_ctr(rows)
    assert [p.page for p in out] == ["/low", "/edge-imp"]
    loose = {p.page for p in gsc.filter_low_ctr(rows, min_impressions=50, max_ctr=0.05)}
    assert loose == {"/low", "/edge-imp", "/few", "/edge-ctr"}  # 50 imp / 5% CTR


# ---- inspection / sitemaps parsing


def test_parse_inspection() -> None:
    resp = {
        "inspectionResult": {
            "indexStatusResult": {
                "verdict": "NEUTRAL",
                "coverageState": "Crawled - currently not indexed",
                "indexingState": "INDEXING_ALLOWED",
                "lastCrawlTime": "2026-12-10T10:00:00Z",
            }
        }
    }
    r = gsc.parse_inspection("https://x/a", resp)
    assert r.verdict == "NEUTRAL" and r.coverage_state == "Crawled - currently not indexed"
    assert r.last_crawl_time == "2026-12-10T10:00:00Z"


def test_parse_inspection_empty() -> None:
    assert gsc.parse_inspection("u", {}).verdict == "VERDICT_UNSPECIFIED"


def test_parse_sitemap() -> None:
    s = gsc.parse_sitemap(
        {
            "path": "https://x/sitemap.xml",
            "errors": "2",
            "warnings": "1",
            "lastDownloaded": "2026-12-20T01:00:00Z",
        }
    )
    assert (s.errors, s.warnings, s.is_pending) == (2, 1, False)


# ---- end to end with fake service


class FakeService:
    def __init__(self) -> None:
        self.queries: list[dict[str, Any]] = []
        self.inspected: list[str] = []

    def searchanalytics(self) -> Any:
        outer = self

        class Q:
            def query(self, siteUrl: str, body: dict[str, Any]) -> Any:
                outer.queries.append(body)
                cur = body["startDate"] == "2026-12-14"
                dims = body["dimensions"]
                if dims == []:
                    rows = [
                        {
                            "clicks": 150 if cur else 100,
                            "impressions": 3000 if cur else 2000,
                            "ctr": 0.05,
                            "position": 8.0 if cur else 10.0,
                        }
                    ]
                elif dims == ["query"]:
                    rows = (
                        [{"keys": ["best time bali"], "clicks": 20}]
                        if cur
                        else [
                            {"keys": ["best time bali"], "clicks": 5},
                            {"keys": ["weather peru"], "clicks": 9},
                        ]
                    )
                else:
                    rows = [
                        _row("https://x/a", 1000, 5),
                        _row("https://x/b", 500, 50),
                        _row("https://x/c", 10, 0),
                    ]
                return MagicMock(execute=lambda: {"rows": rows})

        return Q()

    def sitemaps(self) -> Any:
        return MagicMock(
            list=lambda siteUrl: MagicMock(
                execute=lambda: {
                    "sitemap": [{"path": "https://x/sitemap.xml", "errors": 1, "warnings": 0}]
                }
            )
        )

    def urlInspection(self) -> Any:
        outer = self

        def inspect(body: dict[str, Any]) -> Any:
            url = body["inspectionUrl"]
            outer.inspected.append(url)
            if url.endswith("/c"):
                raise RuntimeError("quota")
            verdict = "PASS" if url.endswith("/b") else "FAIL"
            return MagicMock(
                execute=lambda: {
                    "inspectionResult": {
                        "indexStatusResult": {"verdict": verdict, "coverageState": "state"}
                    }
                }
            )

        return MagicMock(index=lambda: MagicMock(inspect=inspect))


def test_build_report_and_markdown() -> None:
    svc = FakeService()
    rep = gsc.build_report(
        svc, "sc-domain:x", date(2026, 12, 14), date(2026, 12, 20), inspect_limit=3
    )
    assert rep.totals.clicks_delta == 50
    assert [q.query for q in rep.rising] == ["best time bali"]
    assert [q.query for q in rep.falling] == ["weather peru"]
    assert [p.page for p in rep.low_ctr_pages] == ["https://x/a"]
    assert rep.sitemaps[0].errors == 1
    # top pages by clicks: b, a, c ; c fails the API call
    assert svc.inspected == ["https://x/b", "https://x/a", "https://x/c"]
    assert rep.inspected == 2 and rep.inspection_errors == 1
    assert [i.url for i in rep.inspection_problems] == ["https://x/a"]
    assert all(q["dataState"] == "final" for q in svc.queries)

    md = gsc.render_markdown(rep)
    assert "### Totalen" in md and "| Klikken | 150 | 100 | +50 (+50.0%) |" in md
    assert "| Gem. positie | 8.0 | 10.0 | -2.0 |" in md
    assert "best time bali" in md and "weather peru" in md
    assert "https://x/a | 1,000" in md and "1 aanroepen mislukt" in md
    assert "geen dekkingsrapport" in md
    json.dumps(rep.to_dict())


def test_inspect_limit_zero_skips_inspection() -> None:
    svc = FakeService()
    rep = gsc.build_report(svc, "s", date(2026, 12, 14), date(2026, 12, 20), inspect_limit=0)
    assert svc.inspected == [] and rep.inspected == 0


def test_markdown_escapes_pipes_and_empty_sections() -> None:
    t = gsc.compute_totals_delta(gsc.Totals(0, 0, 0, 0), gsc.Totals(0, 0, 0, 0))
    rep = gsc.GscReport("s", "a", "b", "c", "d", t, rising=[gsc.QueryDelta("a|b", 3, 0, 3)])
    md = gsc.render_markdown(rep)
    assert "a\\|b" in md and "n.v.t." in md and "Geen." in md and "Geen sitemaps" in md
