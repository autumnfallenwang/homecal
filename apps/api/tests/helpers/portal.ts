/**
 * homeportal, stood in for in tests (Phase 27). Importing this module points
 * the app at a test portal: the cookie `homeportal.session_token=<person id>`
 * is that person, signed in with calendar access.
 *
 * `signUp(data)` answers like Better Auth's sign-up did (a JSON body with
 * `user`, and the session cookie in `set-cookie`), so the existing tests keep
 * their shape: it adds the person to the portal and gives them their homecal
 * row. As with Better Auth, the first member in an empty table is the admin.
 */
import { randomUUID } from "node:crypto";
import type { CheckResult, FamilyMember, PortalClient } from "@homeportal/client";
import { and, count, eq } from "drizzle-orm";
import { db } from "../../src/db/index.js";
import { users } from "../../src/db/schema.js";
import { usePortalClient } from "../../src/lib/portal.js";

export const COOKIE = "homeportal.session_token";

/**
 * A throwaway key minted by better-auth 1.4.19's apiKey plugin in a local test
 * database (homeparentcontrol's fixture; the hash doesn't depend on the
 * prefix), with the row it wrote. Not a key anywhere else.
 */
export const MADE_BY_BETTER_AUTH = {
  // biome-ignore lint/security/noSecrets: a test fixture, valid nowhere
  token: "hpc_dk_FuuurpVruyVfoSHgVnloXmyXJnmrjWPXVGDehpYceSWAtxEihoiWKFlhIBRrwZTQ",
  // biome-ignore lint/security/noSecrets: the fixture's stored hash
  key: "4VjqSZAcLOY0utEshYA03FTZZCdtQP_UgRAmmpLv5rc",
  start: "hpc_dk",
  prefix: "hpc_dk_",
} as const;

/** Everyone the test portal knows, by person id. */
export const people = new Map<string, FamilyMember>();
/** People signed in to the portal without calendar access. */
const outsiders = new Set<string>();

export const portalState = {
  /** The portal doesn't answer: `check` and `family` throw. */
  down: false,
};

export const testPortal: PortalClient = {
  webUrl: "http://portal.test",
  // biome-ignore lint/suspicious/useAwait: the client's interface is async
  async check(cookieHeader): Promise<CheckResult> {
    if (portalState.down) throw new Error("the portal is down");
    const id = new RegExp(`${COOKIE}=([^;]+)`).exec(cookieHeader ?? "")?.[1];
    if (id && outsiders.has(id)) return { status: "no_access" };
    const person = id ? people.get(id) : undefined;
    if (!person?.active) return { status: "signed_out" };
    const { active: _, ...asked } = person;
    return { status: "ok", person: asked, appOrigin: "http://localhost:3000" };
  },
  async lock() {
    // homecal never asks for the password again.
  },
  // biome-ignore lint/suspicious/useAwait: the client's interface is async
  async family() {
    if (portalState.down) throw new Error("the portal is down");
    return [...people.values()];
  },
};

usePortalClient(testPortal);

export const cookieFor = (personId: string) => `${COOKIE}=${personId}`;

/** A person in the portal with calendar access (a member unless `role: "admin"`), without a homecal row yet. */
export function addPerson(person: Partial<FamilyMember> = {}): FamilyMember & { cookie: string } {
  const id = person.id ?? randomUUID();
  const full: FamilyMember = {
    id,
    name: person.name ?? "A Member",
    email: person.email ?? `member+${id}@homecal.test`,
    role: person.role === undefined ? "member" : person.role,
    active: person.active ?? true,
  };
  people.set(id, full);
  return { ...full, cookie: cookieFor(id) };
}

/** Someone signed in to the portal who hasn't been given the calendar. */
export function outsider(): { cookie: string } {
  const id = randomUUID();
  outsiders.add(id);
  return { cookie: cookieFor(id) };
}

/** Drop-in for Better Auth's `POST /api/auth/sign-up/email`. */
export async function signUp(data: {
  name: string;
  email: string;
  password?: string;
  color?: string;
}): Promise<Response> {
  const email = data.email.trim().toLowerCase();
  const [taken] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (taken) {
    return Response.json(
      { code: "USER_ALREADY_EXISTS", message: "User already exists" },
      { status: 422 },
    );
  }
  const [{ value }] = await db
    .select({ value: count() })
    .from(users)
    .where(and(eq(users.isService, false)));
  const role = value === 0 ? "admin" : "member";
  const person = addPerson({ name: data.name, email, role });
  const [row] = await db
    .insert(users)
    .values({
      personId: person.id,
      name: data.name,
      email,
      color: data.color ?? "#ff0000",
      role: role === "admin" ? "admin" : "user",
      receivesDeviceAlerts: role === "admin",
    })
    .returning();
  return Response.json(
    { token: null, user: row },
    { status: 200, headers: { "set-cookie": `${cookieFor(person.id)}; Path=/; HttpOnly` } },
  );
}

/** The session cookie from a `signUp` answer. */
export function sessionCookie(res: Response): string {
  const match = res.headers.get("set-cookie")?.match(new RegExp(`${COOKIE}=([^;]+)`));
  return match ? `${COOKIE}=${match[1]}` : "";
}

/** Forget every test person (call in beforeEach with the table wipe). */
export function resetPortal(): void {
  people.clear();
  outsiders.clear();
  portalState.down = false;
}

/**
 * An `hc_` key for the person behind `cookie`, minted as an admin would
 * (members have no self-service key route since Phase 27).
 */
export async function keyFor(cookie: string, name: string): Promise<string> {
  const { mintApiKey } = await import("../../src/services/api-keys.js");
  const personId = new RegExp(`${COOKIE}=([^;]+)`).exec(cookie)?.[1] ?? "";
  const [row] = await db.select({ id: users.id }).from(users).where(eq(users.personId, personId));
  if (!row) throw new Error("no member behind that cookie");
  return (await mintApiKey({ userId: row.id, name })).key;
}
