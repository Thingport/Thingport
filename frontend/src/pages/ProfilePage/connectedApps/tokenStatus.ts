import type { ApiToken } from "../../../api/apiTokens";
import type { GrabConnection } from "../../../api/grab";

/** How long before it stops working a token is pointed out. */
const SOON_MS = 7 * 24 * 60 * 60 * 1000;

export type TokenState = "ok" | "expiring" | "expired";

export function tokenState(token: Pick<ApiToken, "expires_at" | "expired">, now = Date.now()): TokenState {
  if (!token.expires_at) return "ok";
  const left = new Date(token.expires_at).getTime() - now;
  // The server's word first: this device's clock may be off.
  if (token.expired || left <= 0) return "expired";
  return left <= SOON_MS ? "expiring" : "ok";
}

export type AppsSummary = {
  /** Tokens that work now. */
  active: number;
  browsers: number;
  lastUsed: string | null;
  /** How many stop working within a week, and when the first does. */
  expiring: number;
  nextExpiry: string | null;
};

/** What the profile says about everything connected, in one line. */
export function summarizeApps(tokens: ApiToken[], browsers: GrabConnection[], now = Date.now()): AppsSummary {
  const expiring = tokens.filter((token) => tokenState(token, now) === "expiring");
  // ISO dates in UTC, so the latest is also the last in order.
  const used = [...tokens, ...browsers].flatMap((app) => app.last_used_at ?? []).toSorted();
  return {
    active: tokens.filter((token) => tokenState(token, now) !== "expired").length,
    browsers: browsers.length,
    lastUsed: used.at(-1) ?? null,
    expiring: expiring.length,
    nextExpiry: expiring.flatMap((token) => token.expires_at ?? []).toSorted()[0] ?? null,
  };
}
