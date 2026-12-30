import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { HttpError } from "../utils/fileUtils";
import type { ImportedAuthorInfo } from "./importResolvers";
import type { Author, User } from "@prisma/client";
import { authorProfileUrl, storedProfilePage } from "./authorProfileUrl";
import { changeAuthorSites, joinedElsewhere, withJoinedAuthors, type AuthorSitesChange } from "./authorSites";

export function buildAuthorId(provider: string, externalId: string): string {
  return `${provider}:${externalId}`;
}

/** Refreshes every field the import got, except ones edited on the author's page. Never throws: a broken author
 *  shouldn't fail the import. */
export async function upsertAuthorFromImport(info: ImportedAuthorInfo | null): Promise<Author | null> {
  if (!info) return null;
  const id = buildAuthorId(info.provider, info.externalId);
  let author: Author;
  let renamed = false;
  let profileUrl: string | null;
  try {
    profileUrl = authorProfileUrl(info);
  } catch {
    return null;
  }
  const upsert = () =>
    prisma.author.upsert({
      where: { id },
      create: {
        id,
        provider: info.provider,
        externalId: info.externalId,
        name: info.name,
        sourceName: info.name,
        handle: info.handle,
        bio: info.bio,
        bioTranslated: info.bioTranslated,
        links: info.links,
        profileUrl,
        avatarUrl: info.avatarUrl,
        backgroundUrl: info.backgroundUrl,
      },
      // An existing author is refreshed below, in one transaction.
      update: {},
    });
  for (let attempt = 1; ; attempt += 1) {
    try {
      // With nothing to update, Prisma upserts by reading then creating: two first imports of an author can both miss
      // the row, and the later create fails (P2002). Going again finds the row the other one made.
      author = await upsert().catch((err) => {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return upsert();
        throw err;
      });
    } catch {
      return null;
    }
    if (info.unverified) break;
    try {
      ({ author, renamed } = await refreshFromImport(id, info, profileUrl, author));
      break;
    } catch (err) {
      // Gone since the upsert, as when their last model was deleted meanwhile: made again once, else the model is
      // imported without them rather than linked to a row that isn't there.
      const kept = await prisma.author.findUnique({ where: { id }, select: { id: true } }).catch(() => null);
      if (!kept) {
        if (attempt < 2) continue;
        return null;
      }
      // A refresh that fails otherwise leaves the author as the upsert found or made them: the import still links its
      // model to them.
      console.error("Couldn't refresh the author from the import", err);
      break;
    }
  }
  const linked = await linkUnattributedPrints(author.id).catch((err) => {
    console.error("Couldn't link earlier imports to their author", err);
    return 0;
  });
  // LICENSE.txt names the author: their models' files follow a new name, and models just linked to them, before the
  // import goes on. A name rarely changes, so this is rarely more than a few small files.
  if (renamed || linked > 0) {
    const { syncAuthorLicenseFiles } = await import("./licenseFile");
    await syncAuthorLicenseFiles(author.id).catch((err) =>
      console.error("Couldn't rewrite the author's LICENSE.txt files", err),
    );
  }
  return author;
}

/** Writes what an import got, in one transaction: two imports crossing can't leave the names (shown, the site's, the
 *  handle, which models known only by name are matched on) from different ones. Fields it lacks are kept, so a
 *  creator-summary-only import doesn't wipe a fuller profile. The name, bio and links are written only while they
 *  haven't been edited on the author's page: the flag is checked by the write itself, so an edit saved while the
 *  import ran isn't overwritten. `renamed` says whether these writes changed the name or handle LICENSE.txt credits,
 *  from the row as they found it: an import that started before the author existed may still rename the one another
 *  made meanwhile, and its models' files follow. */
