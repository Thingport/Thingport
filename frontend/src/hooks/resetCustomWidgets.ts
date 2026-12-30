// Apart from useCustomWidgets, which brings every dashboard widget with it, the 3D viewer among them: signing in and out
// needs only this, and only the dashboard needs the rest.
let forget: (() => void) | null = null;

/** Forgets the previous account's widgets, scripts included; call on sign-in and sign-out. */
export function resetCustomWidgets(): void {
  forget?.();
}

/** Says how they're forgotten, once there can be any. */
export function onResetCustomWidgets(reset: () => void): void {
  forget = reset;
}
