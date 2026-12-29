// GENERATED from providers/myminifactory/manifest.ts by scripts/sync-providers.mjs. Don't edit it here:
// change providers/ and run npm run providers:sync.
// Not in Simple Icons: the glyph is its own favicon, scaled to 24.
import type { ProviderManifest } from "../_lib/types.generated";

export default {
  id: "myminifactory",
  name: "MyMiniFactory",
  order: 4,
  site: "https://www.myminifactory.com",
  docsSlug: "myminifactory",
  hosts: ["myminifactory.com"],
  credentialHosts: {
    "myminifactory-api": { exact: ["www.myminifactory.com"] },
    "myminifactory-session": { exact: ["www.myminifactory.com"] },
    // Its sign-in service, which each user's own app is given tokens by.
    "myminifactory-auth": { exact: ["auth.myminifactory.com"] },
  },
  brand: {
    logo: {
      color: "#00C4A6",
      path: "M24 0.241V23.759a0.241 0.241 0 0 1 -0.241 0.241H14.4V19.201h4.801V7.2H14.4V14.4H9.6V7.2H4.799v12.001H9.6v4.799H0.481A0.481 0.481 0 0 1 0 23.519V0.241A0.241 0.241 0 0 1 0.241 0H23.759A0.241 0.241 0 0 1 24 0.241Z",
    },
    accent: "#00C4A6",
  },
  signIn: "adminUser",
  sessionCookies: { session: "PHPSESSID" },
  auth: [
    {
      slot: "default",
      scope: "user",
      fields: [{ name: "cookie" }],
      legacyEndpoint: { path: "myminifactory-session", method: "PATCH" },
    },
    {
      slot: "instance",
      scope: "instance",
      fields: [{ name: "api_key", secret: true }],
      legacyEndpoint: { path: "myminifactory", method: "POST" },
    },
    // Each user's own: a sign-in through their own MyMiniFactory app, which publishing needs.
    { slot: "publish", scope: "user", fields: [{ name: "token", secret: true }] },
  ],
  modelNoun: "objects",
  helpers: { grab: "optional", flaresolverr: "recommended" },
  solverRoutes: [
    { host: "www.myminifactory.com", path: /^\/object\/3d-print-[\w%-]+$/, query: [] },
    {
      host: "www.myminifactory.com",
      path: /^\/api\/v2\/(?:objects\/\d+|users\/[\w%.-]+(?:\/collections(?:\/[\w%-]+)?)?|search)$/,
      query: ["q", "sort", "page", "per_page"],
      encodedSpaceSegment: 3,
      credentials: { query: ["key"] },
    },
  ],
  browserFetchOrigins: [
    "https://myminifactory.com",
    "https://www.myminifactory.com",
    "https://assets.myminifactory.com",
    "https://cdn.myminifactory.com",
    "https://dl.myminifactory.com",
    "https://dl2.myminifactory.com",
    "https://dl4.myminifactory.com",
  ],
  capabilities: {
    collections: true,
    likes: false,
    profiles: false,
    paidModels: true,
    ownLists: "username",
    categoryIds: "number",
    trending: { kind: "popular", moreUrl: "https://www.myminifactory.com/search/?sortBy=popularity", rank: 6 },
    // Through its upload API, with each user's own sign-in. It files an object under no category, and credits a remix's
    // original nowhere but in the description. The files are those of its list Thingport keeps, 3MF not among them, up
    // to 100 MB each. Thingport's own caps on the title and pictures.
    publish: {
      titleMax: 100,
      content: "files",
      fileTypes: ["stl", "obj", "ply", "scad", "blend", "gcode", "dxf", "fbx", "dae", "3ds", "pdf"],
      noCategories: true,
      minPictures: 1,
      maxPictures: 20,
      sources: ["original", "remix"],
      visibilities: ["private", "public"],
    },
  },
  examples: {
    model: "https://www.myminifactory.com/object/3d-print-example-model-123456",
    list: "https://www.myminifactory.com/users/username/collection/example-collection",
    browse: "https://www.myminifactory.com/users/…/collection/…",
  },
  errorCodes: { session: "myminifactory_session" },
  legacy: { lists: [{ path: "myminifactory-collection", idsField: "object_ids" }] },
  extension: { site: "optional", origins: ["*://*.myminifactory.com/*"] },
} as const satisfies ProviderManifest;
