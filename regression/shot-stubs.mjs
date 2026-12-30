// What the README, site and What's new screenshots show that a library seldom has, answered in the browser so nothing
// is saved on the instance: a model's README, parts list and assembly guide, a household's Send to places, and the public
// rooms on connected instances.

// A model's supporting files: few libraries have a README, a parts list and an assembly guide beside the same model,
// and the shots want all of them. The README and the parts list open in the viewer; the others are only listed. They're
// written for MakerWorld's Cute Wobbly Penguin, the model the shots are taken with.
const README = `# Cute Wobbly Penguin

A self-righting wobble toy: knock it over and it rocks back up.

## What you need

- The printed parts, listed in **Parts list.csv**
- A dab of super glue for the eyes and the beak

## Assembly

1. Press the four **connectors** into the lower body.
2. Push the top body down onto them until it clicks.
3. Slide the **belly** panel into its recess.
4. Glue on the **eyes** and the **beak**.

> Print the lower body with 100% infill: its weight is what stands the penguin back up.

## Print settings

| Part | Layer height | Walls | Infill |
| --- | --- | --- | --- |
| Top body | 0.2 mm | 3 | 15% |
| Lower body | 0.2 mm | 3 | 100% |
| Belly, eyes, beak | 0.16 mm | 2 | 15% |
`;
const PARTS = `Part,Plate,Colour,Quantity,Notes
Top body,Body,Blue,1,
Lower body,Body,Blue,1,100% infill for the weight
Connector,Body,Blue,4,
Belly,Belly,White,1,
Eyes,Eyes,Black,2,Glue in place
Beak,Beak,Orange,1,Glue in place
`;

export async function stubSupportingFiles(page, id) {
  const caps = (view) => ({ preview3d: false, openInSlicer: false, openInStudio: false, customize: false, view });
  const file = (fileId, filename, folder, mime, size, kind, view) => ({
    id: fileId,
    filename,
    folder,
    mime,
    size,
    url: `/print/${id}/files/${fileId}`,
    content_kind: kind,
    caps: caps(view),
  });
  const files = [
    file("shotreadme", "README.md", null, "text/markdown", README.length, "document", "markdown"),
    file("shotguide", "Assembly guide.pdf", "Instructions", "application/pdf", 2481664, "document", "pdf"),
    file("shotparts", "Parts list.csv", "Instructions", "text/csv", PARTS.length, "document", "table"),
    file("shotsource", "Wobbly Penguin.f3d", "Source", "application/octet-stream", 4218880, "cad", null),
  ];
  const withFiles = async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    body.supporting_files = files;
    if ("supporting_file_count" in body) body.supporting_file_count = files.length;
    await route.fulfill({ response: res, json: body });
  };
  await page.route(new RegExp(`/api/print/${id}(/files)?(\\?.*)?$`), withFiles);
  await page.route(/\/api\/print\/[^/]+\/files\/shot(readme|guide|parts|source)/, (route) => {
    const url = route.request().url();
    const text = url.includes("shotreadme") ? README : url.includes("shotparts") ? PARTS : null;
    return text === null
      ? route.fulfill({ status: 404, body: "" })
      : route.fulfill({ contentType: "text/plain; charset=utf-8", body: text });
  });
}

// Send to places like a household's: two printers and two webhooks.
const SEND_TARGETS = [
  ["shot-octoprint", "Workshop OctoPrint", "button", ["gcode"], "octoprint", "http://octopi.local", true],
  ["shot-klipper", "Voron 2.4", "menu", ["gcode"], "moonraker", "http://voron.local:7125", false],
  [
    "shot-ha",
    "Home Assistant",
    "menu",
    ["3mf", "gcode"],
    "homeassistant",
    "http://homeassistant.local:8123/api/webhook/thingport-print",
    false,
  ],
  ["shot-n8n", "Print log (n8n)", "menu", ["3mf", "stl", "gcode"], "n8n", "http://n8n.local:5678/webhook/print", false],
].map(([id, name, placement, types, preset, address, apiKey]) => ({
  id,
  name,
  placement,
  file_types: types,
  how: { type: "preset", preset, address, start: false },
  secrets: { api_key: apiKey, headers: [] },
}));

export async function stubSendTargets(page) {
  await page.route(/\/api\/me\/send-targets(\?.*)?$/, (route) =>
    route.request().method() === "GET" ? route.fulfill({ json: { targets: SEND_TARGETS } }) : route.fallback(),
  );
}

