import { createMiddleware } from "hono/factory";
import type { HouseholdDeviceRow } from "../services/household-devices.js";

import { type Session, sessionFromKey } from "./auth.js";

/**
 * Auth gate for calls made by a household device (Phase 23–24).
 *
 * The device authenticates with its own `hc_` key in `x-api-key`; the session's
 * `id` is the key's id, so the device is the one whose `apikeyId` matches. A valid key that
 * belongs to no device (a family member's key, another app's key) is 403: only
 * registered devices may sync. Every authenticated request is a check-in.
 */
export const requireDeviceAuth = createMiddleware<{
  // biome-ignore lint/style/useNamingConvention: Hono middleware Variables convention
  Variables: { user: Session["user"]; session: Session["session"]; device: HouseholdDeviceRow };
}>(async (c, next) => {
  const session = await sessionFromKey(c.req.header("x-api-key"));
  if (!session) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const { findDeviceByApiKeyId, recordCheckIn } = await import("../services/household-devices.js");
  const device = await findDeviceByApiKeyId(session.session.id);
  if (!device) {
    return c.json({ error: "This key is not registered to a device", code: "NOT_A_DEVICE" }, 403);
  }
  await recordCheckIn(device);

  c.set("user", session.user);
  c.set("session", session.session);
  c.set("device", device);
  return next();
});
