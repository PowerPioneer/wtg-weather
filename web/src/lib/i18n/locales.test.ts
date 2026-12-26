import { describe, expect, it } from "vitest";

import { COUNTRIES } from "@/lib/countries";
import {
  DEFAULT_LOCALE,
  LOCALES,
  RESERVED_LOCALE_SEGMENTS,
  allLocales,
  enabledLocales,
  localizedPath,
  negotiateLocale,
} from "./locales";

describe("locale config", () => {
  it("enables only English", () => {
    expect(DEFAULT_LOCALE).toBe("en");
    expect(enabledLocales().map((l) => l.code)).toEqual(["en"]);
  });

  it("reserves the prefixes of es and zh, not English", () => {
    expect([...RESERVED_LOCALE_SEGMENTS].sort()).toEqual(["es", "zh"]);
  });

  it("uses the agreed BCP 47 tags", () => {
    expect(LOCALES.zh.bcp47).toBe("zh-Hans");
    expect(LOCALES.es.bcp47).toBe("es");
  });

  it("collides with no country slug", () => {
    const slugs = new Set(COUNTRIES.map((c) => c.slug));
    for (const l of allLocales()) {
      expect(slugs.has(l.code)).toBe(false);
    }
    for (const seg of RESERVED_LOCALE_SEGMENTS) {
      expect(slugs.has(seg)).toBe(false);
    }
  });
});

describe("localizedPath", () => {
  it("leaves English unchanged", () => {
    expect(localizedPath("/", "en")).toBe("/");
    expect(localizedPath("/peru/april", "en")).toBe("/peru/april");
    expect(localizedPath("/map?unit=f#x", "en")).toBe("/map?unit=f#x");
  });

  it("prefixes other locales", () => {
    expect(localizedPath("/peru/april", "es")).toBe("/es/peru/april");
    expect(localizedPath("/peru", "zh")).toBe("/zh/peru");
  });

  it("maps the root to the bare prefix", () => {
    expect(localizedPath("/", "es")).toBe("/es");
  });

  it("never produces double slashes", () => {
    expect(localizedPath("//peru//", "es")).toBe("/es/peru");
    expect(localizedPath("peru", "es")).toBe("/es/peru");
    expect(localizedPath("/peru", "es")).not.toMatch(/\/\//);
  });

  it("preserves query strings and fragments", () => {
    expect(localizedPath("/peru?unit=f", "es")).toBe("/es/peru?unit=f");
    expect(localizedPath("/?a=1&b=2", "es")).toBe("/es?a=1&b=2");
    expect(localizedPath("/terms#data", "zh")).toBe("/zh/terms#data");
  });
});

describe("negotiateLocale", () => {
  const all = allLocales();
  it("falls back to English when only English is enabled", () => {
    expect(negotiateLocale("es,zh;q=0.8")).toBe("en");
  });
  it("picks the highest-weighted enabled locale", () => {
    expect(negotiateLocale("zh-CN,es;q=0.9,en;q=0.5", all)).toBe("zh");
    expect(negotiateLocale("en;q=0.4,es;q=0.9", all)).toBe("es");
  });
  it("handles empty and wildcard input", () => {
    expect(negotiateLocale(null, all)).toBe("en");
    expect(negotiateLocale("*", all)).toBe("en");
    expect(negotiateLocale("es;q=0", all)).toBe("en");
  });
});
