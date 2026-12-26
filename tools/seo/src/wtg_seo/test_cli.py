from __future__ import annotations

import json
from datetime import date
from unittest.mock import patch

import pytest

from wtg_seo import cli, gsc


def _report() -> gsc.GscReport:
    t = gsc.compute_totals_delta(gsc.Totals(1, 2, 0.5, 3), gsc.Totals(1, 1, 1, 3))
    return gsc.GscReport("sc-domain:x", "2026-12-14", "2026-12-20", "2026-12-07", "2026-12-13", t)


def _env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GSC_SERVICE_ACCOUNT_JSON", '{"type": "service_account"}')
    monkeypatch.setenv("GSC_SITE_URL", "sc-domain:x")


def test_missing_env_exit_2(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.delenv("GSC_SERVICE_ACCOUNT_JSON", raising=False)
    assert cli.main(["gsc"]) == 2
    assert "GSC_SERVICE_ACCOUNT_JSON" in capsys.readouterr().err


def test_json_output_default_week(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _env(monkeypatch)
    with (
        patch.object(gsc, "build_service", return_value=object()),
        patch.object(gsc, "build_report", return_value=_report()) as br,
    ):
        assert (
            cli.main(["gsc", "--format", "json", "--inspect-limit", "5"], today=date(2026, 12, 26))
            == 0
        )
    assert br.call_args.args[2:] == (date(2026, 12, 14), date(2026, 12, 20))
    assert br.call_args.kwargs["inspect_limit"] == 5
    assert json.loads(capsys.readouterr().out)["site"] == "sc-domain:x"


def test_markdown_output(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _env(monkeypatch)
    with (
        patch.object(gsc, "build_service", return_value=object()),
        patch.object(gsc, "build_report", return_value=_report()),
    ):
        assert cli.main(["gsc"]) == 0
    assert "## Google Search Console" in capsys.readouterr().out


def test_api_failure_does_not_echo_message(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _env(monkeypatch)
    with patch.object(gsc, "build_service", side_effect=RuntimeError("secret detail")):
        assert cli.main(["gsc"]) == 1
    err = capsys.readouterr().err
    assert "RuntimeError" in err and "secret detail" not in err


def test_start_without_end(capsys: pytest.CaptureFixture[str]) -> None:
    assert cli.main(["gsc", "--start", "2026-12-01"]) == 2