async function refreshFromImport(
  id: string,
  info: ImportedAuthorInfo,
  profileUrl: string | null,
  author: Author,
): Promise<{ author: Author; renamed: boolean }> {
  const writes: ((tx: Prisma.TransactionClient) => Promise<Prisma.BatchPayload>)[] = [];
  const always = {
    // The site's name is kept for matching even where an edited name is shown.
    sourceName: info.name ?? undefined,
    handle: info.handle ?? undefined,
    // Not an edited field: links edited on the author's page don't change their page on the site.
    profileUrl: profileUrl ?? undefined,
    avatarUrl: info.avatarUrl ?? undefined,
    backgroundUrl: info.backgroundUrl ?? undefined,
  };
  if (Object.values(always).some((value) => value !== undefined)) {
    writes.push((tx) => tx.author.updateMany({ where: { id }, data: always }));
  }
  if (info.name != null) {
    writes.push((tx) => tx.author.updateMany({ where: { id, nameEdited: false }, data: { name: info.name } }));
  }
  if (info.bio != null) {
    // A different bio takes its own translation, or none: the stored one is of the bio it replaces. The same bio keeps
    // the stored translation unless the import brings one. Each write compares with the bio stored as it runs, so an
    // import crossing this one can't make the choice stale.
    const bio = info.bio;
    writes.push((tx) =>
      tx.author.updateMany({
        where: { id, bioEdited: false, OR: [{ bio: null }, { bio: { not: bio } }] },
        data: { bio, bioTranslated: info.bioTranslated ?? null },
      }),
    );
    if (info.bioTranslated != null) {
      const bioTranslated = info.bioTranslated;
      writes.push((tx) => tx.author.updateMany({ where: { id, bioEdited: false, bio }, data: { bioTranslated } }));
    }
  } else if (info.bioTranslated != null) {
    const bioTranslated = info.bioTranslated;
    writes.push((tx) => tx.author.updateMany({ where: { id, bioEdited: false }, data: { bioTranslated } }));
  }
  if (info.links.length) {
    writes.push((tx) => tx.author.updateMany({ where: { id, linksEdited: false }, data: { links: info.links } }));
  }
  if (!writes.length) return { author, renamed: false };
  return prisma.$transaction(async (tx) => {
    // Locked until the writes are done, so no other import's change lands between this read and them.
    const [before] = await tx.$queryRaw<Pick<Author, "name" | "handle" | "links" | "profileUrl" | "linksEdited">[]>`
      SELECT name, handle, links, "profileUrl", "linksEdited" FROM "Author" WHERE id = ${id} FOR UPDATE
    `;
    // The links this import replaces may be all that says where their page on the site is (an author from before
    // profileUrl whose page the migration passed over, or copied another link for): it's kept, unless this import
    // brings one of its own.
    const storedPage = before && storedProfilePage(info.provider, before.profileUrl);
    if (before && info.links.length && !profileUrl && !storedPage && !before.linksEdited) {
      const kept = authorProfileUrl({ provider: info.provider, externalId: info.externalId, links: before.links });
      if (kept) await tx.author.updateMany({ where: { id }, data: { profileUrl: kept } });
    }
    for (const write of writes) await write(tx);
    const after = await tx.author.update({ where: { id }, data: { version: { increment: 1 } } });
    // A row that wasn't there to lock, and is now, is one another import made meanwhile: its files follow these names.
    const renamed = !before || before.name !== after.name || before.handle !== after.handle;
    return { author: after, renamed };
  });
}

/** Whether author `a` goes by `creator`: by the site's name, handle, or the name shown while it's still the site's (an
 *  edited one is no name the site knows them by), ignoring case and a leading "@". */
const goesBy = (creator: Prisma.Sql) => Prisma.sql`(
  (NOT a."nameEdited" AND lower(ltrim(trim(a.name), '@')) = lower(ltrim(trim(${creator}), '@')))
  OR lower(ltrim(trim(a."sourceName"), '@')) = lower(ltrim(trim(${creator}), '@'))
  OR lower(ltrim(trim(a.handle), '@')) = lower(ltrim(trim(${creator}), '@'))
)`;

/** Models that only know their author by name, paired with the one author of the same provider who goes by it: of its
 *  main source's, or its files', as the name may be from either. A name two authors share matches nobody. */
const LINKABLE_PRINTS = Prisma.sql`
  SELECT p2.id AS print_id, min(a.id) AS author_id
  FROM "Print" p2
  JOIN "Author" a ON a.provider IN (p2."sourceProvider", p2."filesProvider") AND ${goesBy(Prisma.sql`p2.creator`)}
  WHERE p2."authorId" IS NULL AND p2.creator IS NOT NULL AND trim(p2.creator) <> ''
  GROUP BY p2.id
  HAVING count(*) = 1
`;

/** Links name-only models to their author: with `authorId`, that author's, as an import saves them; without, every
 *  one, as on startup. Returns how many were linked. */
export async function linkUnattributedPrints(authorId?: string): Promise<number> {
  return prisma.$executeRaw`
    UPDATE "Print" p SET "authorId" = m.author_id
    FROM (${LINKABLE_PRINTS}) m
    WHERE p.id = m.print_id ${authorId ? Prisma.sql`AND m.author_id = ${authorId}` : Prisma.empty}
  `;
}

/** The one author of `provider` who goes by `creator`, for a model whose import got only the name; null for none, or
 *  for a name two authors share. */
