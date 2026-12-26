import { describe, expect, it } from "vitest";

import { hreflangAlternates } from "./hreflang";
import { LOCALES } from "./locales";

const SITE = "https://example.test";

describe("hreflangAlternates", () => {
  it("outputs only en and x-default while only English is enabled", () => {
    expect(hreflangAlternates("/peru", undefined, SITE)).toEqual({
      en: `${SITE}/peru`,
      "x-default": `${SITE}/peru`,
    });
  });

  it("adds enabled locales with prefixed URLs, x-default stays English", () => {
    const enabled = [LOCALES.en, { ...LOCALES.es, enabled: true }, { ...LOCALES.zh, enabled: true }];
    expect(hreflangAlternates("/peru/april", enabled, SITE)).toEqual({
      en: `${SITE}/peru/april`,
      es: `${SITE}/es/peru/april`,
      "zh-Hans": `${SITE}/zh/peru/april`,
      "x-default": `${SITE}/peru/april`,
    });
  });

  it("never lists a disabled locale", () => {
    expect(Object.keys(hreflangAlternates("/", undefined, SITE))).not.toContain("es");
  });
});
