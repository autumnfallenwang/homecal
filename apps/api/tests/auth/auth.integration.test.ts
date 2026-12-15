/**
 * Who may call the API (Phase 27), on the real database: family members
 * through homeportal (a stand-in, tests/helpers/portal.ts) and machine callers
 * with `hc_` keys checked by homecal itself, plus the family sync that keeps
 * homecal's member rows in line with the portal.
 */
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app.js";
import * as schema from "../../src/db/schema.js";
import { mintApiKey } from "../../src/services/api-keys.js";
import { getDigestRecipients } from "../../src/services/digest-settings.js";
import { syncFamily } from "../../src/services/members.js";
import {
  addPerson,
  MADE_BY_BETTER_AUTH,
  outsider,
  people,
  portalState,
  resetPortal,
} from "../helpers/portal.js";

const TEST_DATABASE_URL = process.env.DATABASE_URL;
if (!TEST_DATABASE_URL) {
  throw new Error("DATABASE_URL is required — ensure apps/api/.env exists");
}

let client: ReturnType<typeof postgres>;
let db: ReturnType<typeof drizzle<typeof schema>>;
const { users, apikeys, events, eventAssignees } = schema;

beforeAll(() => {
  client = postgres(TEST_DATABASE_URL);
  db = drizzle(client, { schema });
});

afterAll(async () => {
  await client.end();
});

beforeEach(async () => {
  await db.delete(eventAssignees);
  await db.delete(schema.eventLogs);
  await db.delete(events);
  await db.delete(apikeys);
  await db.delete(users);
  resetPortal();
});

const get = (path: string, cookie?: string, headers: Record<string, string> = {}) =>
  app.request(path, { headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers } });

/** A member row from before the portal: Better Auth's, with no person yet. */
async function oldMember(
  name: string,
  email: string,
  extra: Partial<typeof users.$inferInsert> = {},
) {
  const [row] = await db
    .insert(users)
    .values({ name, email, color: "#3b82f6", role: "user", ...extra })
    .returning();
  if (!row) throw new Error("no row");
  return row;
}

async function serviceAccount(name = "Kindle", extra: Partial<typeof users.$inferInsert> = {}) {
  const [row] = await db
    .insert(users)
    .values({
      name,
      email: `${name.toLowerCase()}@service.homecal.local`,
      color: "#6b7280",
      isService: true,
      ...extra,
    })
    .returning();
  if (!row) throw new Error("no row");
  return row;
}

describe("family members through the portal", () => {
  it("★ signed out → the portal's 401 with its sign-in page; no access → its 403; down → 503", async () => {
    const res = await get("/api/v1/users");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: "signed_out",
      signInUrl: "http://portal.test/sign-in",
    });

    const no = await get("/api/v1/users", outsider().cookie);
    expect(no.status).toBe(403);
    expect(await no.json()).toEqual({ error: "no_access", portalUrl: "http://portal.test" });

    const person = addPerson();
    portalState.down = true;
    const down = await get("/api/v1/users", person.cookie);
    expect(down.status).toBe(503);
    expect(await down.json()).toEqual({ error: "portal_unavailable" });
    expect(await db.select().from(users)).toHaveLength(0);
  });

  it("★ a member from before the portal links on their first visit by email: same row, same events", async () => {
    const old = await oldMember("Alex (old)", "Alex@Family.test");
    const [event] = await db
      .insert(events)
      .values({
        title: "Dentist",
        start: new Date("2026-12-20T15:00:00Z"),
        end: new Date("2026-12-20T16:00:00Z"),
        ownerId: old.id,
      })
      .returning();
    const alex = addPerson({ name: "Alex", email: "alex@family.test", role: "admin" });

    const me = await get("/api/v1/users/me", alex.cookie);
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({
      id: old.id,
      name: "Alex",
      email: "alex@family.test",
      role: "admin",
      color: "#3b82f6",
      portalUrl: "http://portal.test",
    });
    const [row] = await db.select().from(users).where(eq(users.id, old.id));
    expect(row).toMatchObject({ personId: alex.id, name: "Alex", email: "alex@family.test" });
    const range = new URLSearchParams({ from: "2026-12-01T00:00:00Z", to: "2027-01-01T00:00:00Z" });
    const list = (await (await get(`/api/v1/events?${range}`, alex.cookie)).json()) as Array<{
      id: string;
    }>;
    expect(list.map((e) => e.id)).toContain(event?.id);
    expect(await db.select().from(users)).toHaveLength(1);
  });

  it("a person new to the calendar gets a row with a color of their own", async () => {
    await oldMember("Alex", "alex@family.test");
    const sam = addPerson({ name: "Sam", email: "sam@family.test" });
    const me = (await (await get("/api/v1/users/me", sam.cookie)).json()) as {
      id: string;
      color: string;
      role: string;
    };
    expect(me.role).toBe("user");
    expect(me.color).toMatch(/^#[0-9a-f]{6}$/);
    expect(me.color).not.toBe("#3b82f6");
    expect(await db.select().from(users)).toHaveLength(2);
  });

  it("several first requests at once make one row", async () => {
    const sam = addPerson({ name: "Sam" });
    const statuses = await Promise.all(
      Array.from({ length: 6 }, () =>
        Promise.resolve(get("/api/v1/users/me", sam.cookie)).then((r) => r.status),
      ),
    );
    expect(statuses).toEqual([200, 200, 200, 200, 200, 200]);
    expect(await db.select().from(users).where(eq(users.personId, sam.id))).toHaveLength(1);
  });

  it("★ the portal's role decides: a member can't reach admin routes, an admin can", async () => {
    const member = addPerson({ role: "member" });
    const admin = addPerson({ role: "admin" });
    expect((await get("/api/v1/admin/members", member.cookie)).status).toBe(403);
    expect((await get("/api/v1/admin/members", admin.cookie)).status).toBe(200);
    // The row's stored role never lets a member in.
    await get("/api/v1/users/me", member.cookie);
    await db.update(users).set({ role: "admin" }).where(eq(users.personId, member.id));
    expect((await get("/api/v1/admin/members", member.cookie)).status).toBe(403);
  });

  it("★ a change from another site is refused; from the calendar's own web it goes through", async () => {
    const member = addPerson();
    const patch = (origin: string) =>
      app.request("/api/v1/users/me", {
        method: "PATCH",
        headers: { Cookie: member.cookie, Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ color: "#123456" }),
      });
    const evil = await patch("http://evil.test");
    expect(evil.status).toBe(403);
    expect(await evil.json()).toEqual({ error: "wrong_origin" });
    expect((await patch("http://localhost:3000")).status).toBe(200);
    const [row] = await db.select().from(users).where(eq(users.personId, member.id));
    expect(row?.color).toBe("#123456");
  });

  it("a person whose email is a service account's is refused, never linked to it", async () => {
    const svc = await serviceAccount("Bot");
    const person = addPerson({ email: svc.email });
    expect((await get("/api/v1/users/me", person.cookie)).status).toBe(401);
    const [row] = await db.select().from(users).where(eq(users.id, svc.id));
    expect(row?.personId).toBeNull();
  });
});

