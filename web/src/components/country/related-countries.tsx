import Link from "next/link";
import { ScoreBadge } from "@/components/match";
import { UnitText } from "@/components/units";
import { getCountry } from "@/lib/api-client";
import { countryFailsSafetyLimit } from "@/lib/country-derive";
import type { CountryData, RelatedCountry } from "@/lib/types";

/**
 * The related list without the countries whose advisory the default safety
 * limit vetoes. The list is baked by the pipeline on climate alone, so Thailand
 * used to suggest Myanmar ("Do not travel") as a Perfect match while the map
 * painted it Avoid. Each payload is one cached `getCountry`, which the build
 * already holds; one that cannot be read keeps its card, as before.
 */
export async function recommendableRelated(
  related: readonly RelatedCountry[],
): Promise<RelatedCountry[]> {
  const kept = await Promise.all(
    related.map(async (r) => {
      const data = await getCountry(r.slug).catch(() => null);
      return data && countryFailsSafetyLimit(data) ? null : r;
    }),
  );
  return kept.filter((r): r is RelatedCountry => r !== null);
}

/**
 * "Neighbouring countries" grid — named `related` in the data because the
 * list is curated on climate affinity, not strict geographic adjacency
 * (e.g. Morocco is a legitimate match for Peru's coast).
 */
export function RelatedCountries({
  country,
  related,
}: {
  country: CountryData;
  /** `country.related` after {@link recommendableRelated}, resolved by the page. */
  related: readonly RelatedCountry[];
}) {
  if (related.length === 0) return null;
  return (
    <section className="border-b border-border bg-surface">
      <div className="mx-auto w-full max-w-[1280px] px-6 py-12 md:px-12">
        <div className="mb-6">
          <div className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-text-muted">
            Same climate · neighbouring countries
          </div>
          <h2 className="mt-1 font-display text-[28px] font-medium leading-[1.2] text-text">
            If you like {country.name}, also consider
          </h2>
        </div>
        <ul className="grid gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6">
          {related.map((r) => (
            <li key={r.slug}>
              <Link
                href={`/${r.slug}`}
                className="flex h-full flex-col gap-2 rounded-md border border-border bg-surface p-4 hover:bg-surface-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="font-display text-[18px] font-medium text-text">{r.name}</span>
                  <ScoreBadge score={r.score} size="sm" />
                </div>
                <p className="text-[12.5px] leading-[1.45] text-text-muted">
                  <UnitText>{r.sub}</UnitText>
                </p>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
