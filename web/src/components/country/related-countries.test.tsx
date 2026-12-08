import { describe, expect, it, vi } from "vitest";

import type { CountryData, RelatedCountry } from "@/lib/types";

const getCountry = vi.fn<(slug: string) => Promise<CountryData | null>>();

vi.mock("@/lib/api-client", () => ({
  getCountry: (slug: string) => getCountry(slug),
}));

const { recommendableRelated } = await import("./related-countries");

function card(slug: string): RelatedCountry {
  return { slug, name: slug, sub: "", score: 90 };
}

function payload(level: 1 | 2 | 3 | 4 | null): CountryData {
  return (level === null
    ? {}
    : { advisories: { combined: { level, label: "x" }, lastUpdated: "2026-12-06", sources: [] } }) as unknown as CountryData;
}

describe("recommendableRelated", () => {
  it("drops a neighbour the default safety limit vetoes, as the map paints it Avoid", async () => {
    getCountry.mockImplementation(async (slug) =>
      payload(slug === "myanmar" ? 4 : slug === "laos" ? 2 : null),
    );
    const kept = await recommendableRelated([card("laos"), card("myanmar"), card("unlisted")]);
    expect(kept.map((r) => r.slug)).toEqual(["laos", "unlisted"]);
  });

  it("keeps a neighbour whose payload cannot be read, as before", async () => {
    getCountry.mockImplementation(async () => {
      throw new Error("500");
    });
    const kept = await recommendableRelated([card("laos")]);
    expect(kept.map((r) => r.slug)).toEqual(["laos"]);
  });
});
