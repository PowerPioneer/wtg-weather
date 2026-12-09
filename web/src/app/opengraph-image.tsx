import { ImageResponse } from "next/og";

import { OgBrandMark } from "@/components/og/brand-mark";

/**
 * The site-wide share card. Every route that has no `opengraph-image` of its
 * own — `/`, `/map`, `/pricing`, `/countries`, `/best-weather-in/*`, the
 * legal pages — inherits this one. Before it existed those pages shared with
 * no image at all; only country, month and region routes had one.
 *
 * Static: it reads nothing, so Next renders it once at build.
 */
export const runtime = "nodejs";
export const contentType = "image/png";
export const size = { width: 1200, height: 630 };
export const alt = "Where to Go for Great Weather — a travel-climate map";

export default function OG() {
  return new ImageResponse(
    (
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          width: "100%",
          height: "100%",
          padding: "64px 72px",
          color: "#F7F6F2",
          fontFamily: "sans-serif",
          background:
            "radial-gradient(120% 90% at 20% 30%, rgba(224,201,138,0.38), transparent 55%), radial-gradient(120% 90% at 80% 80%, rgba(184,118,62,0.35), transparent 55%), linear-gradient(180deg, #0F1B2D 0%, #1C2A44 100%)",
        }}
      >
        <div
          style={{
            display: "flex",
            fontSize: 20,
            letterSpacing: "0.16em",
            textTransform: "uppercase",
            color: "rgba(247,246,242,0.72)",
          }}
        >
          Travel-climate map
        </div>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            marginTop: 36,
            fontSize: 84,
            lineHeight: 1.05,
            fontFamily: "serif",
          }}
        >
          <span>Plan trips around the weather</span>
          <span style={{ fontStyle: "italic", color: "#E0C98A" }}>you actually like.</span>
        </div>
        <div style={{ flex: 1, display: "flex" }} />
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            paddingTop: 24,
            borderTop: "1px solid rgba(247,246,242,0.24)",
            fontSize: 22,
            color: "rgba(247,246,242,0.8)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <div
              style={{
                width: 40,
                height: 40,
                background: "#0F1B2D",
                border: "1px solid rgba(247,246,242,0.3)",
                borderRadius: 6,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <OgBrandMark />
            </div>
            <span style={{ color: "#F7F6F2", fontWeight: 600 }}>Where to Go for Great Weather</span>
          </div>
          <span>10 years of ERA5 · 6 governments</span>
        </div>
      </div>
    ),
    size,
  );
}
