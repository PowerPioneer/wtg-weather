import { getCountry } from "./api-client";
import { routableCountries } from "./country-routes";
import { normaliseQuery } from "./country-search";
import { mapPool } from "./month-ranking";
import { regionHref } from "./regions";

/** One admin-1 region as the search page lists it. */
export type RegionRef = {
  name: string;
  /** URL segment under the country, from {@link regionHref}. */
  slug: string;
  countryName: string;
  countrySlug: string;
};

/**
 * Regions matching `query`, best first: exact name, then name prefix, then a
 * word inside the name starting with it. No substring tier, unlike countries —
 * across ~4,600 regions a three-letter substring matches hundreds of places
 * nobody meant. Ties keep the index order (country, then payload order).
 */
export function searchRegions(
  query: string,
  regions: readonly RegionRef[],
  limit = 20,
): RegionRef[] {
  const q = normaliseQuery(query);
  if (q.length < 3) return [];
  const scored: { region: RegionRef; score: number }[] = [];
  for (const region of regions) {
    const name = normaliseQuery(region.name);
    let score = 0;
    if (name === q) score = 3;
    else if (name.startsWith(q)) score = 2;
    else if (name.split(/[\s-]+/).some((w) => w.startsWith(q))) score = 1;
    if (score > 0) scored.push({ region, score });
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.region);
}

/**
 * The one region a query plainly means: the only match, or the only exact
 * name among several. "Bali" is one province; "Georgia" or "Punjab" is not.
 */
export function directRegionHit(
  query: string,
  matches: readonly RegionRef[],
): RegionRef | null {
  if (matches.length === 1) return matches[0]!;
  const q = normaliseQuery(query);
  const exact = matches.filter((r) => normaliseQuery(r.name) === q);
  return exact.length === 1 ? exact[0]! : null;
}

export function regionPath(region: RegionRef): string {
  return `/${region.countrySlug}/${region.slug}`;
}

const INDEX_TTL_MS = 60 * 60 * 1000;
let cached: { at: number; index: Promise<readonly RegionRef[]> } | null = null;

/**
 * Every routable region. Region slugs live only inside each country payload,
 * so this reads all of them — the same reads the sitemap makes, served from
 * `getCountry`'s data cache, so after the first build it is cache hits. Held
 * in memory for an hour so a search does not walk ~240 cache entries each
 * time. A payload that cannot be read only costs that country's regions.
 */
export function regionIndex(): Promise<readonly RegionRef[]> {
  const now = Date.now();
  if (cached && now - cached.at < INDEX_TTL_MS) return cached.index;
  const index = (async () => {
    const countries = await routableCountries();
    const lists = await mapPool(countries, 8, async (country) => {
      const data = await getCountry(country.slug).catch(() => null);
      return (data?.regions ?? []).map(
        (r): RegionRef => ({
          name: r.name,
          slug: regionHref(r),
          countryName: country.name,
          countrySlug: country.slug,
        }),
      );
    });
    return lists.flat();
  })();
  cached = { at: now, index };
  // A failed build must not be served for the next hour.
  index.catch(() => {
    if (cached?.index === index) cached = null;
  });
  return index;
}
