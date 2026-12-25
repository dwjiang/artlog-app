import { Stack } from "expo-router/stack";

import { VisitBand } from "@/components/visits/visit-band";
import { TabTitles } from "@/constants/tabs";
import { ScrollTitleHeader } from "@/constants/theme";
import { useStackScreenOptions } from "@/hooks/use-stack-screen-options";

export default function ExploreLayout() {
  const screenOptions = useStackScreenOptions();
  return (
    <>
      <Stack screenOptions={screenOptions}>
        {/* The screen draws its own title; the bar keeps only the city chip and its buttons. */}
        <Stack.Screen name="explore" options={{ ...ScrollTitleHeader, title: TabTitles["(explore)"] }} />
      </Stack>
      <VisitBand />
    </>
  );
}
