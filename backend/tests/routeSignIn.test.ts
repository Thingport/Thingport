import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { requireAuth } from "../src/auth";

// Which routes answer someone who isn't signed in, whatever order src/app.ts mounts their routers in. A new open route is
// added here on purpose; any other must have requireAuth before it.
const OPEN: string[] = [
  // Connected instances, by their own signatures; 404 while an admin has them off.
  "GET /api/ap/actors/:id/collections",
  "GET /api/ap/actors/:id/models",
  "GET /api/ap/actors/:identifier",
  "GET /api/ap/collections/:id",
  "GET /api/ap/collections/:id/items",
  "GET /api/ap/collections/:id/models",
  "GET /api/ap/directory",
  "GET /api/ap/files/:kind/:id",
  "GET /api/ap/files/:kind/:id/:name",
  "GET /api/ap/follows/:id",
  "GET /api/ap/instance",
  "GET /api/ap/link",
  "GET /api/ap/media/:kind/:id",
  "GET /api/ap/people/:username",
  "GET /api/ap/rooms",
  "GET /api/ap/shared",
  "POST /api/ap/actors/:identifier/inbox",
  "POST /api/ap/inbox",
  "POST /api/ap/link/replies/:id",
  // A share link, by its key.
  "GET /api/s/:token",
  "GET /api/s/:token/description-image/:id",
  "GET /api/s/:token/download.zip",
  "GET /api/s/:token/files/:fileId",
  "GET /api/s/:token/plate/:plateId/file/:filename",
  "GET /api/s/:token/plate/:plateId/preview.glb",
  "GET /api/s/:token/plate/:plateId/profile-plate/:index.png",
  "GET /api/s/:token/plate/:plateId/render.png",
  "GET /api/s/:token/plate/:plateId/thumb.jpg",
  "GET /api/s/:token/preview-image/:id/file.jpg",
  "GET /api/s/:token/preview-image/:id/thumb.jpg",
  // Another instance copying this one, by its migration token.
  "GET /api/migrate-export/dump",
  "GET /api/migrate-export/file",
  "GET /api/migrate-export/folder",
  "GET /api/migrate-export/info",
  "POST /api/migrate-export/missing",
  // MCP, which reads the API token itself.
  "DELETE /api/mcp",
  "GET /api/mcp",
  "POST /api/mcp",
  // Pictures an <img> asks for, and a file a Send to link names, by its signed grant.
  "GET /api/avatars/:file",
  "GET /api/avatars/thingport.svg",
  "GET /api/avatars/user/:id",
  "GET /api/covers/:file",
  "GET /api/icons/:file",
  "GET /api/printers/:id/cover.webp",
  "GET /api/send-file/:grant/:filename",
  // Before there is a sign-in, or to end or renew one.
  "GET /api/auth/oidc/:slug/callback",
  "GET /api/auth/oidc/:slug/start",
  "GET /api/captcha",
  "GET /api/captcha/settings",
  "GET /api/invitations/:token",
  "GET /api/reset-password/:token",
  "POST /api/auth/oidc/exchange",
  "POST /api/forgot-password",
  "POST /api/grab/disconnect",
  "POST /api/grab/pairings/claim",
  "POST /api/grab/session",
  "POST /api/login",
  "POST /api/logout",
  "POST /api/refresh",
  "POST /api/register",
  "POST /api/resend-verification",
  "POST /api/reset-password",
  "POST /api/verify-email",
  // Whether the instance is there.
  "GET /api/federation/probe/:nonce",
  "GET /api/health",
];

type Layer = {
  handle: { stack?: Layer[] };
  regexp: RegExp & { fast_slash?: boolean };
  route?: { path: string | string[]; methods: Record<string, boolean>; stack: Layer[] };
};
type Route = { method: string; path: string; asks: boolean };

/** Where a router is mounted, from the pattern Express made of it. */
function mountOf(layer: Layer): string {
  if (layer.regexp.fast_slash) return "";
  return layer.regexp.source.replace("^", "").replace("\\/?(?=\\/|$)", "").replaceAll("\\", "");
}

const addressOf = (path: string) => path.replace(/:\w+/g, "1");

/** Every route under `stack`, and whether requireAuth comes before it there or is part of it. */
function routesIn(stack: Layer[]): Route[] {
  const checks: RegExp[] = [];
  const found: Route[] = [];
  const add = (route: Route) =>
    found.push({ ...route, asks: route.asks || checks.some((check) => check.test(addressOf(route.path))) });
  for (const layer of stack) {
    if (layer.handle === (requireAuth as unknown)) checks.push(layer.regexp);
    else if (layer.route) {
      const asks = layer.route.stack.some(({ handle }) => handle === (requireAuth as unknown));
      for (const path of [layer.route.path].flat())
        for (const method of Object.keys(layer.route.methods)) add({ method: method.toUpperCase(), path, asks });
    } else if (layer.handle.stack) {
      for (const route of routesIn(layer.handle.stack)) add({ ...route, path: mountOf(layer) + route.path });
    }
  }
  return found;
}

describe("the app's routes", () => {
  const app = createApp();
  // eslint-disable-next-line no-underscore-dangle -- Express 4 has no public way to list them
  const routes = routesIn((app as unknown as { _router: { stack: Layer[] } })._router.stack);

  it("are open to anyone only where that's meant", () => {
    const open = routes.filter((route) => !route.asks).map(({ method, path }) => `${method} ${path}`);
    expect([...new Set(open)].toSorted()).toEqual(OPEN.toSorted());
  });

  it("turn away someone who isn't signed in everywhere else", async () => {
    const asking = routes.filter((route) => route.asks);
    expect(asking.length).toBeGreaterThan(400);
    const answered: string[] = [];
    for (const { method, path } of asking) {
      const res = await request(app)[method.toLowerCase() as "get"](addressOf(path));
      if (res.status !== 401) answered.push(`${method} ${path} (${res.status})`);
    }
    expect(answered).toEqual([]);
  });
});