export async function authorIdByName(provider: string, creator: string): Promise<string | null> {
  const [row] = await prisma.$queryRaw<{ id: string }[]>`
    SELECT min(a.id) AS id FROM "Author" a
    WHERE a.provider = ${provider} AND ${goesBy(Prisma.sql`${creator}::text`)}
    HAVING count(*) = 1
  `;
  return row?.id ?? null;
}

/** Authors are shared across users, so this checks every user's prints. One an admin edited, or joined with another
 *  site's, stays: the next import of them would otherwise make them again from the site's values, on their own. */
export async function deleteAuthorIfOrphaned(authorId: string): Promise<void> {
  const remaining = await prisma.print.count({ where: { authorId } });
  if (remaining > 0) return;
  await prisma.author
    .deleteMany({
      where: {
        id: authorId,
        nameEdited: false,
        bioEdited: false,
        linksEdited: false,
        mainId: null,
        sites: { none: {} },
      },
    })
    .catch(() => undefined);
}

/** Whether someone said they're this author, on any site the author is joined on. Doesn't reveal who. */
export async function isAuthorLinked(authorId: string): Promise<boolean> {
  const link = await prisma.authorLink.findFirst({
    where: { authorId: { in: await withJoinedAuthors([authorId]) } },
    select: { id: true },
  });
  return Boolean(link);
}

