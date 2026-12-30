import { keyframes } from "@emotion/react";
import Box from "@mui/material/Box";
import LogoCatch from "./LogoCatch";
import { useBrandLockup, useTintedSvg } from "../hooks/useBrandLogo";
import { useSeasonalOverlay } from "../hooks/useSeasonalOverlay";
import type { Season } from "../utils/season";

type Props = {
  size?: "lg" | "md" | "sm";
  /** Dresses the logo up for this season, as useTodaysSeason gives it. */
  season?: Season | null;
  /** Set while the logo opens to catch a model (LogoCatch); a new value plays it again. */
  catching?: number | null;
};

const HEIGHTS: Record<NonNullable<Props["size"]>, string> = {
  lg: "2.25rem",
  md: "1.5rem",
  sm: "1.125rem",
};

// Upside down all day, with a wobble now and then as if it noticed.
const upsideDown = keyframes`
  0%, 70%, 100% { transform: rotate(180deg); }
  76% { transform: rotate(168deg); }
  82% { transform: rotate(191deg); }
  88% { transform: rotate(176deg); }
  94% { transform: rotate(183deg); }
`;

export default function Wordmark({ size = "md", season = null, catching = null }: Props) {
  const overlay = useTintedSvg(useSeasonalOverlay(season));
  const lockup = useBrandLockup();
  // Upside down, a model would fall out of it.
  const playing = catching !== null && season !== "aprilFools";
  const height = HEIGHTS[size];

  const logo = (
    <Box
      component="img"
      src={playing ? lockup.frame : lockup.src}
      alt="Thingport"
      sx={{
        height,
        width: "auto",
        display: "block",
        ...(season === "aprilFools" && {
          transform: "rotate(180deg)",
          animation: `${upsideDown} 5s ease-in-out infinite`,
          "@media (prefers-reduced-motion: reduce)": { animation: "none" },
        }),
      }}
    />
  );
  if (!overlay && !playing) return logo;
  return (
    <Box sx={{ position: "relative", lineHeight: 0 }}>
      {logo}
      {/* The overlay's viewBox (-30 -45 530 175) is the logo's (0 0 411 100) with room around it, so it lines up
          at any size and may spill a little past the logo. */}
      {overlay && (
        <Box
          component="img"
          src={overlay}
          alt=""
          aria-hidden
          sx={{
            position: "absolute",
            left: `calc(${height} * -0.3)`,
            top: `calc(${height} * -0.45)`,
            height: `calc(${height} * 1.75)`,
            width: "auto",
            pointerEvents: "none",
          }}
        />
      )}
      {/* In front of the season's hat, which would hide it. */}
      {playing && <LogoCatch key={catching} faces={lockup.faces} />}
    </Box>
  );
}
