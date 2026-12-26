import { SITE_URL } from "@/lib/env";
import {
  DEFAULT_LOCALE,
  LOCALES,
  enabledLocales,
  localizedPath,
  type LocaleConfig,
} from "./locales";

/**
 * `alternates.languages` for Next metadata, from enabled locales only, plus
 * `x-default` pointing at English. Not wired into any page yet.
 */
export function hreflangAlternates(
  path: string,
  enabled: readonly LocaleConfig[] = enabledLocales(),
  siteUrl: string = SITE_URL,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const l of enabled) {
    out[l.bcp47] = `${siteUrl}${localizedPath(path, l.code)}`;
  }
  out["x-default"] = `${siteUrl}${localizedPath(path, LOCALES[DEFAULT_LOCALE].code)}`;
  return out;
}
