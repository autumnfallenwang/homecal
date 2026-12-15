// Family members sign in to homeportal (Phase 27). The portal says who is asking and whether they are an admin or a
// member here; homecal keeps its own row per person (services/members.ts). Household devices and other machine
// callers don't use the portal: they keep their `hc_` keys (services/api-keys.ts).

import {
  createPortalClient,
  type PortalClient,
  type PortalEnv,
  portalAuth,
} from "@homeportal/client";
import type { MiddlewareHandler } from "hono";
import { log } from "./logger.js";

/** The web addresses that may send changes: the ones CORS allows. */
export const corsOrigins = process.env.CORS_ORIGINS
  ? process.env.CORS_ORIGINS.split(",").map((o) => o.trim())
  : ["http://localhost:3000"];

let client: PortalClient | null = null;
let check: MiddlewareHandler<PortalEnv> | null = null;

/** The portal client: `check`, `family()` (needs HOMEPORTAL_APP_SECRET) and its web address. */
export function portalClient(): PortalClient {
  if (!client) client = createPortalClient({ app: "homecal" });
  return client;
}

/**
 * The check as Hono middleware: 401 signed out, 403 no access, 503 when the portal doesn't answer, and a change from
 * another site refused. Sets `c.get("person")`.
 */
export function portalCheck(): MiddlewareHandler<PortalEnv> {
  if (!check)
    check = portalAuth({
      app: "homecal",
      client: portalClient(),
      origins: corsOrigins,
      onUnavailable: (err) =>
        log.warn({ event: "portal.unavailable", err }, "the portal couldn't be asked"),
    });
  return check;
}

/** Tests stand in for the portal (tests/helpers/portal.ts). `null` goes back to the real one. */
export function usePortalClient(next: PortalClient | null): void {
  client = next;
  check = null;
}
