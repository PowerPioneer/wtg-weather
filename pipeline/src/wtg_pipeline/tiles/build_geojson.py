"""Stitch polygon geometries together with percentiles + default scores.

Inputs:
  * the boundary GeoDataFrames (country / admin1 / admin2),
  * the percentiles Parquet per level from :mod:`processing.percentiles`,
  * the post-country-rules admin-1 mean that substitutes for country
    polygons whose country is on the suppression list (so a suppressed
    country's country-level row is dropped but its admin-1 polygons carry
    the country label at country zoom — rendered as a mosaic by the web).

Outputs: one GeoJSON FeatureCollection per tier.

Feature property schema (one per polygon)::

    {
        "id": "...",
        "iso_a2": "PE",
        "admin1_code": "PE-CUS" | "",
        "name": "Cusco",
        "level": "admin1",
        "t2m_p50_01": 12.3, "t2m_p50_02": 12.5, ..., "t2m_p50_12": 11.8,
        "tp_p50_01": 150.0, ...,
        "sun_hours_p50_01": 6.5, ...,
        "score_01": 2, "score_02": 2, ..., "score_12": 3,
        "safety": 2,
    }

``safety`` is the one property with no month index — a travel advisory is a
statement about now, not about April. It is present only where a government
has published something (see :mod:`wtg_pipeline.processing.advisories`);
absent means the web paints missing-grey, which is the truthful rendering of
"nobody has said".

Free tier keeps temperature, precipitation, sunshine (core three). Premium
adds wind, snow, SST, humidity, plus admin-2 level.

Units
-----

The percentiles Parquet carries **raw ERA5 SI units** (Kelvin, m/day, m/s,
m). Everything this module emits is in the display units the web's legend
stops and the default preference ranges assume — see
:mod:`wtg_pipeline.processing.units`. Converting here rather than during
aggregation is deliberate: every conversion is linear or monotonic, so it
commutes with the mean/percentile steps upstream and the expensive cached
aggregates stay valid when the conversions change.

Three emitted variables are derived rather than aggregated: ``sun_hours``
from ``ssrd``, ``rh`` from ``t2m`` + ``d2m``, and ``heat`` from ``t2m`` +
``rh``. Their ERA5 inputs are read but not themselves emitted.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Literal

from wtg_pipeline.config import ensure_dir, final_dir
from wtg_pipeline.processing.advisories import SafetyIndex
from wtg_pipeline.processing.country_rules import SUPPRESSED_COUNTRIES
from wtg_pipeline.processing.scoring import (
    DEFAULT_PREFERENCES,
    polygon_score,
)
from wtg_pipeline.processing.aggregate import representative_latitude
from wtg_pipeline.processing.units import (
    heat_index_c,
    kelvin_to_celsius,
    m_per_day_to_mm_per_day,
    m_s_to_km_h,
    m_to_cm,
    relative_humidity_pct,
)

log = logging.getLogger(__name__)

Tier = Literal["free", "premium"]
Level = Literal["country", "admin1", "admin2"]

# Variables *emitted* per tier, in display units. `sun_hours`, `rh` and
# `heat` are derived (see SOURCE_VARIABLES for what has to be read to
# produce them).
# Wind is a free-tier variable: `REBUILD_PLAN.md` § Pricing sells the free tier
# as "temp/rain/sun + wind", and the web's display-mode picker marks the wind
# mode `tier: "free"`. It was missing here, so every free user who selected
# Wind speed got a fully grey map.
FREE_VARIABLES: tuple[str, ...] = (
    "t2m_max",     # the red line and the map's temperature ramp
    "t2m_min",     # the blue line
    "tp",
    "sun_hours",
    "si10",
    "wet_days",
    "sunny_days",
)
PREMIUM_VARIABLES: tuple[str, ...] = FREE_VARIABLES + (
    "sd",  # snow depth
    "sst",  # sea surface temp
    "rh",  # relative humidity (derived from t2m_mean + d2m)
    "heat",  # heat index (derived from t2m_max + rh)
)

# Raw ERA5 variable codes that must be read out of the percentiles frame to
# produce the emitted set above. `ssrd` and `d2m` are inputs only — they are
# never written to the tiles.
FREE_SOURCE_VARIABLES: tuple[str, ...] = (
    "t2m_max",
    "t2m_min",
    "tp_sum",
    "sun_hours",
    "si10_mean",
    "wet_days",
    "sunny_days",
)
PREMIUM_SOURCE_VARIABLES: tuple[str, ...] = FREE_SOURCE_VARIABLES + (
    "sd",
    "sst",
    "t2m_mean",  # input only: relative humidity needs air temperature
    "d2m_mean",  # input only: and dewpoint
    "rh",  # band only: daily humidity's p5/p95 (see BAND_ONLY_VARIABLES)
)

# Source name (what the percentile stage emits) → emitted name (what the tiles
# carry). Most are identity; the daily statistics carry their statistic in the
# name and the tiles should not.
SOURCE_TO_EMITTED: dict[str, str] = {
    "tp_sum": "tp",
    "si10_mean": "si10",
    "t2m_mean": "t2m_mean",
    "d2m_mean": "d2m_mean",
}

# Short property aliases consumed by the web's display-mode catalog
# (see web/src/lib/display-modes.ts — `prop` field). The pipeline emits
# `<variable>_p50_<mm>` for analytical use AND `<alias>_<mm>` for the map
# paint expressions. Keep both in sync if a new mode ships on the web.
WEB_PROP_ALIAS: dict[str, str] = {
    # `t` is the daily maximum: it is the headline temperature everywhere on
    # the site now, and the map's ramp reads it.
    "t2m_max": "t",
    "t2m_min": "tmin",
    "wet_days": "wet",
    "sunny_days": "sunny",
    "tp": "r",
    "sun_hours": "s",
    "si10": "w",
    "sd": "snow",
    "sst": "sst",
    "rh": "hum",
    "heat": "heat",
}

# ERA5 SI → display units. Variables absent from this map are emitted as-is
# (or are derived, and so never reach it).
UNIT_CONVERSIONS: dict[str, Callable[[float], float]] = {
    "t2m_max": kelvin_to_celsius,
    "t2m_min": kelvin_to_celsius,
    "t2m_mean": kelvin_to_celsius,
    "sst": kelvin_to_celsius,
    "d2m_mean": kelvin_to_celsius,
    "tp_sum": m_per_day_to_mm_per_day,
    "si10_mean": m_s_to_km_h,
    "sd": m_to_cm,
    # sun_hours, wet_days and sunny_days are derived in the percentile stage
    # and already in final units — a count of days converts to nothing.
}

# Read to derive other variables, never emitted themselves.
INTERMEDIATE_VARIABLES: frozenset[str] = frozenset({"t2m_mean", "d2m_mean"})

# Variables the percentile stage emits only for their within-month envelope.
# `rh` arrives as daily humidity statistics, but its headline (`hum_<mm>`,
# `rh_p50_<mm>`) stays the one `_add_derived_humidity_and_heat` computes from
# the two mean temperatures: admin-2 has no daily rows to take it from, and
# a headline defined two ways would jump as the map crosses zoom 7. So only
# the band edges are read from it.
BAND_ONLY_VARIABLES: frozenset[str] = frozenset({"rh"})
BAND_STATS: tuple[str, ...] = ("p5", "p95")

# Every statistic either shape can carry. The daily percentiles emit
# mean/p5/p50/p95; the monthly ones emit p10/p50/p90. Listing the union and
# skipping whatever is absent lets one pass handle both, which matters while
# `sst` and `sd` are still monthly and everything else is daily.
PERCENTILE_STATS: tuple[str, ...] = ("mean", "p5", "p10", "p50", "p90", "p95")

# The statistic the map paints and the score reads, in preference order. For
# daily data that is the *mean* daily maximum — the conventional climate
# normal, and what "the red line" means. p50 is the fallback for any variable
# still on the monthly shape.
HEADLINE_STATS: tuple[str, ...] = ("mean", "p50")

# Lowest zoom at which each level is actually rendered, mirroring the layer
# `minzoom` values in web/src/lib/map-style.ts.
#
# Tippecanoe's `-Z` flag is global, so without a per-feature hint admin-2 is
# tiled from zoom 0 — tens of thousands of district polygons crammed into
# world-view tiles that never display them. Those tiles blow past the 500KB
# budget and `--drop-densest-as-needed` starts discarding features, which at
# low zoom means dropping *country and admin-1* polygons that the premium tier
# does render. Emitting a per-feature `tippecanoe.minzoom` keeps admin-2 out of
# the zoom range where it is invisible.
# admin-1 mirrors ZOOM_ADMIN1_MIN, admin-2 mirrors ZOOM_ADMIN2_MIN.
#
# admin-2 is 7, not 6, and the extra zoom is load-bearing. A z6 tile is too
# small to hold this layer: measured on the 2026-08-30 build, tile 6/32/21
# shipped 92 of the 189 Dutch municipalities that intersect it and left 32.8%
# of the country covered by no admin-2 polygon at all. Nothing logs that —
# tippecanoe only names the four tiles it had to thin explicitly, and 6/32/21
# is not one of them — so it surfaced as holes on the map rather than as a
# warning here. MapLibre serves map zoom 6.0-6.99 from z6 tiles, so hinting
# admin-2 to 7 keeps the level out of the tiles that cannot carry it whole;
# admin-1 (intact at every zoom) covers that band, and `ZOOM_ADMIN1_MAX` in
# web/src/lib/map-style.ts moved to 7.0 to match. Verify a rebuild with
# `scripts/audit_tile_coverage.py`.
LEVEL_MIN_ZOOM: dict[str, int] = {"admin1": 3, "admin2": 7}


def feature_min_zoom(level: str, iso_a2: str) -> int | None:
    """Lowest zoom a feature has to exist at, or ``None`` to leave it unhinted.

    Suppressed countries are the exception that makes this a function rather
    than a lookup: they emit no country-level row, so the web paints their
    admin-1 polygons as a mosaic *below* the admin-1 handover zoom. Hinting
    those to ``minzoom: 3`` would empty the mosaic and turn Argentina, Chile
    and Kazakhstan back into the holes this whole change set exists to fix.
    """
    min_zoom = LEVEL_MIN_ZOOM.get(level)
    if min_zoom is None:
        return None
    if level == "admin1" and iso_a2.upper() in SUPPRESSED_COUNTRIES:
        return None
    return min_zoom

# The variables `polygon_score` consults, in the units it expects.
SCORED_VARIABLES: tuple[str, ...] = ("t2m_max", "t2m_min", "tp", "sun_hours")

# Pipeline `polygon_score` returns 0..3; the web's preferences mode bins on a
# 0..100 scale (see web/src/lib/scoring.ts SCORE_BINS). These centroids place
# each bucket squarely inside the corresponding web bin (avoid <50, acceptable
# 50-69, good 70-84, perfect ≥85).
SCORE_TO_PREF: dict[int, int] = {0: 25, 1: 60, 2: 75, 3: 90}


def variables_for_tier(tier: Tier) -> tuple[str, ...]:
    """Variables the tier emits, in display units."""
    if tier == "free":
        return FREE_VARIABLES
    if tier == "premium":
        return PREMIUM_VARIABLES
    raise ValueError(f"unknown tier: {tier!r}")


def source_variables_for_tier(tier: Tier) -> tuple[str, ...]:
    """Raw ERA5 codes the tier must read out of the percentiles frame."""
    if tier == "free":
        return FREE_SOURCE_VARIABLES
    if tier == "premium":
        return PREMIUM_SOURCE_VARIABLES
    raise ValueError(f"unknown tier: {tier!r}")


def geojson_path(tier: Tier, level: Level, base_dir: Path | None = None) -> Path:
    root = base_dir if base_dir is not None else final_dir()
    return ensure_dir(root) / f"{level}_{tier}.geojson"


@dataclass(frozen=True)
class BuildInput:
    level: Level
    polygons_gdf: object  # geopandas.GeoDataFrame
    id_col: str
    iso_a2_col: str
    name_col: str
    admin1_code_col: str | None
    percentiles_df: object  # pandas.DataFrame


def _require_pandas_and_gpd():
    try:
        import pandas as pd  # type: ignore[import-not-found]
        import geopandas as gpd  # type: ignore[import-not-found]
    except ImportError as exc:
        raise RuntimeError("pandas/geopandas required; run `uv sync`.") from exc
    return pd, gpd


def _score_row(values_by_var: dict[str, float]) -> int:
    # Cast to the right key alias the scoring module expects.
    return polygon_score(values_by_var, DEFAULT_PREFERENCES)  # type: ignore[arg-type]


def _emitted_variable(source_variable: str) -> str:
    """Name the emitted variable derives from / is renamed to."""
    return SOURCE_TO_EMITTED.get(source_variable, source_variable)


def _converter(source_variable: str) -> Callable[[float], float]:
    """Return the SI → display-unit transform for one variable.

    Every remaining transform is a linear unit change. Sunshine used to be the
    exception — a latitude- and month-dependent derivation applied here — but
    it is non-linear in SSRD, so the mean of the converted daily values is not
    the conversion of the mean. It is now derived per day in the percentile
    stage and arrives already in hours.
    """
    return UNIT_CONVERSIONS.get(source_variable, lambda value: value)


def widen_percentiles_for_polygon(
    poly_percentiles: "object",
    variables: tuple[str, ...],
    *,
    latitude: float = 0.0,
) -> dict[str, float]:
    """Turn long-format percentiles for one polygon into the flat props dict.

    ``variables`` are raw ERA5 codes (see :data:`FREE_SOURCE_VARIABLES`).
    Values arrive in SI units and are converted to display units on the way
    out; ``ssrd`` becomes ``sun_hours``, and ``d2m`` is consumed to derive
    ``rh`` / ``heat`` without being emitted itself.

    Output keys follow the ``{variable}_{stat}_{mm}`` pattern for p10/p50/p90.
    Additionally, the p50 is mirrored under the short alias `<alias>_<mm>`
    that the web's map paint expressions read directly.

    ``latitude`` is the polygon's representative latitude, needed for the
    sunshine derivation.
    """
    props: dict[str, float] = {}
    # Headline values in display units, kept for the two-variable derivations
    # below. Humidity needs the *mean* air temperature against dewpoint; the
    # heat index is a "feels like" for the hottest part of the day, so it takes
    # the maximum.
    t2m_c_by_month: dict[int, float] = {}
    t2m_max_c_by_month: dict[int, float] = {}
    d2m_c_by_month: dict[int, float] = {}

    for row in poly_percentiles.itertuples(index=False):
        var = row.variable
        if var not in variables:
            continue
        month = int(row.month)
        month_str = f"{month:02d}"
        emitted = _emitted_variable(var)
        convert = _converter(var)

        band_only = emitted in BAND_ONLY_VARIABLES
        for stat in BAND_STATS if band_only else PERCENTILE_STATS:
            value = getattr(row, stat, None)
            if value is None or value != value:  # NaN check
                continue
            if emitted not in INTERMEDIATE_VARIABLES:
                props[f"{emitted}_{stat}_{month_str}"] = convert(float(value))
        if band_only:
            continue

        # Resolved in HEADLINE_STATS order rather than by whichever statistic
        # happened to come last, so a variable carrying both `mean` and `p50`
        # cannot paint the map from one and score from the other.
        headline: float | None = None
        for stat in HEADLINE_STATS:
            value = getattr(row, stat, None)
            if value is not None and value == value:
                headline = convert(float(value))
                break

        if headline is None:
            continue
        alias = WEB_PROP_ALIAS.get(emitted)
        if alias is not None:
            props[f"{alias}_{month_str}"] = headline
        if var == "t2m_mean":
            t2m_c_by_month[month] = headline
        elif var == "d2m_mean":
            d2m_c_by_month[month] = headline
        elif var == "t2m_max":
            t2m_max_c_by_month[month] = headline

    _add_derived_humidity_and_heat(
        props, t2m_c_by_month, t2m_max_c_by_month, d2m_c_by_month
    )
    return props


def _add_derived_humidity_and_heat(
    props: dict[str, float],
    t2m_c_by_month: dict[int, float],
    t2m_max_c_by_month: dict[int, float],
    d2m_c_by_month: dict[int, float],
) -> None:
    """Derive `rh` from mean temperature + dewpoint, and `heat` from the max.

    The heat index answers "how hot does it feel at the worst of it", so it is
    built on the mean daily *maximum*. Building it on the 24-hour mean — which
    is what this did before the daily rebuild — understates it by most of the
    diurnal range, and understates it most in exactly the dry-heat places where
    the warning matters.

    First-order: the median of a two-variable function is not the function
    of the two medians. For humidity and apparent temperature the error is
    small relative to the legend's bin width, and the alternative — carrying
    every year through to this stage — would mean re-plumbing the whole
    percentile step for two premium display modes.
    """
    for month, t2m_c in t2m_c_by_month.items():
        d2m_c = d2m_c_by_month.get(month)
        if d2m_c is None:
            continue
        month_str = f"{month:02d}"
        rh = relative_humidity_pct(t2m_c, d2m_c)
        props[f"rh_p50_{month_str}"] = rh
        props[f"{WEB_PROP_ALIAS['rh']}_{month_str}"] = rh
        heat_base = t2m_max_c_by_month.get(month, t2m_c)
        heat = heat_index_c(heat_base, rh)
        props[f"heat_p50_{month_str}"] = heat
        props[f"{WEB_PROP_ALIAS['heat']}_{month_str}"] = heat


def score_props(converted: dict[str, float]) -> dict[str, int]:
    """Per-month `score_<mm>` / `pref_<mm>` from converted p50 values.

    Reads back out of the props dict produced by
    :func:`widen_percentiles_for_polygon` so the score is computed from
    exactly the display-unit values the map paints. Scoring raw ERA5 SI
    units against :data:`DEFAULT_PREFERENCES` collapses every polygon on
    Earth into the same bucket — the map then renders as one flat colour.
    """
    props: dict[str, int] = {}
    for month in range(1, 13):
        month_str = f"{month:02d}"
        values = {}
        for variable in SCORED_VARIABLES:
            for stat in HEADLINE_STATS:
                key = f"{variable}_{stat}_{month_str}"
                if key in converted:
                    values[variable] = converted[key]
                    break
        score = _score_row(values)
        props[f"score_{month_str}"] = score
        # `pref_<mm>` is what the web's `preferences` display mode reads;
        # rebase the 0..3 bucket onto the 0..100 web score scale.
        props[f"pref_{month_str}"] = SCORE_TO_PREF[score]
    return props


#: Per-month property prefixes that actually reach the tiles, and who reads each.
#:
#: `widen_percentiles_for_polygon` deliberately computes *every* statistic each
#: variable carries, because `score_props` reads the headline values back out of
#: that dict to score against `DEFAULT_PREFERENCES`. What it computes and what
#: the map needs are two different sets, and for a while they were the same set:
#: 438 properties per feature, of which the web read about 170. The surplus was
#: not free. It pushed the z3/z4 tiles past `--maximum-tile-bytes`, tippecanoe
#: coalesced polygons away to fit, and admin-1 coverage fell to 53% at z3 — the
#: ceiling had to go 2MB → 6MB on 2026-09-23 to hold a layer that was mostly
#: statistics nobody looked up.
#:
#: So this is the shipped set, and it is a whitelist on purpose: a new statistic
#: in the percentiles frame now has to be named here before it costs tile bytes.
#: Every entry says what reads it, and `web/src/lib/feature-climate.ts` is the
#: other half of the contract — `test_build_geojson.py` pins the two together.
SHIPPED_MONTHLY_PREFIXES: frozenset[str] = frozenset(
    {
        # Headline values. The map's display modes paint these (`mode.prop` in
        # web/src/lib/display-modes.ts), the scoring rule reads t/tmin/r/s, and
        # the panel and hover card draw their lines from them.
        "t",
        "tmin",
        "r",
        "s",
        "w",
        "snow",
        "sst",
        "hum",
        "heat",
        # Baked default-preference score, 0..100. The `preferences` display mode
        # reads it directly whenever the traveller has changed nothing.
        "pref",
        # Envelope edges for the panel's charts. Temperature's two halves come
        # from different variables: the 5th percentile of daily minima under the
        # 95th of daily maxima, the pair the country page shades as
        # `tBandLow`/`tBandHigh`.
        "t2m_min_p5",
        "t2m_max_p95",
        "tp_p5",
        "tp_p95",
        "sun_hours_p5",
        "sun_hours_p95",
        "si10_p5",
        "si10_p95",
        # Premium: the within-month band of daily relative humidity. Its line
        # is `hum`, derived from the two mean temperatures, not from this.
        "rh_p5",
        "rh_p95",
        # Same role, p10/p90, for the two variables still aggregated monthly —
        # an interannual spread rather than a within-month one. Both are
        # premium-only and neither has a daily series: snow depth and sea
        # temperature barely move within a month, so a within-month band would
        # be a sliver, and the monthly means serve them well.
        "sd_p10",
        "sd_p90",
        "sst_p10",
        "sst_p90",
    }
)

#: Properties carried once per feature rather than per month.
SHIPPED_FLAT_KEYS: frozenset[str] = frozenset(
    {"id", "iso_a2", "admin1_code", "name", "level", "safety"}
)

_MONTH_SUFFIXES: tuple[str, ...] = tuple(f"_{m:02d}" for m in range(1, 13))


def shipped_properties(props: dict[str, object]) -> dict[str, object]:
    """Drop everything the map and the panel never look up.

    Runs last, so the scoring pass upstream still sees the full statistic set.
    `score_<mm>` is dropped here too: it is the 0..3 bucket `pref_<mm>` is
    rebased from, useful inside the build and read by nothing outside it.
    """
    kept: dict[str, object] = {}
    for key, value in props.items():
        if key in SHIPPED_FLAT_KEYS:
            kept[key] = value
            continue
        for suffix in _MONTH_SUFFIXES:
            if key.endswith(suffix):
                if key[: -len(suffix)] in SHIPPED_MONTHLY_PREFIXES:
                    kept[key] = value
                break
    return kept


def build_feature_collection(
    build_input: BuildInput,
    *,
    tier: Tier,
    exclude_iso2: set[str] | None = None,
    safety: SafetyIndex | None = None,
) -> dict:
    """Return a GeoJSON FeatureCollection dict for one (tier, level).

    ``safety`` is optional: an advisory scrape that has never run, or has
    failed, must not block a climate tile build. Its absence costs the Safety
    display mode its colours and nothing else.
    """
    pd, _gpd = _require_pandas_and_gpd()
    source_variables = source_variables_for_tier(tier)
    exclude = exclude_iso2 or set()
    with_safety = 0

    gdf = build_input.polygons_gdf
    id_col = build_input.id_col
    iso_col = build_input.iso_a2_col
    name_col = build_input.name_col
    a1_col = build_input.admin1_code_col

    perc = build_input.percentiles_df
    perc_by_polygon: dict[str, "object"] = {
        str(pid): group for pid, group in perc.groupby("polygon_id")
    }

    features: list[dict] = []
    for row in gdf.itertuples(index=False):
        pid = str(getattr(row, id_col))
        iso_a2 = str(getattr(row, iso_col, "") or "").upper()
        if iso_a2 in exclude:
            continue
        name = str(getattr(row, name_col, "") or "")
        admin1_code = str(getattr(row, a1_col, "") or "") if a1_col else ""

        poly_perc = perc_by_polygon.get(pid)
        if poly_perc is None or len(poly_perc) == 0:
            # No climate data — skip to keep tiles tight.
            continue

        geometry = getattr(row, "geometry", None)
        if geometry is None:
            continue

        props: dict[str, object] = {
            "id": pid,
            "iso_a2": iso_a2,
            "admin1_code": admin1_code,
            "name": name,
            "level": build_input.level,
        }
        converted = widen_percentiles_for_polygon(
            poly_perc, source_variables, latitude=representative_latitude(geometry)
        )
        props.update(converted)

        props.update(score_props(converted))

        if safety is not None:
            level = safety.level_for(iso_a2, admin1_code)
            if level is not None:
                props["safety"] = level
                with_safety += 1

        feature: dict[str, object] = {
            "type": "Feature",
            "geometry": geometry.__geo_interface__,
            "properties": shipped_properties(props),
        }
        min_zoom = feature_min_zoom(build_input.level, iso_a2)
        if min_zoom is not None:
            # Read by tippecanoe itself, not by the map — it is stripped from
            # the feature before the tile is written.
            feature["tippecanoe"] = {"minzoom": min_zoom}
        features.append(feature)

    if safety is not None:
        log.info(
            "%s/%s: %d of %d feature(s) carry an advisory level",
            tier,
            build_input.level,
            with_safety,
            len(features),
        )

    return {"type": "FeatureCollection", "features": features}


def write_feature_collection(fc: dict, path: Path) -> Path:
    import json

    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(fc), encoding="utf-8")
    log.info("wrote %s (%d features)", path, len(fc.get("features", [])))
    return path
