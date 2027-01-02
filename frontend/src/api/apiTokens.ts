import { authHeaders } from "../utils/auth";
import { apiBase, readErrorMessage, UnauthorizedError } from "./client";
import type { McpAccess } from "./settings";

/** What a token was made for; picks its icon and what a new one is offered. */
export type ApiTokenKind = "dashboard" | "assistant" | "script" | "other";

/** One of the user's API tokens; the token itself is only in `NewApiToken`. */
export type ApiToken = {
  id: string;
  name: string;
  kind: ApiTokenKind;
  /** The token's last four characters. */
  hint: string;
  created_at: string;
  last_used_at: string | null;
  /** When it stops working; null for never. */
  expires_at: string | null;
  expired: boolean;
  /** The MCP tools the token may call at /api/mcp. */
  mcp_tools: string[];
  /** What the token may read over the REST API, by scope id. */
  rest_scopes: string[];
};
export type NewApiToken = ApiToken & { token: string };

export type RestScopeInfo = {
  id: string;
  /** English; the app shows its own translation when it has one. */
  title: string;
  description: string;
};

export type McpToolInfo = {
  name: string;
  /** English; the app shows its own translation when it has one. */
  title: string;
  description: string;
  /** False for a tool that changes the library. */
  read_only: boolean;
  /** Shown and turned on together with the others in it, as one row: "studio" for Studio's many small steps. */
  group: string | null;
};

/** What a token can be allowed on this instance. */
export type ApiTokenCatalog = {
  available_rest_scopes: RestScopeInfo[];
  /** Every tool the instance's MCP access offers. */
  available_mcp_tools: McpToolInfo[];
  /** What an admin lets API tokens do over MCP. */
  mcp_access: McpAccess;
};
export type ApiTokenList = ApiTokenCatalog & { tokens: ApiToken[] };

/** `expires_in_days` counts from now; null is never. */
export type ApiTokenChange = {
  name?: string;
  mcp_tools?: string[];
  rest_scopes?: string[];
  expires_in_days?: number | null;
};

/** The user has as many tokens as one can: trying again won't help until one is revoked. */
export class ApiTokenLimitError extends Error {
  constructor(message = "You have the most API tokens there can be.") {
    super(message);
    this.name = "ApiTokenLimitError";
  }
}

async function request<T>(path = "", method = "GET", payload?: unknown): Promise<T> {
  const res = await fetch(`${apiBase()}/profile/api-tokens${path}`, {
    method,
    headers: authHeaders(payload === undefined ? undefined : { "Content-Type": "application/json" }),
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
  if (res.status === 401) throw new UnauthorizedError();
  // Making one answers 409 only for that; replacing one, when it has expired.
  if (res.status === 409 && path === "" && method === "POST") throw new ApiTokenLimitError();
  if (!res.ok) throw new Error(await readErrorMessage(res, `Request failed (${res.status})`));
  return (res.status === 204 ? undefined : await res.json()) as T;
}

const at = (id: string) => `/${encodeURIComponent(id)}`;

export const apiTokensApi = {
  list: (): Promise<ApiTokenList> => request(),
  /** Without `mcp_tools` it gets the ones on by default. */
  create: (token: ApiTokenChange & { name: string; kind: ApiTokenKind }): Promise<NewApiToken> =>
    request("", "POST", token),
  update: (id: string, change: ApiTokenChange): Promise<ApiToken> => request(at(id), "PATCH", change),
  /** A new secret for the same token: the old one stops working at once. */
  replace: (id: string): Promise<NewApiToken> => request(`${at(id)}/replace`, "POST"),
  revoke: (id: string): Promise<void> => request(at(id), "DELETE"),
};
