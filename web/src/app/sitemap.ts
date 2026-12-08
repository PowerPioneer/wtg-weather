import type { MetadataRoute } from "next";

import { getCountry } from "@/lib/api-client";
import { routableCountries } from "@/lib/country-routes";
import { SITE_URL } from "@/lib/env";
import { mapPool } from "@/lib/month-ranking";
import { MONTH_SLUGS } from "@/lib/months";
import { regionHref } from "@/lib/regions";

type Entry = MetadataRoute.Sitemap[number];

/**
 * Sitemap covering the SEO surface area: static marketing pages, the twelve
 * month-first landing pages, every country, every (country × month)
 * combination, and every admin-1 region page (~4,600). The region × month
 * pages (~55,000) are deliberately not listed yet — the owner's call
 * (2026-12-08), to see how the region pages index before spending crawl budget
 * on twelve times as many. Trip pages are per-user and never listed.
 *
 * The legal set (`/privacy`, `/terms`, `/refunds`, `/contact`) is deliberately
 * absent: it is linked from the footer of every page, so crawlers reach it
 * regardless, and it is not content anyone should be sent to from search.
 */

/**
 * Built per request, unlike the pages it lists.
 *
 * A prerendered sitemap is generated inside `docker build`, where the API is
 * not reachable and `routableCountries()` correctly returns nothing — so the
 * image shipped a sitemap listing three marketing URLs and no countries at
 * all. The pages themselves are fine, because they render on demand against a
 * live API; only this route bakes its whole content at build time, which makes
 * it the one route that must not.
 *
 * The cost is near zero: the underlying `/v1/countries` fetch carries its own
 * one-hour cache, so a request here assembles ~3,000 strings from a cached
 * list. Crawlers ask for it a few times a day.
 */
export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const now = new Date();
  const urls: Entry[] = [
    { url: `${SITE_URL}/`, lastModified: now, changeFrequency: "weekly", priority: 1 },
    { url: `${SITE_URL}/map`, lastModified: now, changeFrequency: "weekly", priority: 0.9 },
    {
      url: `${SITE_URL}/pricing`,
      lastModified: now,
      changeFrequency: "monthly",
      priority: 0.7,
    },
    // The index every country page is one click from. Unlike the month-first
    // pages below it renders with nothing published (it says so), so it is
    // not gated on `countries.length`.
    {
      url: `${SITE_URL}/countries`,
      lastModified: now,
      changeFrequency: "monthly",
      priority: 0.8,
    },
  ];

  const countries = await routableCountries();

  // The month-first landing pages, gated on the same condition as the country
  // pages below: each one ranks the published index, so with nothing published
  // there is nothing for them to list and they raise rather than render an
  // empty ranking. Listing a URL that errors is worse than omitting it.
  if (countries.length > 0) {
    for (const month of MONTH_SLUGS) {
      urls.push({
        url: `${SITE_URL}/best-weather-in/${month}`,
        lastModified: now,
        changeFrequency: "monthly",
        // Above an individual country-month: these are the entry points for
        // the "where should I go in April" query, and every country-month page
        // is one click below them.
        priority: 0.7,
      });
    }
  }

  // Only countries the data path can actually answer for — a sitemap full of
  // 404s is worse than a short one.
  for (const country of countries) {
    urls.push({
      url: `${SITE_URL}/${country.slug}`,
      lastModified: now,
      changeFrequency: "monthly",
      priority: 0.8,
    });
    for (const month of MONTH_SLUGS) {
      urls.push({
        url: `${SITE_URL}/${country.slug}/${month}`,
        lastModified: now,
        changeFrequency: "monthly",
        priority: 0.6,
      });
    }
  }

  // Region pages. Their slugs live only in each country's payload, so this
  // reads every one — cached by `getCountry`'s own revalidation, so a warm
  // request is ~237 cache hits, and the pool keeps a cold one from firing them
  // at the API all at once. A payload that cannot be read only costs that
  // country's regions, never the sitemap.
  const regionLists = await mapPool(countries, 8, async (country) => {
    const data = await getCountry(country.slug).catch(() => null);
    return (data?.regions ?? []).map((r) => `${SITE_URL}/${country.slug}/${regionHref(r)}`);
  });
  for (const url of new Set(regionLists.flat())) {
    urls.push({ url, lastModified: now, changeFrequency: "monthly", priority: 0.5 });
  }

  return urls;
}
