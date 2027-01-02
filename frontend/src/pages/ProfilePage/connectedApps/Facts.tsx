import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";

/** What's known about a token or a browser, side by side: when it was used, made and so on. */
export default function Facts({ facts }: { facts: { label: string; value: string }[] }) {
  return (
    <Box
      component="dl"
      sx={{
        m: 0,
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))",
        gap: 1.5,
        px: 1.75,
        py: 1.25,
        border: 1,
        borderColor: "divider",
        borderRadius: "10px",
      }}
    >
      {facts.map(({ label, value }) => (
        <Box key={label} sx={{ minWidth: 0 }}>
          <Typography component="dt" variant="caption" color="text.secondary">
            {label}
          </Typography>
          <Typography component="dd" variant="body2" sx={{ m: 0, color: (theme) => theme.thingport.headingText }}>
            {value}
          </Typography>
        </Box>
      ))}
    </Box>
  );
}
