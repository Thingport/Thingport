import type { ApiTokenKind } from "../../../api/apiTokens";

/** What the guided dialog allows a new token of each kind at first. Chats and "Everything else" are in none: those are
 *  for the user to add. */
export const TOKEN_PRESETS: Record<ApiTokenKind, { scopes: string[]; mcp: boolean }> = {
  dashboard: {
    scopes: ["search", "models", "dashboard", "activity", "collections", "tags", "images"],
    mcp: false,
  },
  // The assistant opens a model's files and pictures over REST, with the same token (docs/guides/mcp.md).
  assistant: { scopes: ["search", "models", "collections", "images", "files"], mcp: true },
  script: { scopes: ["search", "models", "collections", "images", "files"], mcp: false },
  other: { scopes: [], mcp: false },
};

export const TOKEN_KINDS = Object.keys(TOKEN_PRESETS) as ApiTokenKind[];

/** How long a token works, as the choices both dialogs offer. */
export const EXPIRY_CHOICES = ["7", "30", "90", "365", "never"] as const;
export type ExpiryChoice = (typeof EXPIRY_CHOICES)[number];

export const expiryDays = (choice: ExpiryChoice) => (choice === "never" ? null : Number(choice));
