# wtg-seo — read-only Google Search Console export

Standalone uv project (kept out of `api/` so Google libraries stay out of the runtime image).
Used by the weekly SEO report to get Search Console data as Markdown or JSON.

## Setup

1. In Google Cloud, create a project (or reuse one), enable the **Search Console API**, and create a
   **service account**. Create a JSON key for it.
2. In Search Console → *Settings* → *Users and permissions*, add the service account's email
   (`...@...iam.gserviceaccount.com`) as a **Restricted** user on the property. Restricted is enough
   for everything here.
3. Set the environment (see `.env.example`; never commit values):

   | Variable | Value |
   |---|---|
   | `GSC_SERVICE_ACCOUNT_JSON` | the key as a JSON string, **or** a path to the key file |
   | `GSC_SITE_URL` | `sc-domain:example.com` (domain property) or `https://www.example.com/` (URL-prefix property, trailing slash) |

The client requests only `https://www.googleapis.com/auth/webmasters.readonly`. The credential is never
logged, printed or written; errors only show the variable name or the exception type.

## Usage

```bash
uv run --directory tools/seo wtg-seo gsc --format markdown   # drops into report section 2
uv run --directory tools/seo wtg-seo gsc --format json
uv run --directory tools/seo wtg-seo gsc --start 2026-12-07 --end 2026-12-13 --inspect-limit 20
uv run --directory tools/seo wtg-seo gsc --min-impressions 200 --max-ctr 0.015
```

Default period: the last full Monday–Sunday week, compared with the week before. Output: totals
(clicks, impressions, CTR, average position) with week-over-week delta, top 10 rising and falling
queries by click delta, low-CTR pages (default ≥100 impressions and CTR < 2%) and indexing signals.

Exit codes: `0` ok, `1` API request failed, `2` configuration or argument error.

## Limitations

- **Data lag**: Search Console data is ~2–3 days behind. The default week ends on Sunday, so run the
  report on Tuesday or later; running on Monday can show incomplete numbers for Sunday. Only
  finalized data is requested (`dataState=final`).
- **Indexing**: the API has **no Page indexing (coverage) report**. "Indexing" here is the sitemap
  status (`sitemaps.list`: errors, warnings, last downloaded) plus the URL Inspection API on a bounded
  sample (`--inspect-limit`, default 50; the quota is 2,000/day per property). The sample is the top
  pages by clicks in the period, so unindexed pages that get no traffic are not covered. Non-PASS
  verdicts are listed with their coverage state.
- Search Analytics queries return at most 25,000 rows per dimension; anonymized queries are omitted by Google.

## Development

```bash
uv sync
uv run ruff check
uv run pytest -q
```

All Google API calls are mocked in tests; CI makes no live calls.
