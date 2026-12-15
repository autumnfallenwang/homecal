import { createMiddleware } from "hono/factory";
import type { AuthEnv } from "./auth.js";

/**
 * Must run after `requireAuth` — assumes `user` is on the context.
 * Returns 403 unless the caller is an admin: a member the portal makes a
 * calendar admin, or a service account given the admin role here.
 */
// biome-ignore lint/suspicious/useAwait: Hono middleware handlers must be async functions
export const requireAdmin = createMiddleware<AuthEnv>(async (c, next) => {
  const user = c.get("user");
  if (!user || user.role !== "admin") {
    return c.json({ error: "Forbidden" }, 403);
  }
  return next();
});
