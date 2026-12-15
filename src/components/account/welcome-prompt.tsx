import { useRouter } from "expo-router";
import { useEffect, useRef } from "react";

import { useScreenActive } from "@/hooks/use-screen-active";
import { useWelcomeDue } from "@/lib/account/introduction";
import { anonymousOwner } from "@/lib/account/owner-store";

export function WelcomePrompt() {
  const active = useScreenActive();
  const due = useWelcomeDue();
  const router = useRouter();
  const opened = useRef<string>(undefined);
  useEffect(() => {
    const installation = anonymousOwner();
    if (!active || !due || opened.current === installation) return;
    opened.current = installation;
    router.push("/welcome");
  }, [active, due, router]);
  return null;
}