// Public rooms on two partner instances, as an instance connected to a makerspace's and a friend's lists them.
const PARTNER_ROOMS = [
  ["shot-resin", "Resin corner", "Settings, wash and cure, and what went wrong", 14, 0],
  ["shot-cosplay", "Cosplay builds", "Armour, props and helmets in progress", 23, 0],
  ["shot-bambu", "Bambu owners", "AMS tips, profiles and firmware news", 9, 1],
  ["shot-garden", "Garden and outdoors", "Planters, hose fittings and bird feeders", 6, 1],
].map(([id, name, description, members, host]) => ({
  id,
  name,
  description,
  member_count: members,
  instance: [
    { name: "Makerspace Vilnius", origin: "https://makers.example.org" },
    { name: "Ruta's Thingport", origin: "https://thingport.ruta.example" },
  ][host],
  chat_id: null,
}));

export async function stubPartnerRooms(page) {
  await page.route(/\/api\/chats\/partner-rooms(\?.*)?$/, (route) => route.fulfill({ json: { rooms: PARTNER_ROOMS } }));
}

// A Christmas model's files as a MakerWorld import keeps them, for the 1.10.0 What's new pictures: a README, two guides
// and the CAD source. With `missing`, the last two are gone from storage, and MakerWorld can give them back in its zip.
export async function stubSiteFiles(page, id, { missing = false } = {}) {
  const caps = (view) => ({ preview3d: false, openInSlicer: false, openInStudio: false, customize: false, view });
  const file = (fileId, filename, folder, mime, size, kind, view, gone) => ({
    id: fileId,
    filename,
    folder,
    mime,
    size,
    url: `/print/${id}/files/${fileId}`,
    content_kind: kind,
    caps: caps(view),
    ...(gone && missing && { missing: true, restore: "zip" }),
  });
  const files = [
    file("shotreadme", "README.md", null, "text/markdown", 2140, "document", "markdown"),
    file("shothang", "Hanging loops guide.pdf", "Instructions", "application/pdf", 1843200, "document", "pdf"),
    file(
      "shotpaint",
      "Painting the snowflakes.pdf",
      "Instructions",
      "application/pdf",
      3276800,
      "document",
      "pdf",
      true,
    ),
    file("shotstep", "Snowflake ornaments.step", "Source", "application/octet-stream", 6291456, "cad", null, true),
  ];
  await page.route(new RegExp(`/api/print/${id}(/files)?(\\?.*)?$`), async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    body.supporting_files = files;
    if ("supporting_file_count" in body) body.supporting_file_count = files.length;
    await route.fulfill({ response: res, json: body });
  });
}

/** Leaves models whose name matches out of every list, for the whole run: a seasonal one dates a picture that stays up
 *  for months. `pattern` is a regular expression's source, matched in any case. */
export async function hideModels(context, pattern) {
  const without = withoutModels(pattern);
  await context.route(/\/api\/(prints|dashboard|explore|authors?|collections?)\b[^.]*$/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    const body = await response.json().catch(() => undefined);
    return body === undefined ? route.fulfill({ response }) : route.fulfill({ response, json: without(body) });
  });
}

/** Takes the models named like `pattern` out of an answer, however deep in it they are. */
function withoutModels(pattern) {
  const hidden = new RegExp(pattern, "i");
  const isHidden = (item) => {
    const model = item?.model ?? item;
    return Boolean(
      model && typeof model === "object" && "thumb_url" in model && hidden.test(model.title || model.name),
    );
  };
  const without = (value) => {
    if (Array.isArray(value)) return value.filter((item) => !isHidden(item)).map(without);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, without(inner)]));
  };
  return without;
}

/** Closes the messages at the foot of the page, which can lie over what a shot is of. None is fine: the app shows some
 *  only once per browser. */
export async function closeToasts(page) {
  const toasts = page.locator(".MuiSnackbar-root");
  await toasts
    .first()
    .waitFor({ timeout: 2000 })
    .catch(() => undefined);
  for (const toast of await toasts.all()) {
    await toast.getByRole("button", { name: "Close" }).click();
  }
  await toasts
    .first()
    .waitFor({ state: "detached" })
    .catch(() => undefined);
}

const DAY = 24 * 60 * 60 * 1000;

/** Administration → Backups with a week of automatic backups, one made by hand, and copies in Google Drive and an S3
 *  bucket: a real one would copy the whole library. Its size is the library's own. */
