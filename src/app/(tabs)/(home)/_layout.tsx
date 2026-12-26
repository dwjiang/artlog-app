import { Stack } from "expo-router/stack";
import { useState } from "react";

import { HOME_TITLE } from "@/components/social/home-screen";
import { NowCardScrolledAway } from "@/components/visits/now-card";
import { VisitBand } from "@/components/visits/visit-band";
import { ScrollTitleHeader } from "@/constants/theme";
import { useStackScreenOptions } from "@/hooks/use-stack-screen-options";

export default function HomeLayout() {
  const screenOptions = useStackScreenOptions();
  const [nowCardAway, setNowCardAway] = useState(false);
  return (
    <NowCardScrolledAway value={setNowCardAway}>
      <Stack screenOptions={screenOptions}>
        {/* The screen draws its own title; the bar keeps only the feed menu and its buttons. */}
        <Stack.Screen name="index" options={{ ...ScrollTitleHeader, title: HOME_TITLE }} />
      </Stack>
      {/* Home carries the visit on its Now card until the card scrolls away. */}
      {nowCardAway && <VisitBand beforeVisit />}
    </NowCardScrolledAway>
  );
}
