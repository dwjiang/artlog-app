import { and, eq, inArray, like } from "drizzle-orm";

import { db } from "@/db/client";
import { settings } from "@/db/schema";

/** Synchronous, so it can run inside a transaction and in code that must not wait. */
export function readSetting(key: string): string | undefined {
  return db.select({ value: settings.value }).from(settings).where(eq(settings.key, key)).get()?.value;
}

/** Synchronous, like `readSetting`. */
export function writeSetting(key: string, value: string): void {
  db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } }).run();
}

/** Removes the keys that hold `value`; synchronous, like `readSetting`. */
export function dropSettings(keys: string[], value: string): void {
  db.delete(settings)
    .where(and(inArray(settings.key, keys), eq(settings.value, value)))
    .run();
}

export async function getSetting(key: string): Promise<string | undefined> {
  return readSetting(key);
}

export async function listSettings(prefix: string): Promise<{ key: string; value: string }[]> {
  const rows = await db
    .select()
    .from(settings)
    .where(like(settings.key, `${prefix}%`));
  return rows.filter((row) => row.key.startsWith(prefix));
}

export async function setSetting(key: string, value: string): Promise<void> {
  writeSetting(key, value);
}

/** Stores `value` only while `key` still holds `expected` (`undefined`: unset), and returns what it holds afterwards. */
export async function compareAndSetSetting(
  key: string,
  expected: string | undefined,
  value: string,
): Promise<string | undefined> {
  if (expected === undefined) {
    await db.insert(settings).values({ key, value }).onConflictDoNothing();
  } else {
    await db
      .update(settings)
      .set({ value })
      .where(and(eq(settings.key, key), eq(settings.value, expected)));
  }
  return getSetting(key);
}

export async function removeSetting(key: string): Promise<void> {
  await db.delete(settings).where(eq(settings.key, key));
}
