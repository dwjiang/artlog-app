import { Stack } from "expo-router/stack";

import { VisitBand } from "@/components/visits/visit-band";
import { ScrollTitleHeader } from "@/constants/theme";
import { useStackScreenOptions } from "@/hooks/use-stack-screen-options";

export const unstable_settings = {
  anchor: "collection",
};

export default function CollectionLayout() {
  const screenOptions = useStackScreenOptions();
  return (
    <>
      <Stack screenOptions={screenOptions}>
        <Stack.Screen name="collection" options={{ title: "Collection", headerShown: false }} />
        <Stack.Screen name="visit-place" options={ScrollTitleHeader} />
      </Stack>
      <VisitBand />
    </>
  );
}
