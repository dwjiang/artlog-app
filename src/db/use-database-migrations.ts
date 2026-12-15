import { useEffect, useState } from "react";

import { eraseLocalData, hasPendingErase, onEraseFailure } from "@/lib/account/erase-local-data";
import { initializeOwner } from "@/lib/account/owner-store";
import { getInstallationId } from "@/lib/installation-storage";

import { db, describeDatabase } from "./client";
import { appliedMigrationCount, bundledMigrationCount, migrateDatabase } from "./migrate-database";
import { getSetting } from "./repos/settings";

export type MigrationState =
  | { status: "migrating" }
  | { status: "ready" }
  | { status: "failed"; error: Error; diagnostics: Record<string, string | number | null> };

// DatabaseGate prevents reads until the pending migrations have been applied.
export function useDatabaseMigrations(): MigrationState {
  const [state, setState] = useState<MigrationState>({ status: "migrating" });
  useEffect(() => {
    let active = true;
    let applied: number | null = null;
    function fail(step: string, error: unknown) {
      if (!active) return;
      setState({
        status: "failed",
        error: error instanceof Error ? error : new Error(String(error)),
        diagnostics: { step, applied_migrations: applied, bundled_migrations: bundledMigrationCount },
      });
    }
    let unsubscribe: (() => void) | undefined;
    async function initialize() {
      let step = "installation_id";
      try {
        const installationId = getInstallationId();
        applied = appliedMigrationCount(db);
        await migrateDatabase(db, installationId, (next) => {
          step = next;
        });
        if (!active) return;
        step = "erase";
        if (hasPendingErase()) {
          await eraseLocalData();
        } else {
          step = "owner_setting";
          const stored = await getSetting("activeJournalOwner");
          if (!active) return;
          step = "owner_restore";
          initializeOwner(installationId, stored);
        }
        if (!active) return;
        unsubscribe = onEraseFailure((error) => fail("erase", error));
        if (__DEV__) console.debug("Local database ready", describeDatabase());
        setState({ status: "ready" });
      } catch (error) {
        fail(step, error);
      }
    }
    void initialize();
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);
  return state;
}
