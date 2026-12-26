import { Stack } from "expo-router/stack";

import { VisitBand } from "@/components/visits/visit-band";
import { useStackScreenOptions } from "@/hooks/use-stack-screen-options";

export default function ScanLayout() {
  const screenOptions = useStackScreenOptions();
  return (
    <>
      <Stack screenOptions={screenOptions}>
        <Stack.Screen name="scan" options={{ title: "Scan", headerShown: false }} />
      </Stack>
      <VisitBand onCamera beforeVisit />
    </>
  );
}
