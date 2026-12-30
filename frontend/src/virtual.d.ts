/** How much of English each language translates, by code. Worked out at build time (vite-plugins.js). */
declare module "virtual:translated-percents" {
  const percents: Record<string, number>;
  export default percents;
}
