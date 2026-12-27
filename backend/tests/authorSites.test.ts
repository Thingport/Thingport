import { beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { profileLinkOwner } from "../src/services/authorProfileUrl";
import { deleteAuthorIfOrphaned, getLinkedAuthorIds, upsertAuthorFromImport } from "../src/services/authorService";
import { getDashboardSummary } from "../src/services/dashboardService";
import type { ImportedAuthorInfo } from "../src/services/importResolvers";
import { listPrints } from "../src/services/printQuery";
import { printTemplateValues } from "../src/modelFiles/templateValues";

// One author on several sites: joined by an admin, shown as one, and put back as they were when separated.

const app = createApp();
const stamp = Date.now();
let adminId: string;
let adminToken: string;
let memberId: string;
let memberToken: string;
let count = 0;

beforeAll(async () => {
  // The admin first: on an empty database the first account is made the owner.
  const register = async (name: string, role: "ADMIN" | "MEMBER") => {
    const login = { email: `${name}-${stamp}@example.com`, password: "password123" };
    const res = await request(app)
      .post("/api/register")
      .send({ ...login, displayName: name });
    if (!res.body.user?.id) throw new Error(`Couldn't register ${name}: ${res.status} ${JSON.stringify(res.body)}`);
    await prisma.user.update({ where: { id: res.body.user.id }, data: { role } });
    // Logged in again after the role changes.
    const { token } = (await request(app).post("/api/login").send(login)).body;
    return { token: token as string, id: res.body.user.id as string };
  };
  ({ token: adminToken, id: adminId } = await register("sites-admin", "ADMIN"));
  ({ token: memberToken, id: memberId } = await register("sites-member", "MEMBER"));
});

const info = (over: Partial<ImportedAuthorInfo> & { provider: string }): ImportedAuthorInfo =>
  ({
    externalId: `x${stamp}n${++count}`,
    name: null,
    handle: null,
    bio: null,
    bioTranslated: null,
    links: [],
    avatarUrl: null,
    backgroundUrl: null,
    ...over,
  }) as ImportedAuthorInfo;

const author = async (provider: string, over: Partial<ImportedAuthorInfo> = {}) =>
  (await upsertAuthorFromImport(info({ provider, name: `Maker ${stamp} ${count + 1}`, ...over })))!;

const model = async (userId: string, authorId: string, provider: string) => {
  const name = `model ${stamp} ${++count}`;
  return prisma.print.create({
    data: { userId, name, nameNormalized: name, authorId, sourceProvider: provider, sourceExternalId: String(count) },
  });
};

const as = (token: string) => ({
  get: (path: string) => request(app).get(`/api${path}`).set("Authorization", `Bearer ${token}`),
  patch: (path: string, body: object) =>
    request(app).patch(`/api${path}`).set("Authorization", `Bearer ${token}`).send(body),
  post: (path: string, body: object = {}) =>
    request(app).post(`/api${path}`).set("Authorization", `Bearer ${token}`).send(body),
});

const joinTo = async (main: { id: string }, ...others: { id: string }[]) => {
  const res = await as(adminToken).patch(`/author/${main.id}`, { sites: { join: others.map((other) => other.id) } });
  expect(res.status).toBe(200);
  return res.body;
};

describe("joining an author's sites", () => {
  it("is refused to a member, and so are the suggestions", async () => {
    const [a, b] = [await author("makerworld"), await author("printables")];
    expect((await as(memberToken).patch(`/author/${a.id}`, { sites: { join: [b.id] } })).status).toBe(403);
    expect((await as(memberToken).get(`/author/${a.id}/matches`)).status).toBe(403);
    expect((await as(memberToken).post(`/author/${a.id}/not-same`, { author_id: b.id })).status).toBe(403);
    expect((await prisma.author.findUniqueOrThrow({ where: { id: b.id } })).mainId).toBeNull();
  });

  it("shows one author with every site's models, on cards, the page and the dashboard", async () => {
    const [a, b] = [await author("makerworld"), await author("printables")];
    const first = await model(memberId, a.id, "makerworld");
    const second = await model(memberId, b.id, "printables");
    const before = await getDashboardSummary(memberId);
    await joinTo(a, b);

    for (const id of [a.id, b.id]) {
      const page = await as(memberToken).get(`/author/${id}`);
      expect(page.body.id).toBe(a.id);
      expect(page.body.sites).toMatchObject([
        { id: a.id, provider: "makerworld", model_count: 1 },
        { id: b.id, provider: "printables", name: b.name, model_count: 1 },
      ]);
      const list = await listPrints(memberId, { authorId: id });
      expect(list.prints.map((print) => print.id).toSorted()).toEqual([first.id, second.id].toSorted());
      expect(list.prints.map((print) => print.author?.id)).toEqual([a.id, a.id]);
    }
    const one = await as(memberToken).get(`/prints?author_id=${a.id}&author_site_id=${b.id}`);
    expect(one.body.map((print: { id: string }) => print.id)).toEqual([second.id]);

    const after = await getDashboardSummary(memberId, { models: 3, authors: 50, recent: 3 });
    expect(after.authorCount).toBe(before.authorCount - 1);
    expect(after.topAuthors.find((top) => top.id === a.id)?.modelCount).toBe(2);
    expect(after.topAuthors.some((top) => top.id === b.id)).toBe(false);
  });

  it("leaves each site's own name to imports and to what's on disk", async () => {
    const [a, b] = [await author("makerworld"), await author("printables")];
    const print = await model(memberId, b.id, "printables");
    await joinTo(a, b);
    await upsertAuthorFromImport(info({ provider: "printables", externalId: b.externalId, name: "Renamed there" }));
    const row = await prisma.author.findUniqueOrThrow({ where: { id: b.id } });
    expect(row).toMatchObject({ name: "Renamed there", mainId: a.id });
    expect((await printTemplateValues(print, "{creator}")).creator).toBe("Renamed there");
  });

  it("puts everything back when separated, and keeps the rest joined", async () => {
    const [a, b, c] = [await author("makerworld"), await author("printables"), await author("thingiverse")];
    for (const one of [a, b, c]) await model(memberId, one.id, one.provider);
    await joinTo(a, b, c);
    const res = await as(adminToken).patch(`/author/${a.id}`, { sites: { separate: [b.id] } });
    expect(res.body.sites.map((site: { id: string }) => site.id)).toEqual([a.id, c.id]);
    const own = await as(memberToken).get(`/author/${b.id}`);
    expect(own.body).toMatchObject({ id: b.id, name: b.name });
    expect(own.body.sites).toHaveLength(1);
  });

  it("shows another of the sites when asked, and saves the other fields to that one", async () => {
    const [a, b] = [await author("makerworld"), await author("printables")];
    const res = await as(adminToken).patch(`/author/${a.id}`, {
      name: "Shown now",
      sites: { join: [b.id], shown: b.id },
    });
    expect(res.body).toMatchObject({ id: b.id, name: "Shown now" });
    expect((await prisma.author.findUniqueOrThrow({ where: { id: a.id } })).name).toBe(a.name);
    expect((await as(memberToken).get(`/author/${a.id}`)).body.id).toBe(b.id);
  });

  it("brings everyone an author is already joined with, one level deep", async () => {
    const [a, b, c] = [await author("makerworld"), await author("printables"), await author("thingiverse")];
    await joinTo(b, c);
    await joinTo(a, c);
    const rows = await prisma.author.findMany({ where: { id: { in: [b.id, c.id] } } });
    expect(rows.map((row) => row.mainId)).toEqual([a.id, a.id]);
  });

  it("refuses a save for an author joined elsewhere meanwhile, and changes nothing", async () => {
    const [a, b, c] = [await author("makerworld"), await author("printables"), await author("thingiverse")];
    await joinTo(a, b);
    const name = await as(adminToken).patch(`/author/${b.id}`, { name: "Stale" });
    const sites = await as(adminToken).patch(`/author/${b.id}`, { name: "Stale", sites: { join: [c.id] } });
    for (const res of [name, sites]) expect([res.status, res.body.code]).toEqual([409, "AUTHOR_JOINED"]);
    expect((await prisma.author.findUniqueOrThrow({ where: { id: b.id } })).name).toBe(b.name);
    expect((await prisma.author.findUniqueOrThrow({ where: { id: c.id } })).mainId).toBeNull();
  });

  it("saves neither the name nor the sites when one can't be", async () => {
    const [a, b] = [await author("makerworld"), await author("printables")];
    const gone = await as(adminToken).patch(`/author/${a.id}`, { name: "Half", sites: { join: ["printables:none"] } });
    expect(gone.status).toBe(409);
    const stranger = await as(adminToken).patch(`/author/${a.id}`, { name: "Half", sites: { shown: b.id } });
    expect(stranger.status).toBe(400);
    expect((await prisma.author.findUniqueOrThrow({ where: { id: a.id } })).name).toBe(a.name);
  });

  it("keeps a joined author whose last model goes, so the next import finds them joined", async () => {
    const [a, b] = [await author("makerworld"), await author("printables")];
    await joinTo(a, b);
    await deleteAuthorIfOrphaned(b.id);
    await deleteAuthorIfOrphaned(a.id);
    expect(await prisma.author.count({ where: { id: { in: [a.id, b.id] } } })).toBe(2);
    // On their own again, with no models: gone, as they would have been.
    await as(adminToken).patch(`/author/${a.id}`, { sites: { separate: [b.id] } });
    expect(await prisma.author.findUnique({ where: { id: b.id } })).toBeNull();
  });
});

describe("saying a joined author is you", () => {
  it("counts for every site, and stays with the one it was said on when they're separated", async () => {
    const [a, b] = [await author("makerworld"), await author("printables")];
    const theirs = await model(memberId, b.id, "printables");
    expect((await as(memberToken).post(`/author/${a.id}/link`)).status).toBe(200);
    await joinTo(a, b);
    expect(await getLinkedAuthorIds(memberId)).toEqual([a.id, b.id]);
    expect((await as(adminToken).get(`/author/${b.id}`)).body.is_linked).toBe(true);
    const mine = await listPrints(memberId, { authorId: "self" });
    expect(mine.prints.some((print) => print.id === theirs.id)).toBe(true);
    // Nobody else can claim them through the other site.
    expect((await as(adminToken).post(`/author/${b.id}/link`)).body.code).toBe("AUTHOR_ALREADY_LINKED");

    await as(adminToken).patch(`/author/${a.id}`, { sites: { separate: [b.id] } });
    expect(await getLinkedAuthorIds(memberId)).toEqual([a.id]);
    await prisma.authorLink.deleteMany({ where: { userId: memberId } });
  });

  it("is refused when one of the sites is a site the user has an author on already", async () => {
    const [own, shown, other] = [await author("cults3d"), await author("myminifactory"), await author("cults3d")];
    await joinTo(shown, other);
    expect((await as(memberToken).post(`/author/${own.id}/link`)).status).toBe(200);
    const res = await as(memberToken).post(`/author/${shown.id}/link`);
    expect([res.status, res.body.code]).toEqual([409, "PROVIDER_ALREADY_LINKED"]);
    await prisma.authorLink.deleteMany({ where: { authorId: own.id } });
  });

  it("keeps two authors different people claimed apart", async () => {
    const [a, b] = [await author("makerworld"), await author("printables")];
    await as(memberToken).post(`/author/${a.id}/link`);
    await as(adminToken).post(`/author/${b.id}/link`);
    const res = await as(adminToken).patch(`/author/${a.id}`, { sites: { join: [b.id] } });
    expect([res.status, res.body.code]).toEqual([409, "AUTHORS_CLAIMED_APART"]);
    expect((await prisma.author.findUniqueOrThrow({ where: { id: b.id } })).mainId).toBeNull();
    await prisma.authorLink.deleteMany({ where: { userId: { in: [memberId, adminId] } } });
  });
});

describe("suggesting the same author on another site", () => {
  const matches = async (id: string, q = "") =>
    (await as(adminToken).get(`/author/${id}/matches${q && `?q=${encodeURIComponent(q)}`}`)).body.items as {
      id: string;
      reason: string | null;
      providers: string[];
    }[];

  it("finds one their profile links to, whichever side the link is on, before one of the same name", async () => {
    const handle = `nora${stamp}`;
    const a = await author("makerworld", {
      name: `Nora ${stamp}`,
      handle,
      links: [`https://www.printables.com/@${handle}_P`],
    });
    const linked = await author("printables", { name: "Someone", handle: `${handle}_p` });
    const named = await author("thingiverse", { name: `nora ${stamp}` });
    const sameSite = await author("makerworld", { name: `Nora ${stamp}` });
    const found = await matches(a.id);
    expect(found.map(({ id, reason }) => [id, reason])).toEqual([
      [linked.id, "linked"],
      [named.id, "name"],
    ]);
    expect(found.some((match) => match.id === sameSite.id)).toBe(false);
    expect((await matches(linked.id)).map(({ id, reason }) => [id, reason])).toEqual([[a.id, "linked"]]);
  });

  it("doesn't take a link that only mentions their name for one to their page", async () => {
    const handle = `shopkeeper${stamp}`;
    const a = await author("printables", { handle });
    await author("makerworld", { links: [`https://shop.example/${handle}`] });
    expect(await matches(a.id)).toEqual([]);
  });

  it("leaves out one an admin said isn't them, on both pages, though a search still finds them", async () => {
    const [a, b] = [
      await author("makerworld", { name: `Twin ${stamp}` }),
      await author("printables", { name: `Twin ${stamp}` }),
    ];
    expect((await as(adminToken).post(`/author/${a.id}/not-same`, { author_id: b.id })).status).toBe(204);
    expect(await matches(a.id)).toEqual([]);
    expect(await matches(b.id)).toEqual([]);
    expect((await matches(a.id, `twin ${stamp}`)).map((match) => match.id)).toEqual([b.id]);
  });

  it("offers someone joined already as the one shown for them, with all their sites", async () => {
    const [b, c] = [await author("printables"), await author("thingiverse", { name: `Hidden ${stamp}` })];
    await joinTo(b, c);
    const a = await author("makerworld");
    expect(await matches(a.id, `hidden ${stamp}`)).toMatchObject([
      { id: b.id, providers: expect.arrayContaining(["printables", "thingiverse"]) },
    ]);
  });

  it("reads whose page a link is only from a creator's page on a site it knows", () => {
    expect(profileLinkOwner("www.printables.com/@Nora_P")).toEqual({ provider: "printables", name: "nora_p" });
    expect(profileLinkOwner("https://www.thingiverse.com/Nora/designs")).toEqual({
      provider: "thingiverse",
      name: "nora",
    });
    expect(profileLinkOwner("https://www.printables.com/model/123-clip")).toBeNull();
    expect(profileLinkOwner("https://nora.example/@nora")).toBeNull();
    expect(profileLinkOwner("not a link")).toBeNull();
  });
});
