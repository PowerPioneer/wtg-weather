import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { CreateAlertButton } from "@/components/alerts/create-alert-button";
import {
  ClimateChart,
  type ClimateChartKind,
  type MonthDatum,
} from "@/components/charts";
import {
  ActivitiesSection,
  ClimateGrid,
  MonthHero,
  MonthPager,
  MonthStats,
  PlanCta,
  RegionMonthTable,
  RelatedCountries,
  RelatedLinks,
  recommendableRelated,
  RegionAdvisoryNotice,
  SafetySection,
} from "@/components/country";
import { FavouriteButton } from "@/components/favourite/favourite-button";
import { PageFooter, PageHeader } from "@/components/layout";
import { ScoreBadge } from "@/components/match";
import {
  RainfallMonthly,
  Temperature,
  TemperatureDelta,
  TemperatureRange,
  UnitText,
} from "@/components/units";
import { SaveTripButton } from "@/components/trip";
import { getCountry } from "@/lib/api-client";
import { routableCountries } from "@/lib/country-routes";
import {
  countryFailsSafetyLimit,
  estimateMonthScore,
  monthRank,
  safetyVetoSentence,
} from "@/lib/country-derive";
import {
  MONTH_NAMES,
  MONTH_SHORT,
  MONTH_SLUGS,
  isMonthSlug,
  monthIndex,
  rainDayToMonth,
  type MonthSlug,
} from "@/lib/months";
import { DEFAULT_PREFERENCES, scoreLabel } from "@/lib/scoring";
import {
  estimateRegionMonthScore,
  findRegion,
  regionBestMonthIndices,
  regionHref,
  regionTempRange,
} from "@/lib/regions";
import {
  monthJsonLd,
  monthMetadata,
  regionJsonLd,
  regionMetadata,
} from "@/lib/seo";
import type { CountryData, RegionRow, RelatedCountry } from "@/lib/types";

/**
 * Second-level country route. Next.js App Router cannot have two dynamic
 * siblings (`[month]` + `[region]`) under `[country]`, so we collapse them
 * into one `[slug]` segment and dispatch internally. Months take priority
 * over regions on slug collision — the month set is closed and canonical.
 */

export const revalidate = 2592000;

/**
 * Regions are rendered on demand, months are not.
 *
 * `[country] × MONTH_SLUGS` is ~2,800 pages and they are the SEO surface the
 * plan asks for, so they are built up front. Regions are a different order of
 * magnitude: the 1:10m admin-1 layer carries ~4,600 units, and pre-rendering
 * each one here — never mind `[month]` below, which multiplies it by twelve —
 * turns a build into an hour of work for pages that are a long tail by
 * definition. `dynamicParams` therefore stays on: an unknown slug still 404s,
 * it just does so at request time via `notFound()` rather than as a page baked
 * into the build. Once rendered, `revalidate` caches it like any other.
 */
export const dynamicParams = true;

