import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CountryRef } from "@/lib/countries";
import { MONTH_SLUGS } from "@/lib/months";
import type { CountryData, RelatedCountry } from "@/lib/types";

const getCountryIndex = vi.fn<() => Promise<readonly CountryRef[]>>();
const getCountry = vi.fn<(slug: string) => Promise<CountryData | null>>();

vi.mock("@/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-client")>()),
  getCountryIndex: () => getCountryIndex(),
  getCountry: (slug: string) => getCountry(slug),
}));

const { RelatedLinks, buildRelatedLinks, POPULAR_DESTINATIONS } = await import("./related-links");
const sitemap = (await import("@/app/sitemap")).default;

const SLUGS = ["peru", "chile", "bolivia", "ecuador", "colombia", "argentina", "brazil", "uruguay", "japan", "italy", "greece", "thailand"];

function country(slug: string): CountryData {
  return {
    slug,
    name: slug[0].toUpperCase() + slug.slice(1),
    regions: [],
    bestMonths: [
      { month: "April", score: 90, note: "" },
      { month: "May", score: 80, note: "" },
      { month: "Sept", score: 70, note: "" }, // not a month slug: must be skipped
    ],
  } as unknown as CountryData;
}

const related: RelatedCountry[] = ["chile", "bolivia", "ecuador", "colombia", "argentina", "brazil", "uruguay", "atlantis", "peru"].map(
  (slug) => ({ slug, name: slug, sub: "", score: 97 }),
);

beforeEach(() => {
  getCountryIndex.mockResolvedValue(SLUGS.map((slug) => ({ slug, name: slug, iso2: "XX", region: "T" })));
  getCountry.mockResolvedValue({ regions: [] } as unknown as CountryData);
});

describe("buildRelatedLinks", () => {
  const published = new Set(SLUGS);

  it("keeps 3-6 published neighbours, never the page's own country or an unpublished one", () => {
    const m = buildRelatedLinks({ country: country("peru"), related, published });
    expect(m.countries.length).toBeLessThanOrEqual(6);
    expect(m.countries.map((c) => c.href)).not.toContain("/peru");
    expect(m.countries.map((c) => c.href)).not.toContain("/atlantis");
    expect(m.countries[0].href).toBe("/chile");
  });

  it("on a month page lists previous, next, then the best months, without the current one", () => {
    const m = buildRelatedLinks({ country: country("peru"), month: "april", related, published });
    expect(m.months.map((x) => x.href)).toEqual(["/peru/march", "/peru/may"]);
    const m2 = buildRelatedLinks({ country: country("peru"), month: "july", related, published });
    expect(m2.months.map((x) => x.href)).toEqual(["/peru/june", "/peru/august", "/peru/april", "/peru/may"]);
  });

  it("on the country page leads with the best months", () => {
    const m = buildRelatedLinks({ country: country("peru"), related, published });
    expect(m.months.slice(0, 2).map((x) => x.href)).toEqual(["/peru/april", "/peru/may"]);
  });

  it("prefills /compare with this country, and the month when there is one", () => {
    expect(buildRelatedLinks({ country: country("peru"), related, published }).compare.href).toBe("/compare?a=peru");
    expect(buildRelatedLinks({ country: country("peru"), month: "may", related, published }).compare.href).toBe(
      "/compare?a=peru&month=may",
    );
  });

  it("offers 3-4 popular destinations, dropping unpublished ones", () => {
    expect(POPULAR_DESTINATIONS.length).toBeGreaterThanOrEqual(3);
    const m = buildRelatedLinks({ country: country("peru"), related, published });
    expect(m.popular).toHaveLength(4);
    const some = buildRelatedLinks({ country: country("peru"), related, published: new Set(["japan"]) });
    expect(some.popular.map((p) => p.href)).toEqual(["/japan"]);
  });

  it("only links to pages the sitemap lists (no 404s)", async () => {
    const BASE = "https://v2.wheretogoforgreatweather.com";
    const listed = new Set((await sitemap()).map((e) => e.url.replace(BASE, "")));
    const pub = new Set(SLUGS);
    for (const month of [undefined, ...MONTH_SLUGS]) {
      const m = buildRelatedLinks({ country: country("peru"), month, related, published: pub });
      const hrefs = [...m.countries, ...m.months, ...m.popular].map((l) => l.href);
      expect(hrefs.length).toBeGreaterThan(0);
      for (const href of hrefs) expect(listed, href).toContain(href);
      // /compare is a fixed route outside the sitemap; its country must still be published.
      expect(new URL(m.compare.href, "http://x").searchParams.get("a")).toBe("peru");
    }
  });
});

describe("RelatedLinks", () => {
  it("renders plain anchors and never a number or score", () => {
    const { container } = render(
      <RelatedLinks country={country("peru")} month="april" related={related} published={new Set(SLUGS)} />,
    );
    const links = container.querySelectorAll("a[href]");
    expect(links.length).toBeGreaterThan(8);
    expect(container.querySelector("[title]")).toBeNull();
    expect(container.textContent).not.toMatch(/\d/);
    expect(screen.getByRole("navigation", { name: "Related pages" })).toBeTruthy();
  });
});
