import { useQuery } from "convex/react";
import { router, usePathname } from "expo-router";
import { useEffect } from "react";

import { profileSetupRoute, takeProfileSetupOfferFor, useProfileSetupOffer } from "@/lib/account/profile-setup-offer";
import { useDeviceReady } from "@/lib/use-device-ready";

import { api } from "../../../convex/_generated/api";

/** Inline sign-ins use this prompt; the sign-in and welcome screens own their handoffs. */
export function ProfileSetupPrompt() {
  const offer = useProfileSetupOffer();
  const pathname = usePathname();
  const ready = useDeviceReady();
  const account = useQuery(api.accounts.me, offer && ready ? {} : "skip");
  useEffect(() => {
    if (!offer || !account || pathname === "/sign-in" || pathname === "/welcome") return;
    const setup = takeProfileSetupOfferFor(account);
    if (setup) router.push(profileSetupRoute(setup));
  }, [account, offer, pathname]);
  return null;
}
