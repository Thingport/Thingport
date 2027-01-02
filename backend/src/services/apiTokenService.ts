import crypto from "node:crypto";
import type { ApiToken, Role } from "@prisma/client";
import { prisma } from "../db";
import { HttpError } from "../utils/fileUtils";

// Session JWTs start "eyJ", so the prefix alone says which kind of token a request carries. It also
// makes a leaked token recognisable to secret scanners.
export const API_TOKEN_PREFIX = "tp_";
/** What a token can be made for. Only picks its icon and the permissions the app suggests: what it may do is its own. */
export const API_TOKEN_KINDS = ["dashboard", "assistant", "script", "other"] as const;
export type ApiTokenKind = (typeof API_TOKEN_KINDS)[number];
/** Far more than anyone's apps need, so a runaway script can't fill the table. */
export const MAX_API_TOKENS = 50;
// A dashboard polls every few seconds; recording each use would be a write per request.
const LAST_USED_RESOLUTION_MS = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type ApiTokenOut = {
  id: string;
  name: string;
  kind: string;
  /** The token's last four characters. */
  hint: string;
  created_at: Date;
  last_used_at: Date | null;
  /** When it stops working; null for never. */
  expires_at: Date | null;
  expired: boolean;
  /** The MCP tools the token may call, as stored (see storedMcpTools). */
  mcp_tools: string[];
  /** What the token may read over the REST API (see apiTokenScopes.ts). */
  rest_scopes: string[];
};

/** A request's token: whose it is and what it may do. */
export type ApiTokenAccess = { userId: string; role: Role; mcpTools: string[]; restScopes: string[] };

const hashApiToken = (token: string) => crypto.createHash("sha256").update(token).digest("hex");

export const isApiToken = (token: string) => token.startsWith(API_TOKEN_PREFIX);

const isExpired = (expiresAt: Date | null) => expiresAt !== null && expiresAt.getTime() <= Date.now();

const expiryIn = (days: number | null) => (days === null ? null : new Date(Date.now() + days * DAY_MS));

const toOut = (token: ApiToken): ApiTokenOut => ({
  id: token.id,
  name: token.name,
  kind: token.kind,
  hint: token.hint,
  created_at: token.createdAt,
  last_used_at: token.lastUsedAt,
  expires_at: token.expiresAt,
  expired: isExpired(token.expiresAt),
  mcp_tools: token.mcpTools,
  rest_scopes: token.restScopes,
});

function newSecret() {
  const token = API_TOKEN_PREFIX + crypto.randomBytes(32).toString("base64url");
  return { token, stored: { tokenHash: hashApiToken(token), hint: token.slice(-4) } };
}

const notFound = () => new HttpError(404, "API token not found");

/** The user's tokens, newest first, expired ones included: they say why an app stopped working. */
export async function listApiTokens(userId: string): Promise<ApiTokenOut[]> {
  const tokens = await prisma.apiToken.findMany({
    where: { userId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return tokens.map(toOut);
}

export async function getApiToken(userId: string, id: string): Promise<ApiTokenOut> {
  const token = await prisma.apiToken.findFirst({ where: { id, userId } });
  if (!token) throw notFound();
  return toOut(token);
}

/** The token itself is only ever returned here and by `replaceApiToken`. `mcpTools` and `restScopes` must already be
 *  known names. */
export async function createApiToken(
  userId: string,
  input: {
    name: string;
    kind: ApiTokenKind;
    mcpTools: string[];
    restScopes: string[];
    expiresInDays: number | null;
  },
): Promise<ApiTokenOut & { token: string }> {
  if ((await prisma.apiToken.count({ where: { userId } })) >= MAX_API_TOKENS) {
    throw new HttpError(409, `You have ${MAX_API_TOKENS} API tokens, the most there can be. Revoke one first.`);
  }
  const { token, stored } = newSecret();
  const created = await prisma.apiToken.create({
    data: {
      userId,
      name: input.name,
      kind: input.kind,
      mcpTools: input.mcpTools,
      restScopes: input.restScopes,
      expiresAt: expiryIn(input.expiresInDays),
      ...stored,
    },
  });
  return { ...toOut(created), token };
}

/** Changes a token without replacing it. `expiresInDays` counts from now, and brings an expired one back. */
export async function updateApiToken(
  userId: string,
  id: string,
  change: { name?: string; mcpTools?: string[]; restScopes?: string[]; expiresInDays?: number | null },
): Promise<ApiTokenOut> {
  const { count } = await prisma.apiToken.updateMany({
    where: { id, userId },
    data: {
      name: change.name,
      mcpTools: change.mcpTools,
      restScopes: change.restScopes,
      expiresAt: change.expiresInDays === undefined ? undefined : expiryIn(change.expiresInDays),
    },
  });
  if (!count) throw notFound();
  return getApiToken(userId, id);
}

/** A new secret for the same token, with its name, permissions and end date: the old one stops working at once. */
export async function replaceApiToken(userId: string, id: string): Promise<ApiTokenOut & { token: string }> {
  if ((await getApiToken(userId, id)).expired) {
    throw new HttpError(409, "This API token has expired. Change when it expires first.");
  }
  const { token, stored } = newSecret();
  const { count } = await prisma.apiToken.updateMany({ where: { id, userId }, data: { ...stored, lastUsedAt: null } });
  if (!count) throw notFound();
  return { ...(await getApiToken(userId, id)), token };
}

/** The name of the token it removed. */
export async function revokeApiToken(userId: string, id: string): Promise<string> {
  const { name } = await getApiToken(userId, id);
  await prisma.apiToken.deleteMany({ where: { id, userId } });
  return name;
}

/** Whose token this is and what it may do: null if nobody has it, "expired" once its time is up. */
export async function findApiToken(token: string): Promise<ApiTokenAccess | "expired" | null> {
  const tokenHash = hashApiToken(token);
  const found = await prisma.apiToken.findUnique({
    where: { tokenHash },
    include: { user: { select: { role: true } } },
  });
  if (!found) return null;
  if (isExpired(found.expiresAt)) return "expired";
  const now = Date.now();
  if (!found.lastUsedAt || now - found.lastUsedAt.getTime() > LAST_USED_RESOLUTION_MS) {
    // Fire-and-forget: failing to record a use must never fail the request.
    prisma.apiToken
      // Matched on the hash too, so a use racing a replacement doesn't mark the new token used.
      .updateMany({ where: { id: found.id, tokenHash }, data: { lastUsedAt: new Date(now) } })
      .catch((err) => console.error("[apiToken] Failed to record use:", err));
  }
  return { userId: found.userId, role: found.user.role, mcpTools: found.mcpTools, restScopes: found.restScopes };
}
