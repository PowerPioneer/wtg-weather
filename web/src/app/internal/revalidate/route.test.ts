import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => revalidatePath(...a) }));

import { POST } from "./route";

const req = (headers: Record<string, string>) =>
  new Request("http://localhost:3000/internal/revalidate", { method: "POST", headers });

describe("POST /internal/revalidate", () => {
  beforeEach(() => {
    revalidatePath.mockReset();
    vi.stubEnv("REVALIDATE_SECRET", "s3cret-value");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("revalidates everything with the right secret", async () => {
    const res = await POST(req({ authorization: "Bearer s3cret-value" }));
    expect(res.status).toBe(200);
    expect(revalidatePath).toHaveBeenCalledWith("/", "layout");
  });

  it("refuses a wrong or missing secret", async () => {
    expect((await POST(req({ authorization: "Bearer s3cret-valuX" }))).status).toBe(401);
    expect((await POST(req({ authorization: "Bearer short" }))).status).toBe(401);
    expect((await POST(req({}))).status).toBe(401);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses anything that came through the proxy, even with the secret", async () => {
    const res = await POST(
      req({ authorization: "Bearer s3cret-value", "x-forwarded-for": "203.0.113.9" }),
    );
    expect(res.status).toBe(403);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("does not exist when no secret is configured", async () => {
    vi.stubEnv("REVALIDATE_SECRET", "");
    expect((await POST(req({ authorization: "Bearer " }))).status).toBe(404);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
