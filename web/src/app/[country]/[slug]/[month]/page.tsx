import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ClimateChart, type ClimateChartKind, type MonthDatum } from "@/components/charts";
import {
  ActivitiesSection,
  PlanCta,
  RegionAdvisoryNotice,
  SafetySection,
} from "@/components/country";
import { PageFooter, PageHeader } from "@/components/layout";
import { ScoreBadge } from "@/components/match";
import { RainfallMonthly, Temperature, TemperatureDelta } from "@/components/units";
import { getRegion } from "@/lib/api-client";
import {
  MONTH_NAMES,
  MONTH_SHORT,
  MONTH_SLUGS,
  isMonthSlug,
  monthIndex,
  nextMonth,
  previousMonth,
  rainDayToMonth,
  type MonthSlug,
} from "@/lib/months";
import { safetyVetoSentence } from "@/lib/country-derive";
import { failsSafetyLimit, scoreLabel } from "@/lib/scoring";
import {
  estimateRegionMonthScore,
  regionBestMonthIndices,
  regionMonthRank,
  regionHref,
  regionSafetyLevel,
} from "@/lib/regions";
import { regionMonthJsonLd, regionMonthMetadata } from "@/lib/seo";
import type { CountryData, RegionRow } from "@/lib/types";

/**
 * Third-level route `/[country]/[slug]/[month]`. The parent `[slug]` segment
 * dispatches between months (e.g. `/peru/april`) and regions (e.g.
 * `/peru/cusco`); only region slugs extend into `[month]`, so a month-as-slug
 * combination (`/peru/april/june`) finds no region and 404s.
 */

export const revalidate = 2592000;

/**
 * Entirely on demand. ~4,600 admin-1 units × 12 months is ~55,000 pages, which
 * is not a build — it is a batch job. They render on first request and cache
 * from there; `getRegion` returning `null` is still a 404, so a month slug
 * attached to a region that does not exist behaves exactly as it did when this
 * was pre-generated.
 */
export const dynamicParams = true;

export async function generateStaticParams() {
  return [] as { country: string; slug: string; month: string }[];
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ country: string; slug: string; month: string }>;
}): Promise<Metadata> {
  const { country, slug, month } = await params;
  if (!isMonthSlug(month)) return { title: "Month not found" };
  const pair = await getRegion(country, slug);
  if (!pair) return { title: "Region not found" };
  return regionMonthMetadata(pair.country, pair.region, month, MONTH_NAMES[month]);
}

export default async function RegionMonthPage({
  params,
}: {
  params: Promise<{ country: string; slug: string; month: string }>;
}) {
  const { country, slug, month } = await params;
  if (!isMonthSlug(month)) notFound();
  const pair = await getRegion(country, slug);
  if (!pair) notFound();
  const { country: data, region: reg } = pair;

  const idx = monthIndex(month);
  const monthName = MONTH_NAMES[month];
  const score = estimateRegionMonthScore(data, reg, idx);
  const rank = regionMonthRank(data, reg, idx);
  const regionTempMean = reg.tl.reduce((s, v) => s + v, 0) / reg.tl.length;
  const tempDelta = reg.tl[idx] - regionTempMean;
  const bestMonths = regionBestMonthIndices(data, reg, 3)
    .map((i) => MONTH_NAMES[MONTH_SLUGS[i]])
    .join(" · ");

  const narrative = buildNarrative({
    region: reg,
    monthIdx: idx,
    countryName: data.name,
    monthName,
    rank,
    tempDelta,
    vetoLevel: failsSafetyLimit(regionSafetyLevel(data, reg))
      ? regionSafetyLevel(data, reg)
      : null,
  });

  // The same three charts the region page draws — days with nights beneath,
  // rainfall, sunshine. This page used to chart temperature alone.
  const toMonths = (values: readonly number[], low?: readonly number[]): MonthDatum[] =>
    values.map((value, month) => ({ month, value, low: low?.[month] }));
  const charts: { kind: ClimateChartKind; months: MonthDatum[] }[] = [
    { kind: "temp", months: toMonths(reg.tl, reg.tn) },
  ];
  if (reg.rl) charts.push({ kind: "rain", months: toMonths(rainDayToMonth(reg.rl)) });
  if (reg.sl) charts.push({ kind: "sun", months: toMonths(reg.sl) });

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
            <Link href={`/${data.slug}`} className="hover:text-text">
              {data.name}
            </Link>
            <span aria-hidden="true">·</span>
            <Link
              href={`/${data.slug}/${regionHref(reg)}`}
              className="hover:text-text"
            >
              {reg.name}
            </Link>
            <span aria-hidden="true">·</span>
            <span className="text-text">{monthName}</span>
          </nav>
        </div>

        <RegionMonthHero
          country={data}
          region={reg}
          monthName={monthName}
          score={score}
          rank={rank}
          narrative={narrative}
        />

        <RegionAdvisoryNotice region={reg} countryName={data.name} />

        {/*
          Narrowed twice: to the activities that name this subdivision, and to
          this month's statuses. A region with nothing curated renders nothing.
        */}
        <ActivitiesSection
          country={data}
          monthIdx={idx}
          monthName={monthName}
          only={reg.activities ?? []}
          heading={`Things to do in ${reg.name} in ${monthName}`}
        />

        <RegionMonthStats
          region={reg}
          monthIdx={idx}
          tempDelta={tempDelta}
          rank={rank}
          bestMonths={bestMonths}
        />

        <section className="border-b border-border bg-surface">
          <div className="mx-auto w-full max-w-[1280px] px-6 py-12 md:px-12">
            <div className="mb-6">
              <div className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-text-muted">
                12-month climate · {reg.name}
              </div>
              <h2 className="mt-1 font-display text-[28px] font-medium leading-[1.2] text-text">
                {monthName} in context
              </h2>
            </div>
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {charts.map((c) => (
                <ClimateChart
                  key={c.kind}
                  kind={c.kind}
                  months={c.months}
                  context={`${reg.name}, ${data.name} — ${monthName}`}
                  compact
                />
              ))}
            </div>
          </div>
        </section>

        <SafetySection advisories={data.advisories} countryName={data.name} />
        <RegionMonthPager country={data} region={reg} month={month} />
        <PlanCta
          headline={`Plan a ${monthName} trip to ${reg.name}.`}
          primaryHref={`/map?country=${data.slug}&month=${idx + 1}`}
        />
      </main>
      <PageFooter />

      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: regionMonthJsonLd(data, reg, month, monthName),
        }}
      />
    </>
  );
}