export async function stubBackups(page, api) {
  const library = await api("GET", "/admin/backups/library").catch(() => ({ models: 640, bytes: 10_900_000_000 }));
  const places = ["shot-drive", "shot-bucket"];
  const night = new Date();
  night.setHours(3, 0, 0, 0);
  if (night > new Date()) night.setTime(night.getTime() - DAY);
  // What each night added, newest first; the oldest is the first one, which copied everything.
  const added = [212e6, 48e6, 0, 367e6, 96e6, 31e6, library.bytes - 754e6];
  const made = [...added.keys()].map((daysAgo) => {
    const later = added.slice(0, daysAgo).reduce((sum, bytes) => sum + bytes, 0);
    return {
      id: `shot-${daysAgo}`,
      created_at: new Date(night.getTime() - daysAgo * DAY).toISOString(),
      trigger: "auto",
      version: null,
      models: library.models - daysAgo * 2,
      files: library.models * 9,
      bytes: library.bytes - later,
      added_bytes: added[daysAgo],
      unreadable: 0,
      on_server: true,
      places,
    };
  });
  const byHand = {
    ...made[1],
    id: "shot-manual",
    trigger: "manual",
    created_at: new Date(night.getTime() - DAY + 15.6 * 60 * 60 * 1000).toISOString(),
    added_bytes: 12e6,
  };
  const overview = {
    settings: {
      schedule: "daily",
      time: "03:00",
      weekday: 0,
      time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      keep: 7,
      keep_here: true,
    },
    folder: { path: "/app/backups", mounted: true, same_disk: false, free_bytes: 1.4e12, used_bytes: library.bytes },
    running: null,
    copying: null,
    copies_active: false,
    places: [
      {
        kind: "drive",
        id: "shot-drive",
        folder: "Thingport backups",
        folder_id: "shot",
        email: null,
        client_id: "shot",
        encrypted: true,
        enabled: true,
        backups: made.length + 1,
        error: null,
        stopped: false,
      },
      {
        kind: "s3",
        id: "shot-bucket",
        service: "r2",
        address: "https://example.r2.cloudflarestorage.com",
        region: "auto",
        bucket: "thingport-backups",
        folder: "",
        access_key: "shot",
        encrypted: true,
        enabled: true,
        backups: made.length + 1,
        error: null,
        stopped: false,
      },
    ],
    restoring: null,
    changes: 1,
    error: null,
    backups: [made[0], byHand, ...made.slice(1)],
  };
  await page.route(/\/api\/admin\/backups$/, (route) =>
    route.request().method() === "GET" ? route.fulfill({ json: overview }) : route.abort(),
  );
  await page.route(/\/api\/admin\/backups\/progress$/, (route) =>
    route.fulfill({ json: { running: null, copying: null, copies_active: false, restoring: null, changes: 1 } }),
  );
}

const SHARE_KEY = "q7Zt0vXk3mWc9RfYb2LhNd";

/** Share links switched on, and one for the model `id`, answered in the browser: its dialog, and the page it opens at
 *  the path this returns. No link is made on the instance. */
export async function stubShareLink(page, api, id) {
  const model = await api("GET", `/print/${id}`);
  const at = (url) => (url ? `/s/${SHARE_KEY}${url}` : url);
  await page.route(/\/api\/social$/, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), share_links: true } });
  });
  const link = {
    id: "shot-link",
    url: `https://thingport.example.com/s/${SHARE_KEY}`,
    allow_download: true,
    expires_at: new Date(Date.now() + 30 * DAY).toISOString(),
    expired: false,
    opens: 0,
    last_opened_at: null,
    created_at: new Date().toISOString(),
    model: { id, title: model.title || model.name, thumb_url: model.thumb_url, sharing_forbidden: false },
  };
  await page.route(new RegExp(`/api/print/${id}/share-link$`), (route) =>
    route.fulfill({ json: { link, created: true } }),
  );
  // One that wasn't copied is removed as its dialog closes.
  await page.route(/\/api\/share-links\/shot-link$/, (route) => route.fulfill({ status: 204, body: "" }));
  // The model's own pictures, asked for as the signed-in account: the link that would let anyone see them isn't real.
  await page.route(new RegExp(`/api/s/${SHARE_KEY}/`), async (route) => {
    const token = await page.evaluate(() => localStorage.getItem("thingport_auth_token"));
    const url = route.request().url().replace(`/s/${SHARE_KEY}/`, "/");
    const response = await route.fetch({ url, headers: { Authorization: `Bearer ${token}` } });
    await route.fulfill({ response });
  });
  const me = await api("GET", "/me");
  const user = me.user ?? me;
  const shared = {
    allow_download: true,
    shared_by: { id: user.id, display_name: user.display_name, avatar_url: user.avatar_url },
    model: {
      title: model.title || model.name,
      notes: model.notes,
      creator: model.author?.name || model.creator,
      source_url: model.source_url,
      source_provider: model.source_provider,
      tags: model.tags,
      license: model.license,
      preview_images: model.preview_images.map((image) => ({ ...image, url: at(image.url) })),
      render_url: at(model.render_url),
      plates: model.plates.map((plate) => ({
        ...plate,
        profile: undefined,
        url: at(`/plate/${plate.id}/file/${encodeURIComponent(plate.filename)}`),
        thumb_url: at(plate.thumb_url),
        preview_glb_url: at(plate.preview_glb_url),
        render_url: at(plate.render_url),
      })),
      files: [],
      total_size: model.total_size,
    },
  };
  await page.route(new RegExp(`/api/s/${SHARE_KEY}(\\?.*)?$`), (route) => route.fulfill({ json: shared }));
  return `/s/${SHARE_KEY}`;
}