describe("hc_ keys, checked by homecal", () => {
  it("★ a key Better Auth made still works, and its use is stamped", async () => {
    const svc = await serviceAccount();
    // A throwaway key minted by better-auth 1.4.19, with the row it wrote
    // (homeparentcontrol's fixture; the hash doesn't depend on the prefix).
    const [row] = await db
      .insert(apikeys)
      .values({
        name: "made-by-better-auth",
        start: MADE_BY_BETTER_AUTH.start,
        prefix: MADE_BY_BETTER_AUTH.prefix,
        key: MADE_BY_BETTER_AUTH.key,
        userId: svc.id,
        rateLimitEnabled: false,
      })
      .returning();
    const res = await get("/protected-test", undefined, {
      "x-api-key": MADE_BY_BETTER_AUTH.token,
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { user: { id: string } }).user.id).toBe(svc.id);
    const [after] = await db
      .select()
      .from(apikeys)
      .where(eq(apikeys.id, row?.id ?? ""));
    expect(after?.lastRequest).toBeInstanceOf(Date);
  });

  it("★ a minted key: hc_ + 64 letters, stored as Better Auth stored one", async () => {
    const svc = await serviceAccount();
    const minted = await mintApiKey({ userId: svc.id, name: "wall" });
    expect(minted.key).toMatch(/^hc_[A-Za-z]{64}$/);
    const [row] = await db.select().from(apikeys).where(eq(apikeys.id, minted.id));
    expect(row).toMatchObject({
      start: minted.key.slice(0, 6),
      prefix: "hc_",
      enabled: true,
      rateLimitEnabled: false,
    });
    expect(row?.key).toHaveLength(43);
    expect((await get("/protected-test", undefined, { "x-api-key": minted.key })).status).toBe(200);
  });

  it("★ refuses a disabled key, an expired key, a paused account's key, a short or unknown key", async () => {
    const svc = await serviceAccount();
    const tryKey = async (key: string) =>
      (await get("/protected-test", undefined, { "x-api-key": key })).status;

    const disabled = await mintApiKey({ userId: svc.id, name: "a" });
    await db.update(apikeys).set({ enabled: false }).where(eq(apikeys.id, disabled.id));
    expect(await tryKey(disabled.key)).toBe(401);

    const expired = await mintApiKey({
      userId: svc.id,
      name: "b",
      expiresAt: new Date(Date.now() - 1000),
    });
    expect(await tryKey(expired.key)).toBe(401);

    const paused = await serviceAccount("Paused", { banned: true });
    const pausedKey = await mintApiKey({ userId: paused.id, name: "c" });
    expect(await tryKey(pausedKey.key)).toBe(401);

    const good = await mintApiKey({ userId: svc.id, name: "d" });
    expect(await tryKey(good.key.slice(0, 40))).toBe(401);
    expect(await tryKey(`${good.key.slice(0, -1)}x`)).toBe(401);
    expect(await tryKey("")).toBe(401);
    expect(await tryKey(good.key)).toBe(200);
  });

  it("a key wins over a cookie: a bad key isn't rescued by a member's session", async () => {
    const member = addPerson();
    const res = await get("/protected-test", member.cookie, { "x-api-key": "hc_nope" });
    expect(res.status).toBe(401);
  });
});

