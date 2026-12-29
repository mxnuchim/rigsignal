import { useEffect, useState } from "react";
import { RECORDED } from "@/data/client";

/** The present, or the last moment of the recording in the hosted demo. */
export function useNow(at?: string) {
  const [now, set] = useState(() => Date.now());
  useEffect(() => {
    if (RECORDED) return;
    const t = setInterval(() => set(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return RECORDED && at ? Date.parse(at) : now;
}
