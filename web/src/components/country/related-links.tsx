import Link from "next/link";

import {
  MONTH_NAMES,
  MONTH_SLUGS,
  isMonthSlug,
  nextMonth,
  previousMonth,
  type MonthSlug,
} from "@/lib/months";
import type { CountryData, RelatedCountry } from "@/lib/types";

/**
 * Popular destinations offered as a next click. A fixed, typed shortlist: it
 * is editorial, not computed. Each slug is checked against the published
 * index in {@link buildRelatedLinks}, so one the API cannot answer for is
 * dropped rather than linked to a 404.
 */
export const POPULAR_DESTINATIONS: readonly { slug: string; name: string }[] = [
  { slug: "japan", name: "Japan" },
  { slug: "italy", name: "Italy" },
  { slug: "thailand", name: "Thailand" },
  { slug: "greece", name: "Greece" },
];

const MAX_COUNTRIES = 6;
const MAX_POPULAR = 4;
const MAX_BEST_MONTHS = 3;

export type LinkItem = { href: string; label: string };

export type RelatedLinksModel = {
  countries: LinkItem[];
  /** Months of this country; on a month page: previous, next, then the best. */
  months: LinkItem[];
  compare: LinkItem;
  popular: LinkItem[];
};

/**
 * The block's links, as data. Pure, so "no link to a 404" is a test on this
 * function rather than on rendered markup.
 *
 * `published` is the set of country slugs the site has a page for
 * (`routableCountries()`); every country href is intersected with it. Month
 * hrefs come from the closed `MONTH_SLUGS` set. No score is read or emitted:
 * labels are names and months only.
 */
export function buildRelatedLinks({
  country,
  month,
  related,
  published,
}: {
  country: CountryData;
  month?: MonthSlug;
  related: readonly RelatedCountry[];
  published: ReadonlySet<string>;
}): RelatedLinksModel {
  const countries = related
    .filter((r) => r.slug !== country.slug && published.has(r.slug))
    .slice(0, MAX_COUNTRIES)
    .map((r) => ({ href: `/${r.slug}`, label: r.name }));

  const best: MonthSlug[] = [];
  for (const b of country.bestMonths) {
    const slug = b.month.toLowerCase();
    if (isMonthSlug(slug)) best.push(slug);
    if (best.length === MAX_BEST_MONTHS) break;
  }

  const ordered: MonthSlug[] = [];
  const add = (m: MonthSlug) => {
    if (m !== month && !ordered.includes(m)) ordered.push(m);
  };
  if (month) {
    add(previousMonth(month));
    add(nextMonth(month));
    best.forEach(add);
  } else {
    // Landing page: the best months first, then the rest in calendar order.
    best.forEach(add);
    MONTH_SLUGS.forEach(add);
  }
  const months = (month ? ordered : ordered.slice(0, 6)).map((m) => ({
    href: `/${country.slug}/${m}`,
    label: MONTH_NAMES[m],
  }));

  const compareHref = month
    ? `/compare?a=${country.slug}&month=${month}`
    : `/compare?a=${country.slug}`;

  const popular = POPULAR_DESTINATIONS.filter(
    (p) => p.slug !== country.slug && published.has(p.slug),
  )
    .slice(0, MAX_POPULAR)
    .map((p) => ({ href: `/${p.slug}`, label: p.name }));

  return {
    countries,
    months,
    compare: { href: compareHref, label: `Compare ${country.name} with another country` },
    popular,
  };
}

/**
 * "Where next" links, directly under the breadcrumb and above the hero, so
 * the answer to "what else?" is on screen without scrolling. Server-rendered
 * plain `<a>`s: they are in the HTML and work with JavaScript off.
 *
 * Layout is fixed-shape — each group is one non-wrapping, horizontally
 * scrollable row — so the block's height does not depend on its content and
 * nothing shifts when fonts load.
 */
export function RelatedLinks({
  country,
  month,
  related,
  published,
}: {
  country: CountryData;
  month?: MonthSlug;
  related: readonly RelatedCountry[];
  published: ReadonlySet<string>;
}) {
  const model = buildRelatedLinks({ country, month, related, published });
  const monthsLabel = month ? `Other months in ${country.name}` : `${country.name} by month`;
  return (
    <nav
      aria-label="Related pages"
      data-testid="related-links"
      className="mx-auto w-full max-w-[1280px] px-6 pt-3 md:px-12"
    >
      <div className="flex flex-col gap-1.5">
        <Row label={monthsLabel} items={model.months} />
        <Row label="Similar countries" items={model.countries} />
        <Row
          label="Popular"
          items={model.popular}
          trailing={model.compare}
        />
      </div>
    </nav>
  );
}

const CHIP =
  "shrink-0 rounded-full border border-border bg-surface px-3 py-1 text-[12.5px] text-text hover:bg-surface-2";

function Row({
  label,
  items,
  trailing,
}: {
  label: string;
  items: readonly LinkItem[];
  trailing?: LinkItem;
}) {
  if (items.length === 0 && !trailing) return null;
  return (
    <div className="flex items-center gap-2">
      <span className="w-[8.5rem] shrink-0 font-mono text-[10.5px] uppercase leading-tight tracking-[0.12em] text-text-muted md:w-44">
        {label}
      </span>
      <ul className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto whitespace-nowrap py-0.5">
        {items.map((i) => (
          <li key={i.href} className="shrink-0">
            <Link href={i.href} className={CHIP}>
              {i.label}
            </Link>
          </li>
        ))}
        {trailing ? (
          <li className="shrink-0">
            <Link href={trailing.href} className={CHIP + " border-primary text-text-link"}>
              {trailing.label}
            </Link>
          </li>
        ) : null}
      </ul>
    </div>
  );
}