describe("the family sync", () => {
  it("★ links members from before by email, adds new people, follows names and emails", async () => {
    const alex = await oldMember("Alex", "alex@family.test", { role: "admin" });
    const casey = await oldMember("Casey", "CASEY@family.test");
    addPerson({ name: "Alex", email: "alex@family.test", role: "admin" });
    const caseyP = addPerson({ name: "Casey R.", email: "casey@family.test" });
    const sam = addPerson({ name: "Sam", email: "sam@family.test" });

    const result = await syncFamily();
    expect(result).toEqual({ listed: 3, linked: 2, added: 1, updated: 0, deactivated: 0 });
    const rows = await db.select().from(users);
    expect(rows).toHaveLength(3);
    expect(rows.find((r) => r.id === casey.id)).toMatchObject({
      personId: caseyP.id,
      name: "Casey R.",
      email: "casey@family.test",
      active: true,
    });
    expect(rows.find((r) => r.id === alex.id)?.personId).not.toBeNull();
    expect(rows.find((r) => r.personId === sam.id)).toMatchObject({
      name: "Sam",
      active: true,
      isService: false,
    });

    people.set(sam.id, { ...sam, email: "sam.new@family.test" });
    expect(await syncFamily()).toMatchObject({ updated: 1, linked: 0, added: 0 });
    const [samRow] = await db.select().from(users).where(eq(users.personId, sam.id));
    expect(samRow?.email).toBe("sam.new@family.test");
  });

  it("★ someone the portal stops listing, or pauses, becomes inactive — never deleted — and comes back", async () => {
    const casey = await oldMember("Casey", "casey@family.test");
    await db.insert(events).values({
      title: "Practice",
      start: new Date("2026-12-20T15:00:00Z"),
      end: new Date("2026-12-20T16:00:00Z"),
      ownerId: casey.id,
    });
    const svc = await serviceAccount();
    const caseyP = addPerson({ name: "Casey", email: "casey@family.test" });
    const viewer = addPerson({ name: "Viewer", email: "viewer@family.test" });
    await syncFamily();

    people.delete(caseyP.id);
    expect(await syncFamily()).toMatchObject({ deactivated: 1 });
    const [gone] = await db.select().from(users).where(eq(users.id, casey.id));
    expect(gone?.active).toBe(false);
    expect(await db.select().from(events).where(eq(events.ownerId, casey.id))).toHaveLength(1);
    const [svcRow] = await db.select().from(users).where(eq(users.id, svc.id));
    expect(svcRow?.active).toBe(true);
    // Hidden from the calendar's member list and from the digest.
    const listed = (await (await get("/api/v1/users", viewer.cookie)).json()) as Array<{
      id: string;
    }>;
    expect(listed.map((u) => u.id)).not.toContain(casey.id);
    expect((await getDigestRecipients()).map((r) => r.id)).not.toContain(casey.id);

    people.set(caseyP.id, { ...caseyP, active: false });
    await syncFamily();
    expect((await db.select().from(users).where(eq(users.id, casey.id)))[0]?.active).toBe(false);

    people.set(caseyP.id, { ...caseyP, active: true });
    await syncFamily();
    expect((await db.select().from(users).where(eq(users.id, casey.id)))[0]?.active).toBe(true);
  });

  it("★ when the family list can't be read, nothing changes", async () => {
    const casey = await oldMember("Casey", "casey@family.test");
    portalState.down = true;
    await expect(syncFamily()).rejects.toThrow();
    const [row] = await db.select().from(users).where(eq(users.id, casey.id));
    expect(row).toMatchObject({ active: true, personId: null });
  });
});

describe("roles kept for the Family tab", () => {
  it("follows the portal's role on the row (and never decides with it)", async () => {
    const pat = addPerson({ name: "Pat", role: "member" });
    await syncFamily();
    expect((await db.select().from(users).where(eq(users.personId, pat.id)))[0]?.role).toBe("user");
    people.set(pat.id, { ...pat, role: "admin" });
    await get("/api/v1/users/me", pat.cookie);
    expect((await db.select().from(users).where(eq(users.personId, pat.id)))[0]?.role).toBe(
      "admin",
    );
  });
});
