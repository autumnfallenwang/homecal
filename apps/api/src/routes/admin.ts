import { randomBytes } from "node:crypto";
import {
  createApiKeyInputSchema,
  createServiceAccountSchema,
  updateDigestSettingsSchema,
  updateMemberSchema,
  updateReminderDeliverySchema,
  updateServiceAccountSchema,
} from "@homecal/shared";
import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "../db/index.js";
import { apikeys, users } from "../db/schema.js";
import type { Session } from "../middleware/auth.js";
import { requireAuth } from "../middleware/auth.js";
import { requireAdmin } from "../middleware/require-admin.js";
import { mintApiKey } from "../services/api-keys.js";
import { renderDigestPrintPage } from "../services/digest.js";
import { buildTodayDigestEvents, dispatchDigest } from "../services/digest-scheduler.js";
import {
  getDigestRecipients,
  getOrCreateDigestSettings,
  saveDigestSettings,
  setDigestRecipients,
} from "../services/digest-settings.js";
import { HOME_DEVICES_EMAIL } from "../services/household-devices.js";
import { adminDevicesApp } from "./admin-devices.js";
import { adminRoutinesApp } from "./admin-routines.js";

export const adminApp = new Hono<{
  // biome-ignore lint/style/useNamingConvention: Hono middleware Variables convention
  Variables: { user: Session["user"]; session: Session["session"] };
}>();

adminApp.use(requireAuth);
adminApp.use(requireAdmin);

// Phase 23 — household devices (Kindle, speaker phones). Mounted here so the
// routes share this app's single requireAuth + requireAdmin gate.
adminApp.route("/devices", adminDevicesApp);
// Phase 25 — routines (wake-ups, bedtime), held by speakers.
adminApp.route("/routines", adminRoutinesApp);

// ─── Family members (Phase 27) ────────────────────────────────────────────
// Members come from homeportal (services/members.ts): their name, email, role
// and access are changed there. Here an admin sees them, with the color the
// calendar shows them in, which stays homecal's.

// GET /api/admin/members — every member row, active or not
adminApp.get("/members", async (c) => {
  const rows = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      role: users.role,
      color: users.color,
      active: users.active,
      personId: users.personId,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.isService, false))
    .orderBy(asc(users.name));
  return c.json(rows.map(({ personId, ...row }) => ({ ...row, linked: personId !== null })));
});

// PATCH /api/admin/members/:id — the member's color
adminApp.patch("/members/:id", async (c) => {
  const parsed = updateMemberSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: "Validation failed", details: parsed.error.issues }, 400);
  }
  const [row] = await db
    .update(users)
    .set({ color: parsed.data.color, updatedAt: new Date() })
    .where(and(eq(users.id, c.req.param("id")), eq(users.isService, false)))
    .returning({ id: users.id, color: users.color });
  if (!row) return c.json({ error: "Member not found" }, 404);
  return c.json(row);
});

// ─── API keys (Phase 16 task 70) ──────────────────────────────────────────
// Admin-only routes that mint long-lived service keys owned by a specific
// target user (services/api-keys.ts). The plaintext key is returned once on
// creation and never again.

// POST /api/admin/api-keys — create a key owned by `userId`
adminApp.post("/api-keys", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = createApiKeyInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Validation failed", details: parsed.error.issues }, 400);
  }

  const { name, userId, prefix, expiresInDays } = parsed.data;

  const target = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!target) {
    return c.json({ error: "User not found" }, 404);
  }

  try {
    const created = await mintApiKey({
      name,
      userId,
      prefix,
      expiresAt: expiresInDays ? new Date(Date.now() + expiresInDays * 86_400_000) : null,
    });
    return c.json({
      id: created.id,
      name: created.name,
      key: created.key, // plaintext — returned once
      start: created.start,
      prefix: created.prefix,
      userId: created.userId,
      expiresAt: created.expiresAt,
      createdAt: created.createdAt,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to create API key";
    return c.json({ error: message }, 500);
  }
});

// GET /api/admin/api-keys?userId=<optional> — list masked keys (no plaintext)
adminApp.get("/api-keys", async (c) => {
  const url = new URL(c.req.url);
  const filterUserId = url.searchParams.get("userId");

  const where = filterUserId ? eq(apikeys.userId, filterUserId) : undefined;
  const rows = await db
    .select({
      id: apikeys.id,
      name: apikeys.name,
      start: apikeys.start,
      prefix: apikeys.prefix,
      userId: apikeys.userId,
      enabled: apikeys.enabled,
      requestCount: apikeys.requestCount,
      createdAt: apikeys.createdAt,
      expiresAt: apikeys.expiresAt,
      lastRequest: apikeys.lastRequest,
    })
    .from(apikeys)
    .where(where)
    .orderBy(desc(apikeys.createdAt));

  return c.json(rows);
});

