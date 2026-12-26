import { and, eq, sql } from "drizzle-orm";

import { db } from "@/db/client";
import { pendingScans, savedWorks, settings, visits } from "@/db/schema";
import { notAVisitKey, parseIdList } from "@/lib/journal/not-a-visit";
import { seenVisitsKey } from "@/lib/journal/visit-seen";
import { privateWallKey } from "@/lib/wall/local-wall-repository";
import { widgetSettingsKey } from "@/lib/widgets/widget-settings";

import { visitSettingKeys } from "./current-visit";
import { recognitionSyncKey } from "./saved-recognition";
import { readSetting, writeSetting } from "./settings";

export async function claimLocalJournal(source: string, accountOwner: string, claimId: string): Promise<void> {
  if (!source.startsWith("device:") || !accountOwner.startsWith("account:")) {
    throw new Error("Invalid journal claim");
  }
  db.transaction((tx) => {
    // The owner commits with the rows it names, so a relaunch never restores an owner whose journal has moved.
    writeSetting("activeJournalOwner", accountOwner);
    const key = `journalClaim:${source}:${claimId}`;
    if (readSetting(key) === accountOwner) return;
    for (const table of [visits, savedWorks, pendingScans]) {
      const collision =
        tx.get(sql`SELECT 1 FROM ${table} AS source JOIN ${table} AS target ON source.localId = target.localId
        WHERE source.owner = ${source} AND target.owner = ${accountOwner} LIMIT 1`);
      if (collision) throw new Error("Journal ownership collision");
    }
    for (const draftKind of ["labelDraft", "photoDraft", "pendingShare", "albumRecovery"]) {
      const prefix = `${draftKind}:${source}:`;
      const drafts = tx
        .select()
        .from(settings)
        .where(sql`substr(${settings.key}, 1, ${prefix.length}) = ${prefix}`)
        .all();
      for (const draft of drafts) {
        const target = `${draftKind}:${accountOwner}:${draft.key.slice(prefix.length)}`;
        if (readSetting(target) !== undefined) throw new Error("Journal ownership collision");
        tx.update(settings).set({ key: target }).where(eq(settings.key, draft.key)).run();
      }
    }
    // Upload markers move too, or every claimed save would upload its features again. They only record what
    // the server already holds, so an account marker left by an earlier claim and re-upload wins over a collision.
    const markerPrefix = recognitionSyncKey(source, "");
    const markers = tx
      .select()
      .from(settings)
      .where(sql`substr(${settings.key}, 1, ${markerPrefix.length}) = ${markerPrefix}`)
      .all();
    for (const marker of markers) {
      tx.insert(settings)
        .values({ key: recognitionSyncKey(accountOwner, marker.key.slice(markerPrefix.length)), value: marker.value })
        .onConflictDoNothing()
        .run();
      tx.delete(settings).where(eq(settings.key, marker.key)).run();
    }
    // Composite foreign keys cascade ownership to associated saves and captures.
    tx.update(visits).set({ owner: accountOwner }).where(eq(visits.owner, source)).run();
    tx.update(savedWorks).set({ owner: accountOwner }).where(eq(savedWorks.owner, source)).run();
    tx.update(pendingScans).set({ owner: accountOwner }).where(eq(pendingScans.owner, source)).run();
    // The open visit and today's hand-ended one follow the journal; an existing account value on this device wins.
    // This device's pending wrap-up closed after any the account left here, so it replaces that one.
    const sourceVisit = visitSettingKeys(source);
    const accountVisit = visitSettingKeys(accountOwner);
    for (const preference of ["currentVisit", "endedVisit", "wrapUpVisit"]) {
      const sourceKey = `${preference}:${source}`;
      const localId = readSetting(sourceKey);
      if (localId === undefined) continue;
      if (
        tx
          .select()
          .from(visits)
          .where(and(eq(visits.owner, accountOwner), eq(visits.localId, localId)))
          .get()
      ) {
        const carried = tx.insert(settings).values({
          key: `${preference}:${accountOwner}`,
          value: localId,
        });
        if (preference === "wrapUpVisit") {
          carried.onConflictDoUpdate({ target: settings.key, set: { value: localId } }).run();
        } else if (preference === "currentVisit" && readSetting(accountVisit.current) !== undefined) {
          // This phone still owes the displaced visit a review, even after another phone edits it.
          tx.insert(settings)
            .values({ key: accountVisit.displacedPrefix + localId, value: localId })
            .onConflictDoNothing()
            .run();
        } else {
          carried.onConflictDoNothing().run();
        }
      }
      tx.delete(settings).where(eq(settings.key, sourceKey)).run();
    }
    // A hand-picked open visit stays manual only if it became the account's open visit. The account's own flag can
    // outlive its visit, so this one replaces it.
    const manual = readSetting(sourceVisit.manual);
    if (manual !== undefined) {
      if (readSetting(accountVisit.current) === manual) writeSetting(accountVisit.manual, manual);
      tx.delete(settings).where(eq(settings.key, sourceVisit.manual)).run();
    }
    // Visits already opened stay seen and saves set aside as "Not a visit" stay hidden; each id list joins the account's.
    for (const listKey of [seenVisitsKey, notAVisitKey]) {
      const list = readSetting(listKey(source));
      if (list === undefined) continue;
      const target = listKey(accountOwner);
      const ids = new Set([...parseIdList(readSetting(target)), ...parseIdList(list)]);
      writeSetting(target, JSON.stringify([...ids]));
      tx.delete(settings)
        .where(eq(settings.key, listKey(source)))
        .run();
    }
    // The private wall, widget settings, visit view and museum answers on this device are newer than any the account left
    // here, so they replace those; the account publishes the wall once its own wall reads empty.
    for (const preferenceKey of [
      privateWallKey,
      widgetSettingsKey,
      (owner: string) => `visit-view:${owner}`,
      (owner: string) => `venuePick:${owner}`,
      (owner: string) => `notHere:${owner}`,
    ]) {
      const chosen = readSetting(preferenceKey(source));
      if (chosen === undefined) continue;
      writeSetting(preferenceKey(accountOwner), chosen);
      tx.delete(settings)
        .where(eq(settings.key, preferenceKey(source)))
        .run();
    }
    writeSetting(key, accountOwner);
  });
}
