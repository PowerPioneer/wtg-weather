import { describe, expect, it } from "vitest";

import { directRegionHit, regionPath, searchRegions, type RegionRef } from "./region-search";

const r = (name: string, countryName: string): RegionRef => ({
  name,
  slug: name.toLowerCase().replace(/[^a-z]+/g, "-"),
  countryName,
  countrySlug: countryName.toLowerCase().replace(/[^a-z]+/g, "-"),
});

const REGIONS = [
  r("Bali", "Indonesia"),
  r("Georgia", "United States"),
  r("Punjab", "India"),
  r("Punjab", "Pakistan"),
  r("Nusa Tenggara Barat", "Indonesia"),
  r("Baden-Württemberg", "Germany"),
  r("Tuscany", "Italy"),
];

describe("searchRegions", () => {
  it("finds a region by its name, ignoring accents", () => {
    expect(searchRegions("bali", REGIONS)[0]?.name).toBe("Bali");
    expect(searchRegions("wurttemberg", REGIONS)[0]?.name).toBe("Baden-Württemberg");
  });

  it("ranks exact, then prefix, then word prefix", () => {
    const names = searchRegions("tusc", [r("Upper Tusc", "X"), r("Tuscany", "Italy")]).map(
      (x) => x.name,
    );
    expect(names).toEqual(["Tuscany", "Upper Tusc"]);
  });

  it("does not match inside a word", () => {
    expect(searchRegions("ali", REGIONS)).toEqual([]);
  });

  it("needs three letters", () => {
    expect(searchRegions("ba", REGIONS)).toEqual([]);
  });
});

describe("directRegionHit", () => {
  it("goes straight to a single region", () => {
    const hit = directRegionHit("Bali", searchRegions("Bali", REGIONS));
    expect(hit && regionPath(hit)).toBe("/indonesia/bali");
  });

  it("lists a name two countries share", () => {
    expect(directRegionHit("Punjab", searchRegions("Punjab", REGIONS))).toBeNull();
  });
});