// DELETE /api/admin/api-keys/:id — revoke a key
adminApp.delete("/api-keys/:id", async (c) => {
  const id = c.req.param("id");

  const existing = await db.query.apikeys.findFirst({ where: eq(apikeys.id, id) });
  if (!existing) {
    return c.json({ error: "API key not found" }, 404);
  }

  await db.delete(apikeys).where(eq(apikeys.id, id));
  return c.json({ ok: true });
});

// POST /api/admin/api-keys/:id/rotate — mint a fresh key for the same user
// + name. Does NOT delete the old key — the admin is expected to migrate the
// calling app first, then revoke the old key explicitly. This grace-period
// behavior keeps rotation predictable without scheduled-deletion complexity.
adminApp.post("/api-keys/:id/rotate", async (c) => {
  const id = c.req.param("id");

  const existing = await db.query.apikeys.findFirst({ where: eq(apikeys.id, id) });
  if (!existing) {
    return c.json({ error: "API key not found" }, 404);
  }

  // Preserve the original key's lifespan — rotation starts a new clock with
  // the same total duration. Never-expiring keys rotate into never-expiring.
  let expiresAt: Date | null = null;
  if (existing.expiresAt && existing.createdAt) {
    const lifespanMs = existing.expiresAt.getTime() - existing.createdAt.getTime();
    if (lifespanMs > 0) expiresAt = new Date(Date.now() + lifespanMs);
  }

  try {
    const created = await mintApiKey({
      name: existing.name ?? "rotated",
      userId: existing.userId,
      prefix: existing.prefix ?? undefined,
      expiresAt,
    });
    return c.json({
      id: created.id,
      name: created.name,
      key: created.key,
      start: created.start,
      prefix: created.prefix,
      userId: created.userId,
      expiresAt: created.expiresAt,
      createdAt: created.createdAt,
      // Echo the predecessor so the UI can highlight which key was rotated.
      rotatedFromId: existing.id,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to rotate API key";
    return c.json({ error: message }, 500);
  }
});

// ─── Service accounts (Phase 17 task 74) ──────────────────────────────────
// Admin-only routes for "machine" user records (isService = true). Their
// credential is the API key minted under them via /api/admin/api-keys.

// GET /api/admin/service-accounts — list service accounts with their API keys
adminApp.get("/service-accounts", async (c) => {
  const svcUsers = await db
    .select({
      id: users.id,
      name: users.name,
      role: users.role,
      banned: users.banned,
      color: users.color,
      createdAt: users.createdAt,
    })
    .from(users)
    // The "Home devices" account owns per-device keys, which are managed on the
    // Devices tab — listing it here would invite rotating them out of band.
    .where(and(eq(users.isService, true), ne(users.email, HOME_DEVICES_EMAIL)))
    .orderBy(asc(users.name));

  if (svcUsers.length === 0) {
    return c.json([]);
  }

  const keys = await db
    .select({
      id: apikeys.id,
      name: apikeys.name,
      prefix: apikeys.prefix,
      start: apikeys.start,
      userId: apikeys.userId,
      enabled: apikeys.enabled,
      requestCount: apikeys.requestCount,
      lastRequest: apikeys.lastRequest,
      createdAt: apikeys.createdAt,
      expiresAt: apikeys.expiresAt,
    })
    .from(apikeys)
    .where(
      inArray(
        apikeys.userId,
        svcUsers.map((u) => u.id),
      ),
    )
    .orderBy(desc(apikeys.createdAt));

  const byUser = new Map<string, typeof keys>();
  for (const k of keys) {
    const list = byUser.get(k.userId) ?? [];
    list.push(k);
    byUser.set(k.userId, list);
  }

  return c.json(svcUsers.map((user) => ({ user, keys: byUser.get(user.id) ?? [] })));
});

// POST /api/admin/service-accounts — create a service account
adminApp.post("/service-accounts", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = createServiceAccountSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Validation failed", details: parsed.error.issues }, 400);
  }

  const { name, role, color } = parsed.data;
  // Synthetic email so the service account never collides with real family
  // member addresses. The .homecal.local TLD is reserved for internal use.
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "service";
  const email = `${slug}-${randomBytes(4).toString("hex")}@service.homecal.local`;

  const [user] = await db
    .insert(users)
    .values({ name, email, role, color: color ?? "#6b7280", isService: true })
    .returning();
  if (!user) return c.json({ error: "Failed to create service account" }, 500);
  return c.json({
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    color: user.color,
    isService: true,
    createdAt: user.createdAt,
  });
});

