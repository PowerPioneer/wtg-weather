import {
  LOCALES,
  allLocales,
  enabledLocales,
  localizedPath,
  type Locale,
} from "@/lib/i18n/locales";


/**
 * Footer language switcher. Server Component, plain `<a>` links: works with JS
 * disabled and adds no client code. The URL is the language preference.
 *
 * Renders nothing with fewer than two enabled locales, unless
 * `NEXT_PUBLIC_WTG_LANG_SWITCHER=1` (beta), in which case disabled locales
 * show as non-link "(coming soon)" text.
 */
export function LanguageSwitcher({
  current = "en",
  path = "/",
  showAll = process.env.NEXT_PUBLIC_WTG_LANG_SWITCHER === "1",
}: {
  current?: Locale;
  path?: string;
  /** Beta override; defaults to the env flag. */
  showAll?: boolean;
}) {
  const enabled = enabledLocales();
  if (enabled.length < 2 && !showAll) return null;

  const items = showAll ? allLocales() : enabled;

  return (
    <nav aria-label="Language">
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {items.map((l) => (
          <li key={l.code}>
            {l.enabled ? (
              <a
                href={localizedPath(path, l.code)}
                lang={l.bcp47}
                hrefLang={l.bcp47}
                aria-current={l.code === current ? "true" : undefined}
                className={
                  l.code === current
                    ? "font-medium text-text"
                    : "hover:text-text focus-visible:text-text"
                }
              >
                {l.nativeLabel}
              </a>
            ) : (
              <span lang={LOCALES[l.code].bcp47}>
                {l.nativeLabel} (coming soon)
              </span>
            )}
          </li>
        ))}
      </ul>
    </nav>
  );
}
