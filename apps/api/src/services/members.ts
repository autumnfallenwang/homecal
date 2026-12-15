// Family members and the portal (Phase 27). homeportal keeps who is in the family and who may open the calendar;
// homecal keeps one `users` row per member, because events, assignments, logs and routines point at those rows (and
// deleting a row would delete them). So a row is never deleted here:
//
//   - a portal person is linked to the member row with their email (a row from before the portal), or gets a new row;
//   - name and email follow the portal, so reminders go where the portal says;
//   - someone the portal no longer lists for the calendar, or has paused, becomes inactive: hidden from pickers, no
//     reminders or digests. They come back as they were if the portal lists them again.
//
// Members who never open the calendar are still on its events, so this runs from the portal's family list (with
// HOMEPORTAL_APP_SECRET): at boot and every few minutes. A person who opens the calendar first is linked there too.

import type { FamilyMember, PortalPerson } from "@homeportal/client";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { users } from "../db/schema.js";
import { log } from "../lib/logger.js";
import { portalClient } from "../lib/portal.js";

export type UserRow = typeof users.$inferSelect;

/** The portal's role as homecal reads it: its "admin", or a plain member ("user"). */
export function roleOf(person: { role: string | null }): "admin" | "user" {
  return person.role === "admin" ? "admin" : "user";
}

/** Colors for a member the portal adds, in order; the first one nobody has yet. */
const NEW_MEMBER_COLORS = [
  "#c2410c",
  "#0f766e",
  "#7c3aed",
  "#be185d",
  "#15803d",
  "#1d4ed8",
  "#a16207",
];

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Two first sightings at once (a page asks several things; the sync runs) must not make two rows. */
async function lockMembers(tx: Tx): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('homecal.members'))`);
}

const normalize = (email: string) => email.trim().toLowerCase();

/**
 * This person's row, made current: by portal ID; else the member row from before the portal with their email; else a
 * new one. Returns null only if their email belongs to a service account (logged).
 */
async function upsertMember(tx: Tx, person: FamilyMember | (PortalPerson & { active?: boolean })) {
  const active = person.active ?? true;
  const email = normalize(person.email);
  // Kept for the admin's Family tab; every request is decided by the portal's answer, not this.
  const role = roleOf(person);
  const [found] = await tx.select().from(users).where(eq(users.personId, person.id));
  if (found) {
    if (
      found.name !== person.name ||
      found.email !== email ||
      found.active !== active ||
      found.role !== role
    ) {
      const [updated] = await tx
        .update(users)
        .set({ name: person.name, email, active, role, updatedAt: new Date() })
        .where(eq(users.id, found.id))
        .returning();
      return { row: updated ?? found, change: "updated" as const };
    }
    return { row: found, change: null };
  }

  const [old] = await tx
    .select()
    .from(users)
    .where(and(isNull(users.personId), eq(sql`lower(${users.email})`, email)));
  if (old) {
    if (old.isService) {
      log.warn(
        { event: "members.email_is_a_service", person_id: person.id, user_id: old.id },
        "a portal person has a service account's email",
      );
      return null;
    }
    const [linked] = await tx
      .update(users)
      .set({ personId: person.id, name: person.name, email, active, role, updatedAt: new Date() })
      .where(eq(users.id, old.id))
      .returning();
    return { row: linked ?? old, change: "linked" as const };
  }

  const taken = new Set(
    (await tx.select({ color: users.color }).from(users)).map((r) => r.color.toLowerCase()),
  );
  const color = NEW_MEMBER_COLORS.find((c) => !taken.has(c)) ?? NEW_MEMBER_COLORS[0];
  const [created] = await tx
    .insert(users)
    .values({ personId: person.id, name: person.name, email, color, role, active })
    .returning();
  if (!created) throw new Error("users insert returned nothing");
  return { row: created, change: "added" as const };
}

function logChange(change: "updated" | "linked" | "added" | null, row: UserRow, personId: string) {
  if (change === "linked" || change === "added")
    log.info(
      { event: `members.${change}`, user_id: row.id, person_id: personId },
      change === "linked"
        ? "a member from before the portal linked"
        : "a member added from the portal",
    );
}

/** The row behind a request the portal let through, linking or adding it on a first sighting. */
export async function memberFor(person: PortalPerson): Promise<UserRow | null> {
  const [found] = await db.select().from(users).where(eq(users.personId, person.id));
  const current =
    found?.active &&
    found.name === person.name &&
    found.email === normalize(person.email) &&
    found.role === roleOf(person);
  if (found && current) return found;
  return db.transaction(async (tx) => {
    await lockMembers(tx);
    const result = await upsertMember(tx, person);
    if (!result) return null;
    logChange(result.change, result.row, person.id);
    return result.row;
  });
}

export interface SyncResult {
  listed: number;
  linked: number;
  added: number;
  updated: number;
  deactivated: number;
}

/**
 * Bring every member row in line with the portal's family list. Throws when the list can't be read; then nothing is
 * changed (a portal outage must not hide the family).
 */
export async function syncFamily(
  readFamily: () => Promise<FamilyMember[]> = () => portalClient().family(),
): Promise<SyncResult> {
  const family = await readFamily();
  const result: SyncResult = {
    listed: family.length,
    linked: 0,
    added: 0,
    updated: 0,
    deactivated: 0,
  };
  await db.transaction(async (tx) => {
    await lockMembers(tx);
    const seen = new Set<string>();
    for (const person of family) {
      const done = await upsertMember(tx, person);
      if (!done) continue;
      seen.add(done.row.id);
      if (done.change) result[done.change] += 1;
      logChange(done.change, done.row, person.id);
    }
    // Everyone else who isn't a service account: the portal doesn't give them the calendar (any more).
    const others = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.isService, false), eq(users.active, true)));
    const gone = others.filter((r) => !seen.has(r.id)).map((r) => r.id);
    for (const id of gone) {
      await tx.update(users).set({ active: false, updatedAt: new Date() }).where(eq(users.id, id));
      log.info(
        { event: "members.deactivated", user_id: id },
        "no longer in the portal's family list",
      );
    }
    result.deactivated = gone.length;
  });
  return result;
}

const SYNC_EVERY_MS = 5 * 60_000;

/** At boot, then every five minutes. A failed read is logged and changes nothing. */
export function startFamilySync(): void {
  const run = () =>
    syncFamily().then(
      (r) => log.info({ event: "members.synced", ...r }, "family list read"),
      (err) => log.warn({ event: "members.sync_failed", err }, "family list couldn't be read"),
    );
  void run();
  setInterval(() => void run(), SYNC_EVERY_MS).unref();
}
