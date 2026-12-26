/**
 * Locale config. Infrastructure only: no translation ships yet, so `en` is the
 * only enabled locale and every current URL is unchanged.
 *
 * The URL is the language preference (no localStorage, no cookie, no
 * Accept-Language redirect). English stays unprefixed; a locale gets its
 * prefix only when its translation ships.
 */

export type Locale = "en" | "es" | "zh";

export type LocaleConfig = {
  code: Locale;
  bcp47: string;
  nativeLabel: string;
  /** "" for the default locale, otherwise "/xx". */
  pathPrefix: string;
  enabled: boolean;
};

export const LOCALES: Record<Locale, LocaleConfig> = {
  en: { code: "en", bcp47: "en", nativeLabel: "English", pathPrefix: "", enabled: true },
  es: { code: "es", bcp47: "es", nativeLabel: "Español", pathPrefix: "/es", enabled: false },
  zh: { code: "zh", bcp47: "zh-Hans", nativeLabel: "简体中文", pathPrefix: "/zh", enabled: false },
};

export const DEFAULT_LOCALE: Locale = "en";

/** Every locale in declaration order, enabled or not. */
export function allLocales(): LocaleConfig[] {
  return Object.values(LOCALES);
}

export function enabledLocales(): LocaleConfig[] {
  return allLocales().filter((l) => l.enabled);
}

/**
 * First path segments that must never be a country slug, because `/[country]`
 * is a top-level dynamic segment and `/es` would route into it.
 */
export const RESERVED_LOCALE_SEGMENTS: readonly string[] = allLocales()
  .map((l) => l.pathPrefix.replace(/^\//, ""))
  .filter((s) => s !== "");

/**
 * Prefix `path` for `locale`. `path` may carry a query string and/or fragment,
 * which are preserved. The default locale returns the path unchanged.
 */
export function localizedPath(path: string, locale: Locale): string {
  const prefix = LOCALES[locale].pathPrefix;
  if (prefix === "") return path;
  const m = /^([^?#]*)(.*)$/.exec(path);
  const pathname = m?.[1] ?? "";
  const rest = m?.[2] ?? "";
  const clean = pathname.replace(/^\/+/, "").replace(/\/+$/, "");
  return `${prefix}${clean ? `/${clean}` : ""}${rest}`;
}
