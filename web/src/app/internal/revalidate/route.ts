import { timingSafeEqual } from "node:crypto";

import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/**
 * Drop every cached render, so each page is rebuilt from the API on its next
 * visit. Called by `infra/scripts/weekly-advisories.sh` after it publishes a
 * new country bundle, from inside the web container (`docker compose exec`).
 *
 * It replaces recreating the container, which did not do what it was for: a
 * fresh container starts from the renders baked into the image at build time,
 * and those are older than any revalidate window, so the first visitor to each
 * country page after a weekly run was served build-day advisory dates — and an
 * unvisited page stayed that way indefinitely. Revalidation marks everything
 * stale in the running container instead; nothing re-renders until it is
 * visited, so this costs nothing up front.
 *
 * Two gates, because the route is publicly routed like every page:
 * - a request that came through Caddy (it always sets `X-Forwarded-For`) is
 *   refused outright — the caller is meant to be inside the container;
 * - `Authorization: Bearer $REVALIDATE_SECRET`, compared in constant time.
 *   With no secret configured the route does not exist (404).
 * The worst a caller who passed both could do is make pages re-render once.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const secret = process.env.REVALIDATE_SECRET?.trim();
  if (!secret) return new NextResponse(null, { status: 404 });
  if (request.headers.has("x-forwarded-for")) {
    return new NextResponse(null, { status: 403 });
  }
  if (!bearerMatches(request.headers.get("authorization"), secret)) {
    return new NextResponse(null, { status: 401 });
  }
  revalidatePath("/", "layout");
  return NextResponse.json({ revalidated: true });
}

function bearerMatches(header: string | null, secret: string): boolean {
  const given = Buffer.from(header?.replace(/^Bearer\s+/i, "") ?? "");
  const expected = Buffer.from(secret);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
