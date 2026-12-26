"""``wtg-seo`` command line."""

from __future__ import annotations

import argparse
import json
import sys
from datetime import date

from . import gsc


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="wtg-seo", description="Read-only SEO exports.")
    sub = parser.add_subparsers(dest="command", required=True)
    g = sub.add_parser("gsc", help="Google Search Console weekly export")
    g.add_argument("--format", choices=["json", "markdown"], default="markdown")
    g.add_argument("--start", type=date.fromisoformat, help="period start (YYYY-MM-DD)")
    g.add_argument("--end", type=date.fromisoformat, help="period end (YYYY-MM-DD)")
    g.add_argument("--min-impressions", type=int, default=100)
    g.add_argument("--max-ctr", type=float, default=0.02, help="fraction, 0.02 = 2%%")
    g.add_argument("--inspect-limit", type=int, default=50, help="URL Inspection sample size")
    return parser


def main(argv: list[str] | None = None, today: date | None = None) -> int:
    args = build_parser().parse_args(argv)
    if (args.start is None) != (args.end is None):
        print("error: pass both --start and --end, or neither", file=sys.stderr)
        return 2
    if args.start and args.end:
        start, end = args.start, args.end
        if end < start:
            print("error: --end is before --start", file=sys.stderr)
            return 2
    else:
        start, end = gsc.last_full_week(today or date.today())
    try:
        info = gsc.load_credentials_info()
        site = gsc.get_site_url()
        service = gsc.build_service(info)
        report = gsc.build_report(
            service,
            site,
            start,
            end,
            min_impressions=args.min_impressions,
            max_ctr=args.max_ctr,
            inspect_limit=args.inspect_limit,
        )
    except gsc.GscConfigError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    except Exception as exc:  # noqa: BLE001 - report type only, API errors may echo request data
        print(f"error: Search Console request failed ({type(exc).__name__})", file=sys.stderr)
        return 1
    if args.format == "json":
        print(json.dumps(report.to_dict(), indent=2, ensure_ascii=False))
    else:
        print(gsc.render_markdown(report), end="")
    return 0
