import { useEffect } from "react";

import { onForeground } from "@/lib/foreground";

import { maintainStoredPhotos } from "./photo-maintenance";

export function PhotoMaintenance() {
  useEffect(() => {
    const run = () => {
      void maintainStoredPhotos();
    };
    run();
    return onForeground(run);
  }, []);
  return null;
}