export async function getLinkedAuthorsForUser(userId: string): Promise<Author[]> {
  const ids = await getLinkedAuthorIds(userId);
  const authors = await prisma.author.findMany({ where: { id: { in: ids } } });
  return authors.toSorted((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
}

/** The authors the user said they are, with every site each is joined on: saying it on one counts for all. */
export async function getLinkedAuthorIds(userId: string): Promise<string[]> {
  const links = await prisma.authorLink.findMany({ where: { userId }, select: { authorId: true } });
  return withJoinedAuthors(links.map((l) => l.authorId));
}

export type AuthorEdit = { name?: string | null; bio?: string | null; links?: string[] };

/** What an edit writes. `legacyProfileUrl`: their page on the site, to keep now that the links it's read from change. */
function authorEditData(author: Author, edit: AuthorEdit) {
  const data: Prisma.AuthorUpdateInput = { version: { increment: 1 } };
  let legacyProfileUrl: string | null = null;
  if (edit.name !== undefined) {
    data.name = edit.name || null;
    data.nameEdited = true;
  }
  if (edit.bio !== undefined) {
    data.bio = edit.bio || null;
    // The site's bio, translated: it would show in place of an emptied one.
    data.bioTranslated = null;
    data.bioEdited = true;
  }
  if (edit.links !== undefined) {
    data.links = edit.links;
    data.linksEdited = true;
    // The site's page, while it's still read from the links the import saved: once they're edited it no longer is.
    // The migration copied only addresses with a scheme, and an author it passed over, or copied another link for,
    // would lose theirs here.
    if (!author.linksEdited && !storedProfilePage(author.provider, author.profileUrl)) {
      legacyProfileUrl = authorProfileUrl(author);
    }
  }
  return { data, legacyProfileUrl };
}

/** Authors are shared by everyone on the instance, so only an admin edits one (the route checks). Each field sent is
 *  marked edited, and imports keep it from then on. */
export async function editAuthor(
  authorId: string,
  edit: AuthorEdit,
): Promise<{ author: Author; licenseSyncFailed: boolean }> {
  const author = await prisma.author.findUnique({ where: { id: authorId } });
  if (!author) throw new HttpError(404, "Author not found");
  // Its page shows another author's details now: a form opened before that would change ones nobody sees.
  if (author.mainId) throw joinedElsewhere();

  const { data, legacyProfileUrl } = authorEditData(author, edit);
  // The fill checks the column is still as read, so it keeps a page an import saved since the read above.
  const update = prisma.author.update({ where: { id: authorId }, data });
  const updated = legacyProfileUrl
    ? (
        await prisma.$transaction([
          prisma.author.updateMany({
            where: { id: authorId, profileUrl: author.profileUrl, linksEdited: false },
            data: { profileUrl: legacyProfileUrl },
          }),
          update,
        ])
      )[1]
    : await update;

  // LICENSE.txt names the author, as after an import that renames them. Whenever a name is saved, not only a changed
  // one: an import may have renamed them, and rewritten the files, since the read above.
  const licenseSyncFailed = edit.name !== undefined && !(await rewriteLicenseFiles(updated.id));
  return { author: updated, licenseSyncFailed };
}

/** The editor's save when it changes which sites the author is on. `edit` goes to the one shown from now on, whose
 *  details the form has. Together or not at all: whoever saved sees one error and nothing changed. */
export async function editAuthorSites(
  authorId: string,
  edit: AuthorEdit,
  sites: AuthorSitesChange,
): Promise<{ author: Author; licenseSyncFailed: boolean; claimed: boolean }> {
  if (!(await prisma.author.findUnique({ where: { id: authorId }, select: { id: true } }))) {
    throw new HttpError(404, "Author not found");
  }
  const saved = await prisma.$transaction(async (tx) => {
    const { shown, claimed, separated } = await changeAuthorSites(tx, authorId, sites);
    const before = await tx.author.findUniqueOrThrow({ where: { id: shown } });
    const { data, legacyProfileUrl } = authorEditData(before, edit);
    const author = await tx.author.update({
      where: { id: shown },
      data: { ...data, ...(legacyProfileUrl && { profileUrl: legacyProfileUrl }) },
    });
    return { author, claimed, separated };
  });
  // On their own again: one with no models left goes, as it would have.
  for (const id of saved.separated) await deleteAuthorIfOrphaned(id);
  const licenseSyncFailed = edit.name !== undefined && !(await rewriteLicenseFiles(saved.author.id));
  return { author: saved.author, licenseSyncFailed, claimed: saved.claimed };
}

/** Retry after a save whose LICENSE.txt rewrite failed: rewrites them from the name the author has now, and writes
 *  nothing to the author, so a name someone saved since stands. Admins only (the route checks). */
export async function retryAuthorLicenseFiles(
  authorId: string,
): Promise<{ author: Author; licenseSyncFailed: boolean }> {
  const before = await prisma.author.findUnique({
    where: { id: authorId },
    select: { name: true, handle: true, version: true },
  });
  if (!before) throw new HttpError(404, "Author not found");
  const written = await rewriteLicenseFiles(authorId);
  // Read after the rewrite, so the copy it answers with is no older than the name the files were written from. Any
  // write meanwhile may have renamed them, and back, leaving some files naming the name between: success is only claimed
  // for an author no write touched throughout. One that didn't rename them just leaves Retry to be pressed again.
  const author = await prisma.author.findUnique({ where: { id: authorId } });
  if (!author) throw new HttpError(404, "Author not found");
  const touched = author.version !== before.version || author.name !== before.name || author.handle !== before.handle;
  return { author, licenseSyncFailed: !written || touched };
}

/** Whether every one of the author's LICENSE.txt now names them as stored. */
async function rewriteLicenseFiles(authorId: string): Promise<boolean> {
  const { syncAuthorLicenseFiles } = await import("./licenseFile");
  const failed = await syncAuthorLicenseFiles(authorId).catch((err) => {
    console.error("Couldn't rewrite the author's LICENSE.txt files", err);
    return 1;
  });
  return failed === 0;
}

/** Enforces AuthorLink's rules, then copies the author's bio, cover and picture onto the user where they have none of
 *  their own: no avatar they chose, a Gravatar included, as the others saw the author's picture before avatars came. */
export async function linkAuthorToUser(userId: string, authorId: string): Promise<{ author: Author; user: User }> {
  const found = await prisma.author.findUnique({ where: { id: authorId }, include: { main: true } });
  if (!found) throw new HttpError(404, "Author not found");
  const { main, ...own } = found;
  const author = main ?? own;

  const [claimed, linkedAuthors] = await Promise.all([isAuthorLinked(author.id), getLinkedAuthorsForUser(userId)]);
  if (claimed) {
    throw new HttpError(409, "This author is already linked to an account", "AUTHOR_ALREADY_LINKED");
  }
  // Every site they're joined on, as the claim counts for them all: the order of two claims changes nothing.
  const sites = await prisma.author.findMany({
    where: { id: { in: await withJoinedAuthors([author.id]) } },
    select: { provider: true },
  });
  if (linkedAuthors.some((linked) => sites.some((site) => site.provider === linked.provider))) {
    throw new HttpError(409, "You already have a linked author for this provider", "PROVIDER_ALREADY_LINKED");
  }

  await prisma.authorLink.create({ data: { userId, authorId: author.id, provider: author.provider } });

  const currentUser = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const bio = author.bio || author.bioTranslated;
  const patch: { bio?: string; backgroundUrl?: string; avatarUrl?: string } = {};
  if (!currentUser.bio && bio) patch.bio = bio;
  // A drawn cover they picked is theirs too; only the one picked for them gives way.
  if (!currentUser.backgroundUrl && !currentUser.coverPreset && author.backgroundUrl) {
    patch.backgroundUrl = author.backgroundUrl;
  }
  if (!currentUser.avatarUrl && currentUser.avatarStyle === null && author.avatarUrl)
    patch.avatarUrl = author.avatarUrl;
  const user = Object.keys(patch).length
    ? await prisma.user.update({ where: { id: userId }, data: patch })
    : currentUser;

  return { author, user };
}
