import type { Author, Prisma } from "@prisma/client";
import { prisma } from "../db";
import type { AuthorSiteOut } from "../dto";
import { HttpError } from "../utils/fileUtils";
import { authorPage, isSamePage, profileLinkOwner } from "./authorProfileUrl";

// One author on several sites. Each site's author stays a row of its own, which that site's imports go on refreshing;
// an admin joins them by pointing the others at the one shown (`mainId`), so separating them puts back what was there.
// Everything that shows an author shows that one. What's on disk (LICENSE.txt, folder names) keeps each row's own name:
// it's the name the model's licence credits.

type Db = Pick<Prisma.TransactionClient, "author">;

const JOIN_LOCK = "author-sites";
const MATCH_LIMIT = 20;
// Shorter names are in too many addresses to look for.
const MIN_NAME_LENGTH = 3;

/** Each of these authors' ids with the ids of everyone joined with them, themselves included and the one shown first.
 *  An id with no author keeps only itself. */
export async function authorGroups(ids: string[], db: Db = prisma): Promise<Map<string, string[]>> {
  const groups = new Map(ids.map((id) => [id, [id]]));
  if (!ids.length) return groups;
  const asked = await db.author.findMany({ where: { id: { in: ids } }, select: { id: true, mainId: true } });
  const mains = [...new Set(asked.map((author) => author.mainId ?? author.id))];
  const joined = await db.author.findMany({
    where: { mainId: { in: mains } },
    select: { id: true, mainId: true },
    orderBy: { createdAt: "asc" },
  });
  for (const { id, mainId } of asked) {
    const main = mainId ?? id;
    groups.set(id, [main, ...joined.filter((author) => author.mainId === main).map((author) => author.id)]);
  }
  return groups;
}

/** Everyone these authors are joined with, themselves included. */
export async function withJoinedAuthors(ids: string[], db: Db = prisma): Promise<string[]> {
  return [...new Set([...(await authorGroups(ids, db)).values()].flat())];
}

const modelCounts = async (userId: string, authorIds: string[]) => {
  const counts = await prisma.print.groupBy({
    by: ["authorId"],
    // As their page lists them: a tool's parts aren't in it.
    where: { userId, toolId: null, authorId: { in: authorIds } },
    _count: true,
  });
  return new Map(counts.map((count) => [count.authorId, count._count]));
};

// Not toAuthorOut: imports reach this file, and dto.ts loads the provider list they're part of.
const siteOut = (author: Author, modelCount: number): AuthorSiteOut => ({
  id: author.id,
  provider: author.provider,
  name: author.name,
  handle: author.handle,
  bio: author.bio,
  bio_translated: author.bioTranslated,
  links: author.links,
  profile_url: authorPage(author),
  avatar_url: author.avatarUrl,
  model_count: modelCount,
});

/** The author on each site they're joined on, the one shown first, with how many of the user's models are from there. */
export async function authorSitesOut(authorId: string, userId: string): Promise<AuthorSiteOut[]> {
  const ids = (await authorGroups([authorId])).get(authorId)!;
  const [authors, counts] = await Promise.all([
    prisma.author.findMany({ where: { id: { in: ids } } }),
    modelCounts(userId, ids),
  ]);
  return authors
    .toSorted((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))
    .map((author) => siteOut(author, counts.get(author.id) ?? 0));
}

export type AuthorSitesChange = { join?: string[]; separate?: string[]; shown?: string };

/** Joins authors to `authorId`'s, separates some, and picks the one shown, in the caller's transaction. Joining one that
 *  is joined with others brings them all. Says who's shown, whether anyone claimed them, and who was separated. */
export async function changeAuthorSites(
  tx: Prisma.TransactionClient,
  authorId: string,
  change: AuthorSitesChange,
): Promise<{ shown: string; claimed: boolean; separated: string[] }> {
  // One at a time: two crossing could leave an author pointing at one that points on.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${JOIN_LOCK}))`;
  const join = [...new Set(change.join ?? [])];
  const groups = await authorGroups([authorId, ...join], tx);
  const own = groups.get(authorId)!;
  if (own[0] !== authorId) throw joinedElsewhere();
  const separate = new Set(change.separate ?? []);
  const known = await tx.author.findMany({
    where: { id: { in: [...new Set([...groups.values()].flat())] } },
    select: { id: true, mainId: true },
  });
  if (!join.every((id) => known.some((author) => author.id === id))) {
    throw new HttpError(409, "That author is no longer here", "AUTHOR_NOT_FOUND");
  }
  const separated = known.filter((author) => own.includes(author.id) && separate.has(author.id));
  const members = known.filter((author) => !separated.includes(author));
  const shown = change.shown ?? authorId;
  if (!members.some((author) => author.id === shown)) throw new HttpError(400, "Pick one of their sites to show");

  const claims = await tx.authorLink.findMany({
    where: { authorId: { in: members.map((author) => author.id) } },
    select: { userId: true },
  });
  if (new Set(claims.map((claim) => claim.userId)).size > 1) {
    throw new HttpError(409, "Different people here said they are these authors", "AUTHORS_CLAIMED_APART");
  }

  const point = async (rows: typeof known, mainId: string | null) => {
    const ids = rows.filter((author) => author.mainId !== mainId).map((author) => author.id);
    if (ids.length) await tx.author.updateMany({ where: { id: { in: ids } }, data: { mainId } });
  };
  await point([...separated, ...members.filter((author) => author.id === shown)], null);
  await point(
    members.filter((author) => author.id !== shown),
    shown,
  );
  // Every copy of them a page holds is older now.
  await tx.author.updateMany({
    where: { id: { in: known.map((author) => author.id) } },
    data: { version: { increment: 1 } },
  });
  return { shown, claimed: claims.length > 0, separated: separated.map((author) => author.id) };
}

