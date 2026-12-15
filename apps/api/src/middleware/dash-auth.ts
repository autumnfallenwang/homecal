import { PortalUnavailable } from "@homeportal/client";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { portalClient } from "../lib/portal.js";
import { renderDashError } from "../services/dash.js";
import { type Session, sessionFromKey, sessionFromPerson } from "./auth.js";

/**
 * Auth gate for the e-ink dashboard (Phase 22).
 *
 * Like `requireAuth`, except it also accepts the API key in a `?key=` query
 * parameter. A wall-mounted e-reader can only ever supply a URL — its browser
 * cannot set an `x-api-key` header, and a sign-in would expire, which is not
 * something you can re-enter on an e-ink keyboard behind a picture frame.
 *
 * Trade-off, deliberately accepted and confined to this one read-only route:
 * a secret in a URL is weaker than one in a header. It can leak via browser
 * history, `Referer`, or any proxy that logs query strings. Our own
 * `requestLog` records `c.req.path`, which excludes the query string, so the
 * key does not reach our logs — but a fronting proxy may still capture it.
 * Use a dedicated service account for the display and revoke it if the device
 * is lost. A family member signed in to the portal can open it too (Phase 27).
 */
/**
 * Fail as HTML that retries itself. A JSON body would strand the wall display
 * on a dead page — it carries no meta refresh, so the device never asks
 * again and only a manual tap recovers it. Observed in the field.
 */
function dashError(c: Context, status: ContentfulStatusCode, message: string) {
  c.header("Cache-Control", "no-store");
  return c.html(renderDashError({ status, message }), status);
}

export const requireDashAuth = createMiddleware<{
  // biome-ignore lint/style/useNamingConvention: Hono middleware Variables convention
  Variables: { user: Session["user"]; session: Session["session"] };
}>(async (c, next) => {
  // An explicit header always wins over the query parameter.
  const key = c.req.header("x-api-key") ?? c.req.query("key");
  let session: Session | null = null;
  if (key !== undefined) {
    session = await sessionFromKey(key);
  } else {
    try {
      const result = await portalClient().check(c.req.header("cookie"));
      if (result.status === "ok") session = await sessionFromPerson(result.person);
    } catch (err) {
      if (err instanceof PortalUnavailable) return dashError(c, 503, "Sign-in isn't answering");
      throw err;
    }
  }
  if (!session) {
    return dashError(c, 401, "Not authorised");
  }

  c.set("user", session.user);
  c.set("session", session.session);
  return next();
});
