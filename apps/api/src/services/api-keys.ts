// `hc_` keys: household devices, the wall display and other machine callers (Phase 27).
//
// Better Auth's apiKey plugin made and stored every key there was. These read and write them exactly as it did, so
// no device needed a new key: the same code checked homeparentcontrol's keys beside Better Auth's for a day, with no
// disagreement, before it became the check there.

import { createHash, randomInt } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { apikeys, users } from "../db/schema.js";

/** Better Auth 1.4.19's `defaultKeyHasher`: SHA-256, base64url without padding (43 characters). */
export const hashApiKey = (key: string) => createHash("sha256").update(key).digest("base64url");

/** As Better Auth made them: the prefix, then 64 letters (about 365 bits). */
const KEY_LENGTH = 64;
// biome-ignore lint/security/noSecrets: the alphabet keys are drawn from, not a secret
const LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
export const DEFAULT_PREFIX = "hc_";

/** Better Auth refused a key shorter than its key length before looking it up. */
const MIN_LENGTH = KEY_LENGTH;

export type UserRow = typeof users.$inferSelect;

/**
 * The enabled, unexpired key behind this `x-api-key` value, and its account — or null. A banned account's keys don't
 * work. Each use is stamped on the key (`lastRequest`), as Better Auth did.
 */
export async function findApiKey(
  presented: string | undefined,
  now = new Date(),
): Promise<{ keyId: string; user: UserRow } | null> {
  if (!presented || presented.length < MIN_LENGTH) return null;
  const [row] = await db
    .select({ key: apikeys, user: users })
    .from(apikeys)
    .innerJoin(users, eq(users.id, apikeys.userId))
    .where(eq(apikeys.key, hashApiKey(presented)))
    .limit(1);
  if (!row?.key.enabled) return null;
  if (row.key.expiresAt && now.getTime() > row.key.expiresAt.getTime()) return null;
  if (row.user.banned) return null;
  await db.update(apikeys).set({ lastRequest: now }).where(eq(apikeys.id, row.key.id));
  return { keyId: row.key.id, user: row.user };
}

export interface MintedKey {
  id: string;
  name: string | null;
  /** The key itself. Returned ONCE; only its hash is stored. */
  key: string;
  start: string | null;
  prefix: string | null;
  userId: string;
  expiresAt: Date | null;
  createdAt: Date;
}

/** A new key for `userId`, stored as Better Auth stored one (hash, first 6 characters, no rate limit). */
export async function mintApiKey(input: {
  userId: string;
  name: string;
  prefix?: string | undefined;
  expiresAt?: Date | null | undefined;
}): Promise<MintedKey> {
  const prefix = input.prefix ?? DEFAULT_PREFIX;
  let key = prefix;
  for (let i = 0; i < KEY_LENGTH; i++) key += LETTERS[randomInt(LETTERS.length)];
  const [row] = await db
    .insert(apikeys)
    .values({
      name: input.name,
      start: key.slice(0, 6),
      prefix,
      key: hashApiKey(key),
      userId: input.userId,
      enabled: true,
      rateLimitEnabled: false,
      requestCount: 0,
      expiresAt: input.expiresAt ?? null,
    })
    .returning();
  if (!row) throw new Error("apikeys insert returned nothing");
  return {
    id: row.id,
    name: row.name,
    key,
    start: row.start,
    prefix: row.prefix,
    userId: row.userId,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
  };
}