function RegionMonthHero({
  country,
  region,
  monthName,
  score,
  rank,
  narrative,
}: {
  country: CountryData;
  region: RegionRow;
  monthName: string;
  score: number;
  rank: number;
  narrative: ReactNode;
}) {
  return (
    <section className="relative overflow-hidden border-b border-border bg-surface">
      <div className="mx-auto grid w-full max-w-[1280px] gap-10 px-6 py-12 md:grid-cols-[1.15fr_1fr] md:px-12 md:py-16">
        <div className="flex flex-col justify-center gap-6">
          <div className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-text-muted">
            {country.name} · {region.name} · {monthName}
          </div>
          <h1 className="font-display text-[56px] font-medium leading-[1.04] tracking-[-0.02em] text-text md:text-[72px]">
            {region.name} in {monthName}
            <span className="block text-[28px] italic text-[#8A4A1E] md:text-[36px]">
              how the month reads
            </span>
          </h1>
          <p className="max-w-[560px] font-display text-[17px] leading-[1.55] text-text-muted">
            {narrative}
          </p>
          <dl className="grid max-w-[520px] grid-cols-2 gap-x-6 gap-y-2 font-mono text-[12px] text-text-muted">
            <div className="flex gap-2">
              <dt className="text-text-subtle">Rank</dt>
              <dd className="text-text">{rank} of 12</dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-text-subtle">Match</dt>
              <dd className="text-text">{scoreLabel(score)}</dd>
            </div>
          </dl>
        </div>
        <div className="flex items-start justify-end">
          <div className="flex items-center gap-4 rounded-md border border-border bg-background p-5">
            <ScoreBadge score={score} size="lg" />
            <div>
              <div className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-text-muted">
                {monthName} match
              </div>
              {/* The word, never the 0–100 number: see `score-badge.tsx`. */}
              <div className="mt-1 font-display text-[18px] font-medium text-text">
                {scoreLabel(score)}
              </div>
              <p className="mt-1 max-w-[220px] text-[12px] text-text-muted">
                Free-tier default preferences.
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function RegionMonthStats({
  region,
  monthIdx,
  tempDelta,
  rank,
  bestMonths,
}: {
  region: RegionRow;
  monthIdx: number;
  tempDelta: number;
  rank: number;
  bestMonths: string;
}) {
  const temp = region.tl[monthIdx];
  const night = region.tn?.[monthIdx];
  const rainMonth = region.rl ? rainDayToMonth(region.rl)[monthIdx] : undefined;
  const sun = region.sl?.[monthIdx];
  const deltaNote =
    tempDelta === 0 ? (
      "same as yearly mean"
    ) : (
      <>
        {tempDelta > 0 ? "+" : "−"}
        <TemperatureDelta value={Math.abs(tempDelta)} /> vs. yearly mean
      </>
    );
  const cards: { label: string; value: ReactNode; note?: ReactNode }[] = [
    {
      label: "By day",
      value: <Temperature value={temp} />,
      note: deltaNote,
    },
    ...(night != null
      ? [{ label: "At night", value: <Temperature value={night} />, note: "mean daily minimum" }]
      : []),
    ...(rainMonth != null
      ? [{ label: "Rainfall", value: <RainfallMonthly value={rainMonth} />, note: "for the month" }]
      : []),
    ...(sun != null
      ? [{ label: "Sunshine", value: `${sun.toFixed(1)} h`, note: "per day" }]
      : []),
    { label: "Month rank", value: `${rank} of 12`, note: `for ${region.name}` },
    { label: "Best months", value: bestMonths, note: "highest regional score" },
  ];
  return (
    <section className="border-b border-border bg-background">
      <div className="mx-auto w-full max-w-[1280px] px-6 py-12 md:px-12">
        <ul className="grid gap-4 md:grid-cols-3">
          {cards.map((c) => (
            <li
              key={c.label}
              className="rounded-md border border-border bg-surface p-5"
            >
              <div className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-text-muted">
                {c.label}
              </div>
              <div className="mt-2 font-display text-[28px] font-medium text-text">
                {c.value}
              </div>
              {c.note && (
                <div className="mt-1 font-mono text-[11px] text-text-muted">
                  {c.note}
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function RegionMonthPager({
  country,
  region,
  month,
}: {
  country: CountryData;
  region: RegionRow;
  month: MonthSlug;
}) {
  const prev = previousMonth(month);
  const next = nextMonth(month);
  return (
    <section className="border-b border-border bg-surface">
      <div className="mx-auto w-full max-w-[1280px] px-6 py-12 md:px-12">
        <div className="grid gap-4 md:grid-cols-2">
          <RegionMonthPagerCard
            country={country}
            region={region}
            slug={prev}
            direction="prev"
          />
          <RegionMonthPagerCard
            country={country}
            region={region}
            slug={next}
            direction="next"
          />
        </div>
      </div>
    </section>
  );
}

function RegionMonthPagerCard({
  country,
  region,
  slug,
  direction,
}: {
  country: CountryData;
  region: RegionRow;
  slug: MonthSlug;
  direction: "prev" | "next";
}) {
  const idx = monthIndex(slug);
  const name = MONTH_NAMES[slug];
  const score = estimateRegionMonthScore(country, region, idx);
  const temp = region.tl[idx];
  return (
    <Link
      href={`/${country.slug}/${regionHref(region)}/${slug}`}
      className="flex items-center gap-5 rounded-md border border-border bg-surface p-5 hover:bg-surface-2"
    >
      <div className="flex-1">
        <div className="font-mono text-[11px] uppercase tracking-[0.16em] text-text-muted">
          {direction === "prev" ? "← Earlier" : "Later →"}
        </div>
        <div className="mt-1 font-display text-[24px] font-medium text-text">
          {name}
        </div>
        <p className="mt-1 font-mono text-[11px] text-text-muted">
          <Temperature value={temp} /> in {MONTH_SHORT[slug]}
        </p>
      </div>
      <ScoreBadge score={score} size="md" />
    </Link>
  );
}

function buildNarrative({
  region,
  monthIdx,
  countryName,
  monthName,
  rank,
  tempDelta,
  vetoLevel,
}: {
  region: RegionRow;
  monthIdx: number;
  countryName: string;
  monthName: string;
  rank: number;
  tempDelta: number;
  /** The advisory level when the safety veto decided the verdict. */
  vetoLevel: number | null;
}): ReactNode {
  const regionName = region.name;
  const night = region.tn?.[monthIdx];
  const rainMonth = region.rl ? rainDayToMonth(region.rl)[monthIdx] : undefined;
  const sun = region.sl?.[monthIdx];
  const rankPhrase =
    rank <= 3
      ? `one of the strongest months for ${regionName}`
      : rank <= 6
        ? `a solid shoulder month for ${regionName}`
        : rank <= 9
          ? `a mixed month — worth planning against specific weeks`
          : `a challenging month for ${regionName} overall`;
  const tempPhrase =
    Math.abs(tempDelta) < 0.5 ? (
      "average temperatures for the region"
    ) : (
      <>
        temperatures <TemperatureDelta value={Math.abs(tempDelta)} />{" "}
        {tempDelta > 0 ? "warmer" : "cooler"} than the yearly mean
      </>
    );
  return (
    <>
      {vetoLevel !== null ? (
        <>{safetyVetoSentence(regionName, vetoLevel)} On weather alone, </>
      ) : null}
      {monthName} is {rankPhrase} inside {countryName}, with {tempPhrase}.{" "}
      Expect days around <Temperature value={region.tl[monthIdx]} />
      {night != null ? (
        <>
          {" "}and nights near <Temperature value={night} />
        </>
      ) : null}
      {rainMonth != null ? (
        <>
          , about <RainfallMonthly value={rainMonth} /> of rain over the month
        </>
      ) : null}
      {sun != null ? <>{` and ${sun.toFixed(1)} hours of sun a day`}</> : null}.
      The safety bulletins below apply.
    </>
  );
}