export async function generateStaticParams() {
  const seen = new Set<string>();
  const out: { country: string; slug: string }[] = [];
  const push = (country: string, slug: string) => {
    const key = `${country}/${slug}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ country, slug });
  };
  for (const c of await routableCountries()) {
    for (const m of MONTH_SLUGS) push(c.slug, m);
  }
  return out;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ country: string; slug: string }>;
}): Promise<Metadata> {
  const { country, slug } = await params;
  const data = await getCountry(country);
  if (!data) return { title: "Country not found" };

  if (isMonthSlug(slug)) {
    const idx = monthIndex(slug);
    return monthMetadata({
      country: data,
      month: slug,
      monthName: MONTH_NAMES[slug],
      monthIdx: idx,
      verdict: "",
      narrative: "",
      score: estimateMonthScore(data, idx),
      rank: monthRank(data, idx),
    });
  }
  const region = findRegion(data, slug);
  if (region) return regionMetadata(data, region);
  return { title: "Not found" };
}

export default async function CountrySlugPage({
  params,
}: {
  params: Promise<{ country: string; slug: string }>;
}) {
  const { country, slug } = await params;
  const data = await getCountry(country);
  if (!data) notFound();

  if (isMonthSlug(slug)) {
    const related = await recommendableRelated(data.related);
    const published = new Set((await routableCountries()).map((c) => c.slug));
    return <MonthView country={data} month={slug} related={related} published={published} />;
  }
  const region = findRegion(data, slug);
  if (region) return <RegionView country={data} region={region} />;
  notFound();
}

// ─── Month view ──────────────────────────────────────────────────────

function MonthView({
  country,
  month,
  related,
  published,
}: {
  country: CountryData;
  month: MonthSlug;
  related: readonly RelatedCountry[];
  published: ReadonlySet<string>;
}) {
  const idx = monthIndex(month);
  const monthName = MONTH_NAMES[month];
  const short = MONTH_SHORT[month];
  const score = estimateMonthScore(country, idx);
  const rank = monthRank(country, idx);
  const note = country.monthNotes[short] ?? "";
  const verdict = note;
  const narrative = buildMonthNarrative({
    countryName: country.name,
    monthName,
    rank,
    note,
    vetoLevel: countryFailsSafetyLimit(country)
      ? (country.advisories?.combined.level ?? null)
      : null,
  });

  const detail = {
    country,
    month,
    monthName,
    monthIdx: idx,
    verdict,
    narrative,
    score,
    rank,
  };

  return (
    <>
      <PageHeader />
      <main className="flex-1">
        <RelatedLinks country={country} month={month} related={related} published={published} />
        <MonthHero
          country={country}
          month={month}
          score={score}
          verdict={verdict}
          // The narrative is assembled from the pipeline's month note, so it
          // carries that note's measurements; `MonthHero` renders the verdict
          // through `UnitText` itself but takes the narrative as a node.
          narrative={<UnitText>{narrative}</UnitText>}
        />
        <MonthStats country={country} monthIdx={idx} />
        {/*
          Save the page you are on as a trip: this country, this month, the
          default preferences. A signed-out visitor gets a sign-in link, and
          with JS off nothing renders here — the page is an SEO surface and
          must stand up without it.
        */}
        <div className="mx-auto flex w-full max-w-[1280px] flex-wrap items-start gap-3 px-6 pb-2 md:px-12">
          <SaveTripButton
            countryIso2={country.iso2}
            placeName={country.name}
            month={idx + 1}
            monthSlug={month}
            monthName={monthName}
            preferences={DEFAULT_PREFERENCES}
          />
          <CreateAlertButton
            countryIso2={country.iso2}
            placeName={country.name}
            month={idx + 1}
            monthName={monthName}
            preferences={DEFAULT_PREFERENCES}
          />
          {/* A plain link, so it is in the static HTML; /compare does the gating. */}
          <Link
            href={`/compare?a=${country.slug}&month=${month}`}
            className="rounded-md border border-border px-3 py-1.5 text-[13px] text-text hover:bg-surface-2"
          >
            Compare with another destination
          </Link>
        </div>
        <ActivitiesSection country={country} monthIdx={idx} monthName={monthName} />
        <RegionMonthTable country={country} currentMonthIdx={idx} />
        <SafetySection advisories={country.advisories} countryName={country.name} />
        <ClimateGrid country={country} />
        <MonthPager country={country} month={month} />
        <RelatedCountries country={country} related={related} />
        <PlanCta
          headline={`Plan a ${monthName} trip to ${country.name}.`}
          primaryHref={`/map?country=${country.slug}&month=${idx + 1}`}
        />
      </main>
      <PageFooter />

      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: monthJsonLd(detail) }}
      />
    </>
  );
}

function buildMonthNarrative({
  countryName,
  monthName,
  rank,
  note,
  vetoLevel,
}: {
  countryName: string;
  monthName: string;
  rank: number;
  note: string;
  /** The advisory level when the safety veto decided the verdict. */
  vetoLevel: number | null;
}): string {
  if (vetoLevel !== null) {
    // "One of the strongest months to visit" over a "Do not travel" panel is
    // the contradiction this replaces; the weather note still follows.
    return `${safetyVetoSentence(countryName, vetoLevel)} ${note}`;
  }
  const rankPhrase =
    rank <= 3
      ? `one of the strongest months to visit ${countryName}`
      : rank <= 6
        ? `a solid shoulder-season month in ${countryName}`
        : rank <= 9
          ? `a mixed month for ${countryName} — worth planning around specific regions`
          : `a challenging month for ${countryName} overall; regional choices matter most`;
  return `${monthName} is ${rankPhrase}. ${note} Use the regional grid below to find where this month works best — national averages hide the swings between coast, highlands, and inland.`;
}

// ─── Region view ─────────────────────────────────────────────────────

function RegionView({
  country,
  region,
}: {
  country: CountryData;
  region: RegionRow;
}) {
  const range = regionTempRange(region);
  const best = regionBestMonthIndices(country, region, 3);
  const bestLabel = best.map((i) => MONTH_SHORT[MONTH_SLUGS[i]]).join(" · ");
  const countryTempMean =
    country.climate.t.reduce((s, v) => s + v, 0) / country.climate.t.length;
  const regionTempMean = region.tl.reduce((s, v) => s + v, 0) / region.tl.length;
  const delta = regionTempMean - countryTempMean;

  return (
    <>
      <PageHeader />
      <main className="flex-1">
        <div className="mx-auto w-full max-w-[1280px] px-6 pt-6 md:px-12">
          <nav className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px] text-text-muted">
            <Link href="/" className="hover:text-text">
              Home
            </Link>
            <span aria-hidden="true">·</span>
            <Link href={`/${country.slug}`} className="hover:text-text">
              {country.name}
            </Link>
            <span aria-hidden="true">·</span>
            <span className="text-text">{region.name}</span>
          </nav>
        </div>

        <RegionHero
          country={country}
          region={region}
          range={range}
          bestLabel={bestLabel}
          delta={delta}
        />

        <RegionAdvisoryNotice region={region} countryName={country.name} />

        <RegionClimate country={country} region={region} />

        <ActivitiesSection
          country={country}
          only={region.activities ?? []}
          heading={`Things to do in ${region.name}`}
        />
        <MonthScoreTable country={country} region={region} />
        <NeighbourRegions country={country} currentSlug={regionHref(region)} />
        <SafetySection advisories={country.advisories} countryName={country.name} />
        <PlanCta
          headline={`Plan a trip to ${region.name}.`}
          primaryHref={`/map?country=${country.slug}`}
        />
      </main>
      <PageFooter />

      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: regionJsonLd(country, region) }}
      />
    </>
  );
}

/**
 * The region's own climate — all of it, not just its temperature.
 *
 * A region row carries three series (`tl` °C, `rl` mm/day, `sl` hr/day) and
 * this section used to draw only the first, so the rainfall and sunshine that
 * the month-by-month scores below are computed from were never shown. Each
 * chart renders only when the pipeline actually published that series; where
 * it did not, `lib/regions.ts` scores the region against its country's figure,
 * which is what the closing sentence says out loud rather than drawing a
 * national series under a regional heading.
 *
 * `rl` is mm/**day**, while the country page's `climate.r` is already
 * mm/**month** — hence `rainDayToMonth`. Passing `rl` through unconverted
 * draws a Dutch province as 2mm of April rain under an axis labelled "mm".
 */
function RegionClimate({
  country,
  region,
}: {
  country: CountryData;
  region: RegionRow;
}) {
  const toMonths = (values: readonly number[], low?: readonly number[]): MonthDatum[] =>
    values.map((value, month) => ({ month, value, low: low?.[month] }));

  const charts: { kind: ClimateChartKind; months: MonthDatum[] }[] = [
    // Days in red and, where the bundle has them, nights in blue — the pair
    // the country chart draws and the score is judged on.
    { kind: "temp", months: toMonths(region.tl, region.tn) },
  ];
  if (region.rl) {
    charts.push({ kind: "rain", months: toMonths(rainDayToMonth(region.rl)) });
  }
  if (region.sl) {
    charts.push({ kind: "sun", months: toMonths(region.sl) });
  }

  const missing = [
    region.rl ? null : "rainfall",
    region.sl ? null : "sunshine",
  ].filter((v): v is string => v !== null);

  return (
    <section className="border-b border-border bg-surface">
      <div className="mx-auto w-full max-w-[1280px] px-6 py-12 md:px-12">
        <div className="mb-6">
          <div className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-text-muted">
            12-month climate · {region.name}
          </div>
          <h2 className="mt-1 font-display text-[28px] font-medium leading-[1.2] text-text">
            How the year moves in {region.name}
          </h2>
          <p className="mt-2 max-w-[680px] text-[14px] text-text-muted">
            Ten years of ERA5, aggregated over {region.name} itself rather than
            over {country.name} as a whole — the same series the
            month-by-month scores below are built from.
            {missing.length > 0 ? (
              <>
                {" "}
                The pipeline has no {missing.join(" or ")} series for this
                region, so those scores fall back to the national figure.
              </>
            ) : null}
          </p>
        </div>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {charts.map((chart) => (
            <ClimateChart
              key={chart.kind}
              kind={chart.kind}
              months={chart.months}
              context={`${region.name}, ${country.name}`}
              compact
            />
          ))}
        </div>
      </div>
    </section>
  );
}

function RegionHero({
  country,
  region,
  range,
  bestLabel,
  delta,
}: {
  country: CountryData;
  region: RegionRow;
  range: { low: number; high: number };
  bestLabel: string;
  delta: number;
}) {
  const deltaNode =
    delta === 0 ? (
      "same as the national mean"
    ) : (
      <>
        {delta > 0 ? "+" : "−"}
        <TemperatureDelta value={Math.abs(delta)} /> vs. {country.name} mean
      </>
    );
  return (
    <section className="relative overflow-hidden border-b border-border bg-surface">
      <div className="mx-auto grid w-full max-w-[1280px] gap-10 px-6 py-12 md:grid-cols-[1.15fr_1fr] md:px-12 md:py-16">
        <div className="flex flex-col justify-center gap-6">
          <div className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-text-muted">
            {country.name} · Regional climate
          </div>
          <h1 className="font-display text-[64px] font-medium leading-[1.04] tracking-[-0.02em] text-text md:text-[80px]">
            {region.name}
            <span className="block text-[32px] italic text-[#8A4A1E] md:text-[40px]">
              when to go
            </span>
          </h1>
          <p className="max-w-[560px] font-display text-[17px] leading-[1.55] text-text-muted">
            {/*
              Written by the pipeline from this region's own series and the
              activities that name it (`publish/intro.py`). An older bundle has
              none, and the one-line description is the fallback.
            */}
            {region.summary ? (
              <UnitText>{region.summary}</UnitText>
            ) : (
              <>
                Regional slice of {country.name} with its own temperature profile.
                Best months here: <span className="text-text">{bestLabel}</span>.
              </>
            )}
          </p>
          <dl className="grid max-w-[520px] grid-cols-2 gap-x-6 gap-y-2 font-mono text-[12px] text-text-muted">
            <div className="flex gap-2">
              <dt className="text-text-subtle">Range</dt>
              <dd className="text-text">
                <TemperatureRange low={range.low} high={range.high} separator="–" />
              </dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-text-subtle">Compare</dt>
              <dd className="text-text">{deltaNode}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-text-subtle">Country</dt>
              <dd className="text-text">{country.name}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-text-subtle">TZ</dt>
              <dd className="text-text">{country.tz}</dd>
            </div>
          </dl>
          {/*
            Favouriting a region needs the polygon id the tiles and the API
            both address it by. A bundle published before `code` existed has
            none, and there is nothing stable to save against — so no button,
            rather than one that saves the wrong thing.
          */}
          {region.code && (
            <FavouriteButton
              countryIso2={country.iso2}
              regionCode={region.code}
              name={region.name}
              className="self-start"
            />
          )}
        </div>
        <div className="flex items-start justify-end">
          <div className="flex items-center gap-4 rounded-md border border-border bg-background p-5">
            <ScoreBadge score={region.score} size="lg" />
            <div>
              <div className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-text-muted">
                Region match
              </div>
              <div className="mt-1 font-display text-[18px] font-medium text-text">
                {scoreLabel(region.score)}
              </div>
              <p className="mt-1 max-w-[220px] text-[12px] text-text-muted">
                Free-tier default preferences. Tune preferences on the map to
                reshape this score.
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function MonthScoreTable({
  country,
  region,
}: {
  country: CountryData;
  region: RegionRow;
}) {
  const rows = MONTH_SLUGS.map((slug, i) => ({
    slug,
    name: MONTH_NAMES[slug],
    t: region.tl[i],
    tn: region.tn?.[i],
    rain: region.rl ? rainDayToMonth(region.rl)[i] : undefined,
    sun: region.sl?.[i],
    score: estimateRegionMonthScore(country, region, i),
  }));
  return (
    <section className="border-b border-border bg-background">
      <div className="mx-auto w-full max-w-[1280px] px-6 py-12 md:px-12">
        <div className="mb-6">
          <div className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-text-muted">
            Month by month · {region.name}
          </div>
          <h2 className="mt-1 font-display text-[28px] font-medium leading-[1.2] text-text">
            Pick your window
          </h2>
        </div>
        <ul className="grid gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
          {rows.map((r) => (
            <li key={r.slug}>
              <Link
                href={`/${country.slug}/${regionHref(region)}/${r.slug}`}
                className="flex items-center justify-between gap-3 rounded-md border border-border bg-surface p-4 hover:bg-surface-2"
              >
                <div>
                  <div className="font-display text-[18px] font-medium text-text">
                    {r.name}
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-text-muted">
                    {/* A daytime high, not a mean: `tl` is the mean daily maximum. */}
                    <Temperature value={r.t} /> by day
                    {r.tn != null ? (
                      <>
                        {" · "}
                        <Temperature value={r.tn} /> at night
                      </>
                    ) : null}
                  </div>
                  {/* Rain and sun as well: the score is judged on all four. */}
                  <div className="mt-0.5 font-mono text-[11px] text-text-muted">
                    {r.rain != null ? <RainfallMonthly value={r.rain} /> : null}
                    {r.rain != null && r.sun != null ? " · " : null}
                    {r.sun != null ? `${r.sun.toFixed(1)} h sun` : null}
                  </div>
                </div>
                <ScoreBadge score={r.score} size="sm" />
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function NeighbourRegions({
  country,
  currentSlug,
}: {
  country: CountryData;
  currentSlug: string;
}) {
  const others = country.regions.filter((r) => regionHref(r) !== currentSlug);
  if (others.length === 0) return null;
  const top = [...others].sort((a, b) => b.score - a.score).slice(0, 6);
  return (
    <section className="border-b border-border bg-surface">
      <div className="mx-auto w-full max-w-[1280px] px-6 py-12 md:px-12">
        <div className="mb-6">
          <div className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-text-muted">
            Other regions · {country.name}
          </div>
          <h2 className="mt-1 font-display text-[28px] font-medium leading-[1.2] text-text">
            Nearby and comparable
          </h2>
        </div>
        <ul className="grid gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6">
          {top.map((r) => (
            <li key={r.name}>
              <Link
                href={`/${country.slug}/${regionHref(r)}`}
                className="flex items-center justify-between gap-2 rounded-md border border-border bg-surface p-3 hover:bg-surface-2"
              >
                <span className="text-[13px] font-medium text-text">{r.name}</span>
                <ScoreBadge score={r.score} size="sm" />
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
