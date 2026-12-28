import { useEffect, useRef, useState } from "react";
import { useLandedVersion } from "../components/importQueue/ImportQueueContext";
import { CATCH_MS } from "../components/LogoCatch";
import { prefersReducedMotion } from "../utils/motion";

/** Set while the logo plays its catch, after the viewer's imports have landed; null the rest of the time. */
export function useLogoCatch(): number | null {
  const landed = useLandedVersion();
  const seen = useRef(landed);
  const [playing, setPlaying] = useState<number | null>(null);
  useEffect(() => {
    if (seen.current === landed) return;
    // A new session starts counting afresh.
    const more = landed > seen.current;
    seen.current = landed;
    if (!more || prefersReducedMotion()) return;
    setPlaying(landed);
    const timer = setTimeout(() => setPlaying(null), CATCH_MS);
    return () => clearTimeout(timer);
  }, [landed]);
  return playing;
}