export const joinedElsewhere = () =>
  new HttpError(409, "This author was joined with another one meanwhile. Reload the page.", "AUTHOR_JOINED");

/** Someone who may be the same author: `linked`, one's page links to the other's; `name`, they go by the same name. */
export type AuthorMatch = AuthorSiteOut & { reason: "linked" | "name" | null; providers: string[] };

const lower = (value: string | null | undefined) => value?.trim().replace(/^@/, "").toLowerCase() ?? "";
const namesOf = (author: Author) =>
  [author.name, author.sourceName, author.handle].map(lower).filter((name) => name.length >= MIN_NAME_LENGTH);

/** Whether one of `from`'s links is `to`'s page on their site. */
function linksTo(from: Author, to: Author): boolean {
  const page = authorPage(to);
  return from.links.some((link) => {
    if (isSamePage(link, page)) return true;
    const owner = profileLinkOwner(link);
    return owner?.provider === to.provider && [lower(to.handle), lower(to.externalId)].includes(owner.name);
  });
}

/** The authors an admin may want to join with this one: with `query`, any whose name has it; without, those on other
 *  sites who look like the same person, the surest first, apart from any an admin said aren't. Never joined unasked. */
export async function findAuthorMatches(authorId: string, userId: string, query: string): Promise<AuthorMatch[]> {
  const groupIds = (await authorGroups([authorId])).get(authorId)!;
  const own = await prisma.author.findMany({ where: { id: { in: groupIds } } });
  if (!own.length) throw new HttpError(404, "Author not found", "AUTHOR_NOT_FOUND");
  const found = new Map<string, "linked" | "name" | null>();

  if (query) {
    const contains = { contains: query.replace(/^@/, ""), mode: "insensitive" as const };
    const rows = await prisma.author.findMany({
      where: { id: { notIn: groupIds }, OR: [{ name: contains }, { sourceName: contains }, { handle: contains }] },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      take: MATCH_LIMIT,
    });
    for (const row of rows) found.set(row.id, null);
  } else {
    const names = [...new Set(own.flatMap(namesOf))];
    const mentioned = [...new Set(own.flatMap((author) => [lower(author.handle), lower(author.externalId)]))].filter(
      (name) => name.length >= MIN_NAME_LENGTH,
    );
    const pointedAt = own.flatMap((author) => author.links.flatMap((link) => profileLinkOwner(link)?.name ?? []));
    const candidates = await prisma.$queryRaw<{ id: string }[]>`
      SELECT a.id FROM "Author" a
      WHERE NOT a.id = ANY(${groupIds}) AND NOT a.provider = ANY(${own.map((author) => author.provider)})
        AND (
          lower(ltrim(trim(a.name), '@')) = ANY(${names})
          OR lower(ltrim(trim(a."sourceName"), '@')) = ANY(${names})
          OR lower(ltrim(trim(a.handle), '@')) = ANY(${[...names, ...pointedAt]})
          OR lower(a."externalId") = ANY(${pointedAt})
          OR EXISTS (
            SELECT 1 FROM unnest(a.links) link, unnest(${mentioned}::text[]) mention
            WHERE position(mention IN lower(link)) > 0
          )
        )
      ORDER BY a.id
      LIMIT 200
    `;
    const rows = await prisma.author.findMany({ where: { id: { in: candidates.map((row) => row.id) } } });
    for (const row of rows) {
      const linked = own.some((author) => linksTo(author, row) || linksTo(row, author));
      if (linked) found.set(row.id, "linked");
      else if (namesOf(row).some((name) => names.includes(name))) found.set(row.id, "name");
    }
  }

  // One entry per person: those joined already are offered as the one shown for them.
  const groups = await authorGroups([...found.keys()]);
  const people = new Map<string, "linked" | "name" | null>();
  for (const [id, reason] of found) {
    const shown = groups.get(id)![0];
    if (!people.has(shown) || reason === "linked") people.set(shown, reason);
  }
  const members = new Map([...groups.values()].map((group) => [group[0], group]));
  const everyone = [...members.values()].flat();
  const [authors, counts] = await Promise.all([
    prisma.author.findMany({ where: { id: { in: everyone } } }),
    modelCounts(userId, everyone),
  ]);
  const refused = (group: Author[]) =>
    group.some((author) =>
      own.some((mine) => mine.notSameIds.includes(author.id) || author.notSameIds.includes(mine.id)),
    );
  const matches: AuthorMatch[] = [];
  for (const [shown, reason] of people) {
    const group = authors.filter((author) => members.get(shown)!.includes(author.id));
    const main = group.find((author) => author.id === shown);
    if (!main || (!query && refused(group))) continue;
    const count = group.reduce((sum, author) => sum + (counts.get(author.id) ?? 0), 0);
    matches.push({ ...siteOut(main, count), reason, providers: [...new Set(group.map((author) => author.provider))] });
  }
  const rank = (match: AuthorMatch) => (match.reason === "linked" ? 0 : 1);
  return matches.toSorted((a, b) => rank(a) - rank(b) || b.model_count - a.model_count).slice(0, MATCH_LIMIT);
}

/** An admin said `otherId` isn't this author: not suggested again on either's page. */
export async function dismissAuthorMatch(authorId: string, otherId: string): Promise<void> {
  const groupIds = (await authorGroups([authorId])).get(authorId)!;
  await prisma.author.updateMany({
    where: { id: groupIds[0], NOT: { notSameIds: { has: otherId } } },
    data: { notSameIds: { push: otherId } },
  });
}
