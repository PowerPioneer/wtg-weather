/**
 * A region's month score has to be the same rule the pipeline bakes into
 * `scores` and the map paints — days and nights — or the region page and the
 * region table on the country page tell a reader two different things.
 */

import { describe, expect, it } from "vitest";

import { findCountryData } from "./mock-data";
import { regionMonthRank, regionMonthScore } from "./regions";
import { BUCKET_SCORES, DEFAULT_PREFERENCES } from "./scoring";
import type { Monthly, RegionRow } from "./types";

const COUNTRY = findCountryData("peru")!;
const twelve = (v: number) => Array.from({ length: 12 }, () => v) as unknown as Monthly;

/** Bonaire: dry and sunny, warm days — and nights near 26 °C. */
const BONAIRE: RegionRow = {
  name: "Bonaire",
  score: 60,
  tl: twelve(28),
  tn: twelve(26),
  rl: twelve(1),
  sl: twelve(9),
};

describe("regionMonthScore", () => {
  it("judges the nights, as the pipeline and the map do", () => {
    // Days in range, nights 28 °C against the 24 °C default ceiling plus its
    // 3 °C buffer: a hard miss on temperature, so "Acceptable", not "Perfect
    // match" — the days alone would have made it one.
    expect(regionMonthScore(COUNTRY, { ...BONAIRE, tn: twelve(28) }, 0)).toBe(BUCKET_SCORES[1]);
  });

  it("lets Caribbean nights fall in the buffer rather than miss", () => {
    // 26 °C sits between the 24 °C ceiling and 27 °C: "Good option". At the
    // old 22 °C ceiling it was a hard miss, which rated every Caribbean island
    // "Acceptable" all year — the reason the default moved (#26).
    expect(regionMonthScore(COUNTRY, BONAIRE, 0)).toBe(BUCKET_SCORES[2]);
  });

  it("gives the same place a perfect match when its nights are mild", () => {
    expect(regionMonthScore(COUNTRY, { ...BONAIRE, tn: twelve(20) }, 0)).toBe(BUCKET_SCORES[3]);
  });

  it("falls back to the pipeline's scores for a bundle without night lows", () => {
    const legacy: RegionRow = { ...BONAIRE, tn: undefined, scores: twelve(60) };
    expect(regionMonthScore(COUNTRY, legacy, 4)).toBe(60);
  });

  it("still rescores a legacy bundle for a traveller's own preferences", () => {
    const legacy: RegionRow = { ...BONAIRE, tn: undefined, scores: twelve(25) };
    const prefs = { ...DEFAULT_PREFERENCES, dayMax: 32 };
    expect(regionMonthScore(COUNTRY, legacy, 4, prefs)).toBe(BUCKET_SCORES[3]);
  });
});

describe("the safety veto on a region's verdicts", () => {
  const region = COUNTRY.regions[0]!;
  const advisories = (level: 1 | 2 | 3 | 4) => ({
    combined: { level, label: "x" },
    lastUpdated: "2026-12-06",
    sources: [],
  });

  it("reads Avoid when the country is above the default limit", () => {
    const vetoed = { ...COUNTRY, advisories: advisories(4) };
    for (let i = 0; i < 12; i++) {
      expect(regionMonthScore(vetoed, region, i)).toBe(BUCKET_SCORES[0]);
    }
  });

  it("reads Avoid when only the region carries a level-4 carve-out", () => {
    const country = { ...COUNTRY, advisories: advisories(2) };
    const carved: RegionRow = { ...region, advisory: { level: 4, label: "Do not travel", code: "XX-01" } };
    expect(regionMonthScore(country, carved, 0)).toBe(BUCKET_SCORES[0]);
    expect(regionMonthScore(country, region, 0)).toBe(regionMonthScore(COUNTRY, region, 0));
  });

  it("still ranks a vetoed region's months by their weather", () => {
    const vetoed = { ...COUNTRY, advisories: advisories(4) };
    for (let i = 0; i < 12; i++) {
      expect(regionMonthRank(vetoed, region, i)).toBe(regionMonthRank(COUNTRY, region, i));
    }
  });
});
