import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef } from "react";

type FocusedWall = {
  repository: { getSnapshot: () => { acknowledged: unknown } };
  refresh: () => Promise<void>;
};

// Each screen edits the wall through its own repository, so a screen re-reads it whenever it regains focus. The hook
// owns the first read, and the callback reads the repository and a ref so it never re-runs on a render alone.
export function useWallFocusRefresh(wall: FocusedWall, paused = false) {
  const pausedRef = useRef(paused);
  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);
  useFocusEffect(
    useCallback(() => {
      if (wall.repository.getSnapshot().acknowledged && !pausedRef.current) void wall.refresh();
      // oxlint-disable-next-line react-hooks/exhaustive-deps
    }, [wall.repository]),
  );
}
