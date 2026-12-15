import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { requireAuth } from "../../src/middleware/auth.js";
import { hashApiKey } from "../../src/services/api-keys.js";
import { roleOf } from "../../src/services/members.js";
import { MADE_BY_BETTER_AUTH } from "../helpers/portal.js";

describe("requireAuth middleware (Phase 27)", () => {
  it("answers the portal's 401 when nobody is signed in and no key is given", async () => {
    const app = new Hono();
    app.use("/protected", requireAuth);
    app.get("/protected", (c) => c.json({ ok: true }));

    const res = await app.request("/protected");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: "signed_out",
      signInUrl: "http://portal.test/sign-in",
    });
  });
});

describe("keys as Better Auth stored them", () => {
  it("★ hashes a key Better Auth 1.4.19 made to the hash it stored", () => {
    expect(hashApiKey(MADE_BY_BETTER_AUTH.token)).toBe(MADE_BY_BETTER_AUTH.key);
  });
});

describe("roles from the portal", () => {
  it("reads the portal's admin as admin, anything else as a plain member", () => {
    expect(roleOf({ role: "admin" })).toBe("admin");
    expect(roleOf({ role: "member" })).toBe("user");
    expect(roleOf({ role: null })).toBe("user");
    expect(roleOf({ role: "Admin" })).toBe("user");
  });
});
