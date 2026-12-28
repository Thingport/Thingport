/** Whether the reader asked their system for less motion. Read when something is about to move, as it can change. */
export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}
