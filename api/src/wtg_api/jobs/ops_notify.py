"""Mail one operator warning from a host cron script.

    printf '%s\n' "$body" | docker compose run --rm -T api \
        python -m wtg_api.jobs.ops_notify --subject "ADVISORY_STALE: us_state"

The host has no mailer and the scripts run `uv` or `docker compose`, not
Python with credentials, so the warning travels the same road as every other
mail the site sends: `services.email`, with the provider and sender `.env`
already configures. Before this existed, `ADVISORY_STALE` and
`WEB_NOT_RUNNING` reached only `/var/log/wtg-advisories.log`, which nobody
reads until something has already gone wrong for weeks.

The body comes from stdin so the calling script can hand over its own log
lines verbatim. It must not carry PII; the cron logs these scripts write do
not.

Exits 0 when `OPS_ALERT_EMAIL` is unset (logged, not sent): a warning with
nobody to tell must not turn the run that raised it into a failure. Exits 1
when a configured send fails, so the cron log shows it.
"""

from __future__ import annotations

import argparse
import asyncio
import logging
import sys

from wtg_api.config import get_settings
from wtg_api.services.email import EmailMessage, EmailProvider, build_provider, redact_email

log = logging.getLogger("wtg_api.jobs.ops_notify")

SUBJECT_PREFIX = "[wtg ops] "
#: A runaway log must not become a runaway email.
MAX_BODY_CHARS = 20_000


async def notify(
    subject: str,
    body: str,
    *,
    to: str,
    provider: EmailProvider,
) -> bool:
    """Send the warning. False when there is no recipient to send it to."""
    if not to:
        log.warning("ops_notify.skipped reason=no_recipient subject=%s", subject)
        return False
    text = body if len(body) <= MAX_BODY_CHARS else body[:MAX_BODY_CHARS] + "\n[truncated]"
    await provider.send(EmailMessage(to=to, subject=SUBJECT_PREFIX + subject, text=text))
    log.info("ops_notify.sent to=%s subject=%s", redact_email(to), subject)
    return True


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--subject", required=True, help="one line; the prefix is added")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")

    settings = get_settings()
    body = sys.stdin.read()
    if not settings.ops_alert_email:
        log.warning("ops_notify.skipped reason=no_recipient subject=%s", args.subject)
        return 0
    try:
        asyncio.run(
            notify(args.subject, body, to=settings.ops_alert_email, provider=build_provider(settings))
        )
    except Exception:
        log.exception("ops_notify.failed subject=%s", args.subject)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
