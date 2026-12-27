import Box from "@mui/material/Box";
import { printProviderInfo, providerChipSx } from "../../constants/importProviders";

/** A site's name in its colours, small enough to sit in a line of text. */
export default function SiteChip({ provider }: { provider: string }) {
  const info = printProviderInfo(provider);
  return (
    <Box
      component="span"
      sx={{
        display: "inline-block",
        flexShrink: 0,
        px: 0.875,
        borderRadius: 1,
        // A button's text doesn't take the page's font by itself.
        fontFamily: (theme) => theme.typography.fontFamily,
        fontSize: 11,
        fontWeight: 600,
        lineHeight: 1.7,
        whiteSpace: "nowrap",
        ...providerChipSx(info),
      }}
    >
      {info.label}
    </Box>
  );
}
