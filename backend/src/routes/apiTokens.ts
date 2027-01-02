import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../auth";
import {
  DEFAULT_MCP_TOOL_NAMES,
  grantedMcpTools,
  MCP_TOOL_NAMES,
  mcpToolCatalog,
  mcpToolsFor,
  mergeMcpTools,
  storedMcpTools,
} from "../mcp/tools";
import { API_TOKEN_SCOPE_IDS, DEFAULT_API_TOKEN_SCOPE_IDS, apiTokenScopeCatalog } from "../services/apiTokenScopes";
import {
  API_TOKEN_KINDS,
  createApiToken,
  getApiToken,
  listApiTokens,
  replaceApiToken,
  revokeApiToken,
  updateApiToken,
} from "../services/apiTokenService";
import { createLog } from "../services/auditLog";
import { getMcpAccess, type McpAccess } from "../services/settingsService";
import { asyncHandler } from "../utils/asyncHandler";
import { HttpError } from "../utils/fileUtils";
import { parseBody } from "../utils/validate";

// A user's API tokens, one per app. A token itself is only in the response that makes or replaces it. None of this
// can be done with a token: requireAuth lets it only read, and the list is refused.
const router = Router();

/** A token with its tools as the ones it's given now: Studio's grant as each of Studio's tools, as the app ticks them. */
const withTools = <T extends { mcp_tools: string[] }>(token: T): T => ({
  ...token,
  mcp_tools: grantedMcpTools(token.mcp_tools),
});

/** Refuses a tool the instance's MCP access doesn't offer, rather than storing a choice that can't apply. */
function assertMcpToolsOffered(names: string[], access: McpAccess): void {
  const offered = new Set(mcpToolsFor(access).map((tool) => tool.name));
  if (names.some((name) => !offered.has(name))) {
    throw new HttpError(403, "An admin has turned off MCP tools that change the library");
  }
}

// Unknown names are refused rather than dropped, so a typo can't quietly leave a tool off.
const mcpToolsSchema = z
  .array(z.enum(MCP_TOOL_NAMES as [string, ...string[]]))
  .transform((names) => [...new Set(names)]);
const restScopesSchema = z
  .array(z.enum(API_TOKEN_SCOPE_IDS as [string, ...string[]]))
  .transform((ids) => [...new Set(ids)]);
const nameSchema = z
  .string()
  .trim()
  .min(1, "Give the token a name")
  .max(60, "A token's name has at most 60 characters");
// In days, not as a date, so it's this server's clock that counts.
const expiresInDaysSchema = z.number().int().min(1).max(3650).nullable();

// Left out, the tools are the default ones (see DEFAULT_MCP_TOOL_NAMES), and the REST scopes all but the opt-in ones:
// a token reads all it can see until its user narrows it, private messages aside.
const createSchema = z.object({
  name: nameSchema.default("API token"),
  kind: z.enum(API_TOKEN_KINDS).default("other"),
  mcp_tools: mcpToolsSchema.optional(),
  rest_scopes: restScopesSchema.optional(),
  expires_in_days: expiresInDaysSchema.default(null),
});

const updateSchema = z.object({
  name: nameSchema.optional(),
  mcp_tools: mcpToolsSchema.optional(),
  rest_scopes: restScopesSchema.optional(),
  expires_in_days: expiresInDaysSchema.optional(),
});

router.get(
  "/profile/api-tokens",
  requireAuth,
  asyncHandler(async (req, res) => {
    // One app's token has no business knowing which others there are.
    if (req.viaApiToken) throw new HttpError(403, "API tokens can't read your API tokens");
    const [tokens, access] = await Promise.all([listApiTokens(req.userId!), getMcpAccess()]);
    res.json({
      tokens: tokens.map(withTools),
      available_rest_scopes: apiTokenScopeCatalog(),
      mcp_access: access,
      available_mcp_tools: mcpToolCatalog(access),
    });
  }),
);

router.post(
  "/profile/api-tokens",
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = parseBody(createSchema, req.body ?? {});
    if (body.mcp_tools) assertMcpToolsOffered(body.mcp_tools, await getMcpAccess());
    const token = withTools(
      await createApiToken(req.userId!, {
        name: body.name,
        kind: body.kind,
        mcpTools: storedMcpTools(body.mcp_tools ?? DEFAULT_MCP_TOOL_NAMES),
        restScopes: body.rest_scopes ?? DEFAULT_API_TOKEN_SCOPE_IDS,
        expiresInDays: body.expires_in_days,
      }),
    );
    res.json(token);
    void createLog({
      userId: req.userId!,
      action: "api_token_generated",
      targetId: token.id,
      details: {
        name: token.name,
        mcp_tools: token.mcp_tools,
        rest_scopes: token.rest_scopes,
        expires_at: token.expires_at?.toISOString() ?? null,
      },
    });
  }),
);

router.patch(
  "/profile/api-tokens/:id",
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = parseBody(updateSchema, req.body);
    const before = await getApiToken(req.userId!, req.params.id);
    let mcpTools: string[] | undefined;
    if (body.mcp_tools) {
      const access = await getMcpAccess();
      if (access === "off") throw new HttpError(403, "An admin has turned MCP off");
      assertMcpToolsOffered(body.mcp_tools, access);
      // Tools the access hides keep their tick, so turning MCP back to read and change restores them.
      const offered = new Set(mcpToolsFor(access).map((tool) => tool.name));
      mcpTools = mergeMcpTools(before.mcp_tools, body.mcp_tools, offered);
    }
    const token = withTools(
      await updateApiToken(req.userId!, before.id, {
        name: body.name,
        mcpTools,
        restScopes: body.rest_scopes,
        expiresInDays: body.expires_in_days,
      }),
    );
    res.json(token);
    const log = (
      action: Parameters<typeof createLog>[0]["action"],
      details: Record<string, string | string[] | null>,
    ) =>
      void createLog({
        userId: req.userId!,
        action,
        targetId: token.id,
        details: { name: token.name, ...details },
      });
    if (body.mcp_tools) log("api_token_mcp_tools_changed", { mcp_tools: token.mcp_tools });
    if (body.rest_scopes) log("api_token_rest_scopes_changed", { rest_scopes: token.rest_scopes });
    if (body.expires_in_days !== undefined) {
      log("api_token_expiry_changed", { expires_at: token.expires_at?.toISOString() ?? null });
    }
  }),
);

router.post(
  "/profile/api-tokens/:id/replace",
  requireAuth,
  asyncHandler(async (req, res) => {
    const token = withTools(await replaceApiToken(req.userId!, req.params.id));
    res.json(token);
    void createLog({
      userId: req.userId!,
      action: "api_token_replaced",
      targetId: token.id,
      details: { name: token.name },
    });
  }),
);

router.delete(
  "/profile/api-tokens/:id",
  requireAuth,
  asyncHandler(async (req, res) => {
    const name = await revokeApiToken(req.userId!, req.params.id);
    res.status(204).end();
    void createLog({ userId: req.userId!, action: "api_token_revoked", targetId: req.params.id, details: { name } });
  }),
);

export default router;
