import type { PortalEnv } from "@homeportal/client";
import type { Context, MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";
import { portalCheck } from "../lib/portal.js";
import { findApiKey, type UserRow } from "../services/api-keys.js";
import { memberFor, roleOf } from "../services/members.js";

/**
 * Who is calling (Phase 27). A family member signs in to homeportal; a machine
 * (a household device, the wall display, another app) presents its own `hc_`
 * key in `x-api-key`. `user` is homecal's row for them either way — for a member,
 * with the portal's name, email and role (`admin` or `user`).
 */
export type Session = {
  user: UserRow;
  /** The key's id for a machine caller; "portal" for a member. */
  session: { id: string; viaKey: boolean };
};

// biome-ignore lint/style/useNamingConvention: Hono middleware Variables convention
export type AuthEnv = { Variables: { user: Session["user"]; session: Session["session"] } };

/** The account behind an `hc_` key, or null. */
export async function sessionFromKey(key: string | undefined): Promise<Session | null> {
  const found = await findApiKey(key);
  return found ? { user: found.user, session: { id: found.keyId, viaKey: true } } : null;
}

/** After the portal let a request through: the member's row, current. */
export async function sessionFromPerson(
  person: PortalEnv["Variables"]["person"],
): Promise<Session | null> {
  const row = await memberFor(person);
  if (!row) return null;
  return {
    user: { ...row, name: person.name, email: person.email, role: roleOf(person) },
    session: { id: "portal", viaKey: false },
  };
}

/**
 * The portal's check, then the member's row. Its answers (signed out, no access,
 * unavailable, a change from another site) pass through as the portal gives them.
 */
export function viaPortal(
  c: Context<AuthEnv>,
  next: () => Promise<void>,
): Promise<Response | undefined> {
  const check = portalCheck() as unknown as MiddlewareHandler<{
    // biome-ignore lint/style/useNamingConvention: Hono middleware Variables convention
    Variables: AuthEnv["Variables"] & PortalEnv["Variables"];
  }>;
  type Both = Parameters<typeof check>[0];
  return check(c as unknown as Both, async () => {
    const session = await sessionFromPerson((c as unknown as Both).get("person"));
    if (!session) {
      c.res = c.json({ error: "Unauthorized" }, 401);
      return;
    }
    c.set("user", session.user);
    c.set("session", session.session);
    await next();
  }) as Promise<Response | undefined>;
}

/** A family member through the portal, or a machine caller with an `hc_` key. */
export const requireAuth = createMiddleware<AuthEnv>(async (c, next) => {
  const key = c.req.header("x-api-key");
  if (key !== undefined) {
    const session = await sessionFromKey(key);
    if (!session) return c.json({ error: "Unauthorized" }, 401);
    c.set("user", session.user);
    c.set("session", session.session);
    return next();
  }
  return viaPortal(c, next);
});
