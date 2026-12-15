import { useEffect, type PropsWithChildren } from "react";
import { StyleSheet } from "react-native";

import { LoadingRing } from "@/components/loading-ring";
import { ThemedText } from "@/components/themed-text";
import { ThemedView } from "@/components/themed-view";
import { Gallery, Spacing } from "@/constants/theme";
import { useDatabaseMigrations } from "@/db/use-database-migrations";
import { addBreadcrumb, reportError } from "@/lib/observability";

/** Holds the app until the local store is migrated; nothing below it touches the database earlier. */
export function DatabaseGate({ children }: PropsWithChildren) {
  const state = useDatabaseMigrations();
  useEffect(() => {
    if (state.status === "failed") reportError(state.error, "database.initialize", { data: state.diagnostics });
    else if (state.status === "ready") addBreadcrumb("database.ready");
  }, [state]);
  if (state.status === "failed") {
    const erasing = state.diagnostics.step === "erase";
    return (
      <ThemedView style={styles.gate}>
        <ThemedText type="subtitle">
          {erasing ? "Could not finish erasing data" : "Could not open the local database"}
        </ThemedText>
        <ThemedText>
          {erasing
            ? "Close Artlog and open it again to retry erasing the data on this iPhone."
            : "Your collection could not be opened. Close Artlog and try opening it again. Your saved data has not been reset."}
        </ThemedText>
        <ThemedText themeColor="textSecondary" selectable>
          {state.error.message}
        </ThemedText>
      </ThemedView>
    );
  }
  if (state.status === "migrating") {
    return (
      <ThemedView style={styles.gate}>
        <LoadingRing accessibilityLabel="Opening your collection" color={Gallery.accent} />
      </ThemedView>
    );
  }
  return children;
}

const styles = StyleSheet.create({
  gate: {
    flex: 1,
    justifyContent: "center",
    padding: Spacing.four,
    gap: Spacing.two,
  },
});
