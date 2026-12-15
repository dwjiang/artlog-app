import { and, eq, like } from "drizzle-orm";

import { db } from "@/db/client";
import { settings } from "@/db/schema";

export async function getSetting(key: string): Promise<string | undefined> {
  const row = db.select({ value: settings.value }).from(settings).where(eq(settings.key, key)).get();
  return row?.value;
}

export async function listSettings(prefix: string): Promise<{ key: string; value: string }[]> {
  const rows = await db
    .select()
    .from(settings)
    .where(like(settings.key, `${prefix}%`));
  return rows.filter((row) => row.key.startsWith(prefix));
}

export async function setSetting(key: string, value: string): Promise<void> {
  await db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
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

export async function takeSetting(key: string): Promise<string | undefined> {
  const row = db.delete(settings).where(eq(settings.key, key)).returning({ value: settings.value }).get();
  return row?.value;
}
