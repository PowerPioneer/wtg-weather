## Wat en waarom
<!-- 1-3 zinnen, link naar het Paperclip-issue -->

## Hoe getest
<!-- commando's en uitkomst; beta-URL als de wijziging zichtbaar is -->

## Risico
<!-- wat kan breken; security-notitie bij auth, betalingen of tile signing -->

## Deploy-notities
<!-- migraties, NO_CACHE=1, tile-rebuild, Caddy-reload; of "geen" -->

## Checklist (wat CI niet kan controleren)
CI (`repo-rules`) controleert al: commit-stijl, verboden paden, security-notitie, forward-only migraties,
`REBUILD_PLAN.md`, tests naast de bron en `localStorage`. De rest doe je zelf:

- [ ] Het getal van de score (0-100) wordt nergens getoond.
- [ ] SSR-pagina's werken zonder JavaScript.
- [ ] Er zit geen PII (e-mail, IP) in de logs.
- [ ] Nieuwe tile-properties: `test_tiles_content.py` en de tippecanoe-groottes zijn opnieuw gecontroleerd (of: n.v.t.).
