import { useEffect, useRef } from "react";

/** A ref that turns false once the screen closes, for work that can finish after it. */
export function useMounted() {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}