/** A service account's row, or null — never a member's, and never "Home devices" (the Devices tab owns it). */
async function serviceAccount(id: string) {
  const row = await db.query.users.findFirst({
    where: and(eq(users.id, id), eq(users.isService, true), ne(users.email, HOME_DEVICES_EMAIL)),
  });
  return row ?? null;
}

// PATCH /api/admin/service-accounts/:id — name, color, admin role, paused
adminApp.patch("/service-accounts/:id", async (c) => {
  const parsed = updateServiceAccountSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: "Validation failed", details: parsed.error.issues }, 400);
  }
  if (!(await serviceAccount(c.req.param("id")))) {
    return c.json({ error: "Service account not found" }, 404);
  }
  const { active, ...rest } = parsed.data;
  const [row] = await db
    .update(users)
    .set({
      ...rest,
      // Paused = banned: its keys stop working (services/api-keys.ts).
      ...(active === undefined
        ? {}
        : { banned: !active, banReason: active ? null : "Service account paused" }),
      updatedAt: new Date(),
    })
    .where(eq(users.id, c.req.param("id")))
    .returning({
      id: users.id,
      name: users.name,
      role: users.role,
      banned: users.banned,
      color: users.color,
      createdAt: users.createdAt,
    });
  return c.json(row);
});

// DELETE /api/admin/service-accounts/:id — the account and its keys
adminApp.delete("/service-accounts/:id", async (c) => {
  if (!(await serviceAccount(c.req.param("id")))) {
    return c.json({ error: "Service account not found" }, 404);
  }
  await db.delete(users).where(eq(users.id, c.req.param("id")));
  return c.json({ ok: true });
});

// ─── Daily digest (Phase 21) — admin-configured family digest ───

async function digestConfigResponse() {
  const settings = await getOrCreateDigestSettings();
  const recipients = await getDigestRecipients();
  return {
    enabled: settings.enabled,
    sendAt: settings.sendAt,
    timezone: settings.timezone,
    lastSentOn: settings.lastSentOn,
    recipientIds: recipients.map((r) => r.id),
  };
}

// GET /digest — current config + recipient list
adminApp.get("/digest", async (c) => {
  return c.json(await digestConfigResponse());
});

// PATCH /digest — update config and/or recipients
adminApp.patch("/digest", async (c) => {
  const body = await c.req.json();
  const parsed = updateDigestSettingsSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Validation failed", details: parsed.error.issues }, 400);
  }

  const { enabled, sendAt, timezone, recipientIds } = parsed.data;
  if (enabled !== undefined || sendAt !== undefined || timezone !== undefined) {
    await saveDigestSettings({ enabled, sendAt, timezone });
  }
  if (recipientIds !== undefined) {
    await setDigestRecipients(recipientIds);
  }

  return c.json(await digestConfigResponse());
});

// POST /digest/test — send the digest now, ignoring schedule + dedup
adminApp.post("/digest/test", async (c) => {
  const result = await dispatchDigest();
  return c.json(result);
});

// GET /digest/print — a printable HTML page of today's digest (opens in a new
// tab and auto-opens the print dialog). Same content as the email.
adminApp.get("/digest/print", async (c) => {
  const settings = await getOrCreateDigestSettings();
  const now = new Date();
  const events = await buildTodayDigestEvents(settings.timezone, now);
  return c.html(renderDigestPrintPage({ events, tz: settings.timezone, now }));
});

// ─── Reminder delivery (Phase 26) — how each member gets event reminders ───

// GET /reminder-delivery — every family member's channels
adminApp.get("/reminder-delivery", async (c) => {
  const rows = await db
    .select({ userId: users.id, reminderDelivery: users.reminderDelivery })
    .from(users)
    .where(eq(users.isService, false));
  return c.json(rows);
});

// PATCH /users/:id/reminder-delivery — e.g. ["speaker"] for a kid without a phone
adminApp.patch("/users/:id/reminder-delivery", async (c) => {
  const targetUserId = c.req.param("id");
  const target = /^[0-9a-f-]{36}$/.test(targetUserId)
    ? await db.query.users.findFirst({ where: eq(users.id, targetUserId) })
    : undefined;
  if (!target || target.isService) {
    return c.json({ error: "User not found" }, 404);
  }
  const body = await c.req.json().catch(() => null);
  const parsed = updateReminderDeliverySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Validation failed", details: parsed.error.issues }, 400);
  }
  const reminderDelivery = [...new Set(parsed.data.reminderDelivery)];
  await db.update(users).set({ reminderDelivery }).where(eq(users.id, targetUserId));
  return c.json({ userId: targetUserId, reminderDelivery });
});
