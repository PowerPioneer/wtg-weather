# tools/seo — `wtg_seo`

Read-only Search Console export. Own uv project and lockfile; do not import it from `api/` or `pipeline/`.

- Scope is `webmasters.readonly` only. Never add a write scope.
- Never log, print or write the credential (`GSC_SERVICE_ACCOUNT_JSON`) or full API responses. Do not chain
  exceptions that may quote credential text.
- Tests mock the Google client; never call Google from tests.
- Check: `uv run --directory tools/seo ruff check && uv run --directory tools/seo pytest -q`