/** Two of the library's authors, `ids`, shown as the one an admin joined them into: the first one's page, with both
 *  sites and both sites' models. Nobody is joined on the instance. */
export async function stubJoinedAuthors(page, ids, hidden) {
  // These routes answer before hideModels' own, so they leave the same models out.
  const without = hidden ? withoutModels(hidden) : (value) => value;
  await page.route(/\/api\/author\/[^/?]+$/, async (route) => {
    if (route.request().method() !== "GET") return route.abort();
    const base = route
      .request()
      .url()
      .replace(/[^/]+$/, "");
    const headers = route.request().headers();
    const response = await route.fetch({ url: base + encodeURIComponent(ids[0]) });
    const others = await Promise.all(
      ids.slice(1).map(async (id) => (await route.fetch({ url: base + encodeURIComponent(id), headers })).json()),
    );
    const author = await response.json();
    await route.fulfill({
      response,
      json: without({ ...author, sites: [author, ...others].flatMap((one) => one.sites ?? []) }),
    });
  });
  await page.route(/\/api\/prints\?.*author_id=/, async (route) => {
    const lists = await Promise.all(
      ids.map(async (id) => {
        const url = new URL(route.request().url());
        url.searchParams.set("author_id", id);
        return (await route.fetch({ url: url.toString() })).json();
      }),
    );
    const first = Number(new URL(route.request().url()).searchParams.get("offset") ?? 0) === 0;
    await route.fulfill({ json: first ? without(lists.flat()) : [] });
  });
}

/** The model `id` shown as one the library has three times: from two sites, and an upload with one more file. The list
 *  of duplicates, and an admin's, hold that one set. A merge is turned away. */
export async function stubDuplicates(page, api, id) {
  const [model, me] = await Promise.all([api("GET", `/print/${id}`), api("GET", "/me")]);
  const user = me.user ?? me;
  const files = model.plates.map(({ filename, size }) => ({ name: filename, key: `shot-${filename}`, size }));
  const extra = { name: "Keyring.stl", key: "shot-extra", size: 61_400 };
  const one = (fields) => ({
    id,
    name: model.title || model.name,
    source_provider: null,
    thumb_url: model.thumb_url,
    files,
    supporting_files: 0,
    prepared_print: false,
    pages: [],
    pictures: 1,
    print_count: 0,
    has_share_link: false,
    created_at: model.created_at,
    match: "same",
    ...fields,
  });
  const from = (provider) => ({ source_provider: provider, pages: [{ provider, id: "1" }] });
  const set = {
    model: one({ ...from("makerworld"), print_count: 2, pictures: 4, match: null }),
    duplicates: [
      one({ id: "shot-printables", name: "Keychain with the Thingport logo", ...from("printables") }),
      one({ id: "shot-upload", name: "keychain_final_v2", files: [...files, extra], match: "contains" }),
    ],
  };
  await page.route(new RegExp(`/api/print/${id}/duplicates$`), (route) => route.fulfill({ json: set }));
  const list = (sets) => ({ sets, total: sets.length, unchecked: 0, check: null });
  await page.route(/\/api\/prints\/duplicates(\?.*)?$/, (route) => route.fulfill({ json: list([set]) }));
  await page.route(/\/api\/admin\/duplicates(\?.*)?$/, (route) =>
    route.fulfill({ json: list([{ ...set, owner: { id: user.id, name: user.display_name } }]) }),
  );
  await page.route(/\/api\/(print\/merge|prints\/merge|admin\/duplicates\/merge)/, (route) => route.abort());
}

/** The account's theme and layouts as the shots want them, answered in the browser: nothing is saved on the account, so
 *  light and dark runs can go side by side. Returns the settings, to change between shots. */
export async function browserSettings(context, initial) {
  const settings = { ...initial };
  const answer = (path, key) =>
    context.route(new RegExp(`/api/settings/${path}$`), async (route) => {
      if (route.request().method() !== "GET") return route.abort();
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), [key]: settings[path] } });
    });
  await answer("theme", "theme");
  await answer("categories-view", "view");
  await answer("print-profiles-view", "view");
  return settings;
}
