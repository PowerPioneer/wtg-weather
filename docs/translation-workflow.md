# Translation workflow

For Doug Judy (Content & Translation Lead). Plain language, no code needed.

**Status:** the groundwork is in place, but **no translation is live**. English is the only language. Spanish (`es`) and Simplified Chinese (`zh`) are the first candidates.

## 1. What can be translated

| Kind | Example | Where it lives | Who changes it |
|---|---|---|---|
| UI strings | buttons, menu items, footer links | `web/src/lib/i18n/messages/<locale>.json` (planned) | Translation + engineering review |
| SSR page copy | intro text, month descriptions on country pages | page templates, generated from data | Needs engineering: copy must be moved into message files first |
| Country data | country names, region names, activity names | pipeline / registry | Separate decision; not covered yet |

Planned structure: one JSON file per locale with the same keys as `en.json`. Only `en` will exist until strings are extracted. Missing keys fall back to English.

## 2. How the language is chosen

The **URL is the language**. English stays at the current addresses (no `/en/`). A future language gets a prefix, e.g. `/es/peru/april`. We do not detect browser language, redirect visitors, or store the choice in a cookie. We never use local storage; the privacy page promises this.

## 3. Proposing a new language

1. Open a task with: language, region/script (e.g. `zh-Hans`), why (search data, demand), who will translate and who will review.
2. Terry (CTO) and Joep decide. Adding a language means ongoing upkeep, so it needs an owner.
3. Engineering adds the locale to the config (still switched off).

## 4. Review steps

1. Translator delivers the message file.
2. A second native speaker reviews it (meaning, tone, length on a phone screen).
3. Check the glossary below.
4. Engineering checks that no layout breaks, then it is previewed on beta (`NEXT_PUBLIC_WTG_LANG_SWITCHER=1` shows the switcher).
5. Terry approves; engineering switches the language on (section 6).

## 5. Glossary rules

- The four score words **Perfect match / Good option / Acceptable / Avoid** need one agreed translation per language, decided before anything else is translated. Use the same word everywhere (badge, tooltip, map legend).
- **Never turn them into a number**, percentage or "x/100". The 0–100 score is internal only.
- Agree the short badge forms too (the compact labels used in tight spaces), not just the full phrases.
- "Avoid" is also a safety-advisory idea: keep it clear and not softer than the English.
- Keep units (°C/°F, mm/inches) following the visitor's unit choice, not the language.
- Brand name and data-source names (ECMWF ERA5) are not translated.

## 6. What engineering must do to switch a locale on

1. Set `enabled: true` for the locale in `web/src/lib/i18n/locales.ts`.
2. Routing: serve the prefixed routes (`/es/...`) while keeping `/[country]` safe (locale codes are reserved and checked against country slugs).
3. `<html lang>` follows the page locale; canonical URL is per language.
4. hreflang: use `hreflangAlternates` on pages (adds `x-default` to English).
5. Sitemap: add the localized URLs with alternates.
6. Static generation must stay intact: no cookies or headers in the root layout.
7. Lighthouse check on a localized page: LCP < 2.0 s, CLS < 0.05, TBT < 100 ms.
8. Confirm with JS disabled; update the privacy page if anything stored changes.
