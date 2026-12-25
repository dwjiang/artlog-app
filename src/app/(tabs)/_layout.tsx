import { useNavigation, type NativeStackNavigationProp } from "expo-router";
import { NativeTabs } from "expo-router/native-tabs";
import { getFocusedRouteNameFromRoute, useRoute, type ParamListBase } from "expo-router/react-navigation";
import { useEffect, useState } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MiniPlayer } from "@/components/audio/mini-player";
import { TabBarVisibility } from "@/components/tab-bar-visibility";
import { VisitBandLayout } from "@/components/visits/visit-band";
import { TabTitles } from "@/constants/tabs";
import { Gallery } from "@/constants/theme";
import { useHasListeningTrack } from "@/lib/audio/use-listening";
import { addBreadcrumb } from "@/lib/observability";
import { countBadge, UnseenNotificationCount, useWatchUnseenNotifications } from "@/lib/social/unseen-notifications";

export const unstable_settings = {
  anchor: "(home)",
};

export default function TabsLayout() {
  const navigation = useNavigation<NativeStackNavigationProp<ParamListBase>>();
  const searching = getFocusedRouteNameFromRoute(useRoute()) === "(search)";
  const [covered, setCovered] = useState(false);
  useEffect(() => navigation.addListener("transitionEnd", ({ data }) => setCovered(data.closing)), [navigation]);
  const hasTrack = useHasListeningTrack();
  const [listening, setListening] = useState(hasTrack);
  // Adding or removing the accessory under another page makes UIKit move the open search field out of the tab bar.
  if (listening !== hasTrack && !(searching && covered)) setListening(hasTrack);
  const [hiders, setHiders] = useState(0);
  const hidden = hiders > 0;
  const accessoryConfigured = !hidden && listening;
  useEffect(() => {
    // A committed React configuration, not an observation of the native transition.
    addBreadcrumb("navigation.native_tabs.configuration", {
      tab_bar_hidden: hidden,
      audio_accessory_configured: accessoryConfigured,
    });
  }, [hidden, accessoryConfigured]);
  const unseen = useWatchUnseenNotifications();
  const unseenBadge = countBadge(unseen);
  // Outside the tabs' own safe areas, which the visit band extends.
  const { top } = useSafeAreaInsets();
  return (
    <UnseenNotificationCount value={unseen}>
      <VisitBandLayout value={{ windowTop: top, tabBarHidden: hidden }}>
        <TabBarVisibility value={setHiders}>
          <NativeTabs
            minimizeBehavior="never"
            // Where tabs can become a sidebar (the open iPhone Duo), they must: the wide tab bar there shows only Search.
            preferredPlacement="sidebar"
            hidden={hidden}
            tintColor={Gallery.accent}
            backgroundColor={Gallery.groupedBackground}
          >
            {accessoryConfigured && (
              <NativeTabs.BottomAccessory>
                <MiniPlayer />
              </NativeTabs.BottomAccessory>
            )}
            <NativeTabs.Trigger name="(home)">
              <NativeTabs.Trigger.Label>{TabTitles["(home)"]}</NativeTabs.Trigger.Label>
              <NativeTabs.Trigger.Icon sf={{ default: "house", selected: "house.fill" }} />
              {unseenBadge && <NativeTabs.Trigger.Badge>{unseenBadge}</NativeTabs.Trigger.Badge>}
            </NativeTabs.Trigger>
            <NativeTabs.Trigger name="(explore)">
              <NativeTabs.Trigger.Label>{TabTitles["(explore)"]}</NativeTabs.Trigger.Label>
              <NativeTabs.Trigger.Icon sf={{ default: "safari", selected: "safari.fill" }} />
            </NativeTabs.Trigger>
            <NativeTabs.Trigger name="(scan)">
              <NativeTabs.Trigger.Label>{TabTitles["(scan)"]}</NativeTabs.Trigger.Label>
              <NativeTabs.Trigger.Icon sf="camera.viewfinder" />
            </NativeTabs.Trigger>
            <NativeTabs.Trigger name="(collection)">
              <NativeTabs.Trigger.Label>{TabTitles["(collection)"]}</NativeTabs.Trigger.Label>
              <NativeTabs.Trigger.Icon
                sf={{
                  default: "square.grid.2x2",
                  selected: "square.grid.2x2.fill",
                }}
              />
            </NativeTabs.Trigger>
            <NativeTabs.Trigger name="(search)" role="search">
              <NativeTabs.Trigger.Label>{TabTitles["(search)"]}</NativeTabs.Trigger.Label>
            </NativeTabs.Trigger>
          </NativeTabs>
        </TabBarVisibility>
      </VisitBandLayout>
    </UnseenNotificationCount>
  );
}
