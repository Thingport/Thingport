import { keyframes } from "@emotion/react";
import Box from "@mui/material/Box";

export const CATCH_MS = 1900;
const timing = `${CATCH_MS}ms ease-in-out both`;

const grow = keyframes`
  0%, 100% { transform: none; }
  14%, 78% { transform: scale(1.45); }
  84% { transform: scale(1.5, 1.32); }
  90% { transform: scale(1.18, 1.26); }
`;
const lift = keyframes`
  0%, 14%, 72%, 100% { transform: none; }
  28%, 60% { transform: translate(15px, -13px) rotate(16deg); }
`;
const drop = keyframes`
  0%, 24% { transform: translateY(-44px); opacity: 0; }
  32% { opacity: 1; }
  58% { transform: none; opacity: 1; animation-timing-function: step-end; }
  66%, 100% { transform: none; opacity: 0; }
`;

type Props = {
  /** The lockup's cube (splitLogo), laid over a lockup without it. */
  faces: string[];
};

/** The logo's cube opening to catch a model, once: an import has landed. */
export default function LogoCatch({ faces }: Props) {
  const [top, ...sides] = faces;
  return (
    <Box
      component="svg"
      viewBox="0 0 411.152 100"
      aria-hidden
      sx={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        overflow: "visible",
        pointerEvents: "none",
        "& path, & rect": { transformBox: "fill-box", transformOrigin: "center" },
      }}
    >
      <g transform="translate(8 8)">
        <Box
          component="g"
          sx={{
            transformBox: "fill-box",
            transformOrigin: "center",
            fill: (theme) => theme.palette.primary.main,
            animation: `${grow} ${timing}`,
          }}
        >
          <Box
            component="rect"
            x={34}
            y={26}
            width={16}
            height={16}
            rx={3}
            sx={{ fill: (theme) => theme.thingport.altText, animation: `${drop} ${timing}` }}
          />
          {sides.map((d) => (
            <path key={d} d={d} />
          ))}
          <Box component="path" d={top} sx={{ animation: `${lift} ${timing}` }} />
        </Box>
      </g>
    </Box>
  );
}
