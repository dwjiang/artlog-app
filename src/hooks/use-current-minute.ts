import { useEffect, useState } from "react";
import { AppState } from "react-native";

const MINUTE = 60_000;
const currentMinute = () => Math.floor(Date.now() / MINUTE) * MINUTE;

export function useCurrentMinute() {
  const [minute, setMinute] = useState(currentMinute);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      clearTimeout(timer);
      setMinute(currentMinute());
      // Align to minute boundaries so midnight is not delayed by mount time.
      timer = setTimeout(update, MINUTE - (Date.now() % MINUTE));
    };
    update();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") update();
      else clearTimeout(timer);
    });
    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, []);
  return minute;
}
