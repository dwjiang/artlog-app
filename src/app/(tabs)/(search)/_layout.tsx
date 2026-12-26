import { Stack } from "expo-router/stack";

import { VisitBand } from "@/components/visits/visit-band";
import { LargeTitleHeader } from "@/constants/theme";
import { useStackScreenOptions } from "@/hooks/use-stack-screen-options";

export default function SearchLayout() {
  const screenOptions = useStackScreenOptions();
  return (
    <>
      <Stack screenOptions={screenOptions}>
        <Stack.Screen name="search" options={{ ...LargeTitleHeader, title: "Search" }} />
      </Stack>
      <VisitBand />
    </>
  );
}
