"""`jobs.ops_notify`: the operator warning the host cron scripts send."""

from __future__ import annotations

import io

import pytest

from wtg_api.jobs import ops_notify
from wtg_api.services.email import EmailMessage


class Recorder:
    def __init__(self) -> None:
        self.sent: list[EmailMessage] = []

    async def send(self, message: EmailMessage) -> None:
        self.sent.append(message)


async def test_sends_prefixed_subject_and_body() -> None:
    rec = Recorder()
    sent = await ops_notify.notify("ADVISORY_STALE", "us_state age_days=38", to="ops@example.test", provider=rec)
    assert sent is True
    assert rec.sent[0].subject == "[wtg ops] ADVISORY_STALE"
    assert rec.sent[0].text == "us_state age_days=38"
    assert rec.sent[0].to == "ops@example.test"


async def test_no_recipient_sends_nothing() -> None:
    rec = Recorder()
    assert await ops_notify.notify("x", "y", to="", provider=rec) is False
    assert rec.sent == []


async def test_truncates_a_runaway_body() -> None:
    rec = Recorder()
    await ops_notify.notify("x", "a" * (ops_notify.MAX_BODY_CHARS + 50), to="ops@example.test", provider=rec)
    assert rec.sent[0].text.endswith("[truncated]")
    assert len(rec.sent[0].text) < ops_notify.MAX_BODY_CHARS + 20


def test_main_exits_zero_when_unconfigured(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = ops_notify.get_settings().model_copy(update={"ops_alert_email": ""})
    monkeypatch.setattr(ops_notify, "get_settings", lambda: settings)
    monkeypatch.setattr("sys.stdin", io.StringIO("body"))

    def no_provider(*_: object) -> None:
        raise AssertionError("must not build a provider with nobody to mail")

    monkeypatch.setattr(ops_notify, "build_provider", no_provider)
    assert ops_notify.main(["--subject", "x"]) == 0


def test_main_exits_one_when_a_configured_send_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = ops_notify.get_settings().model_copy(update={"ops_alert_email": "ops@example.test"})
    monkeypatch.setattr(ops_notify, "get_settings", lambda: settings)
    monkeypatch.setattr("sys.stdin", io.StringIO("body"))

    class Failing:
        async def send(self, message: EmailMessage) -> None:
            raise RuntimeError("provider down")

    monkeypatch.setattr(ops_notify, "build_provider", lambda _s: Failing())
    assert ops_notify.main(["--subject", "x"]) == 1
