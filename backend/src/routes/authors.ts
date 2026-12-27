import type { Author } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../db";
import { requireAdmin, requireAuth } from "../auth";
import { HttpError } from "../utils/fileUtils";
import { asyncHandler } from "../utils/asyncHandler";
import { parseBody } from "../utils/validate";
import { toAuthorOut, toUserOut } from "../dto";
import {
  editAuthor,
  editAuthorSites,
  getLinkedAuthorsForUser,
  isAuthorLinked,
  linkAuthorToUser,
  retryAuthorLicenseFiles,
} from "../services/authorService";
import { authorSitesOut, dismissAuthorMatch, findAuthorMatches } from "../services/authorSites";
import { BIO_MAX_LENGTH, PROFILE_LINKS_MAX } from "../services/publicProfileService";
import { webAddress } from "./profile";

const AUTHOR_NAME_MAX_LENGTH = 200;

const router = Router();
router.use(requireAuth);

// Authors are shared across users, so there's no ownership check.
router.get(
  "/author/:id",
  asyncHandler(async (req, res) => {
    const found = await prisma.author.findUnique({ where: { id: req.params.id }, include: { main: true } });
    // Coded, so the page can tell the author is gone from a 404 a proxy answered with.
    if (!found) throw new HttpError(404, "Author not found", "AUTHOR_NOT_FOUND");
    // One joined with another site's answers with the author shown for them, whose id says so.
    const author = found.main ?? found;
    res.json(await authorAnswer(req.userId!, author, await isAuthorLinked(author.id)));
  }),
);

/** The author as their own endpoints give them: with the sites they're on. */
const authorAnswer = async (userId: string, author: Author, linked: boolean) => ({
  ...toAuthorOut(author, linked),
  sites: await authorSitesOut(author.id, userId),
});

// Who the editor can join with this author: those who look like the same person, or with `q`, any by that name.
router.get(
  "/author/:id/matches",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const query = typeof req.query.q === "string" ? req.query.q.trim().slice(0, AUTHOR_NAME_MAX_LENGTH) : "";
    res.json({ items: await findAuthorMatches(req.params.id, req.userId!, query) });
  }),
);

router.post(
  "/author/:id/not-same",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { author_id: otherId } = parseBody(z.object({ author_id: z.string().min(1).max(500) }), req.body);
    await dismissAuthorMatch(req.params.id, otherId);
    res.status(204).end();
  }),
);

// Each field is optional: only the ones sent change. An empty name or bio clears it. The links' count is checked
// against the author's own below.
const authorEditSchema = z
  .object({
    name: z
      .string()
      .trim()
      .max(AUTHOR_NAME_MAX_LENGTH, `Keep the name to ${AUTHOR_NAME_MAX_LENGTH} characters`)
      .nullable(),
    bio: z.string().trim().max(BIO_MAX_LENGTH, `Keep the bio to ${BIO_MAX_LENGTH} characters`).nullable(),
    links: z.array(webAddress),
    // Which sites they're on: who to join, who to separate, and whose details show. The other fields are the shown one's.
    sites: z
      .object({
        join: z.array(z.string().min(1)).max(50),
        separate: z.array(z.string().min(1)).max(50),
        shown: z.string().min(1),
      })
      .partial(),
  })
  .partial();

router.patch(
  "/author/:id",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { sites, ...edit } = parseBody(authorEditSchema, req.body);
    // A body with none of them, as with a misspelt field the schema drops, would save nothing and still count a write.
    if (edit.name === undefined && edit.bio === undefined && edit.links === undefined && !sites) {
      throw new HttpError(400, "Send a name, bio, links or sites to change");
    }
    if (edit.links) {
      // Up to PROFILE_LINKS_MAX, or as many as are stored: an import keeps every link the site lists, and an edit that
      // takes one out keeps the rest. It adds none past the limit.
      const id = sites?.shown ?? req.params.id;
      const stored = await prisma.author.findUnique({ where: { id }, select: { links: true } });
      const max = Math.max(PROFILE_LINKS_MAX, stored?.links.length ?? 0);
      if (edit.links.length > max) throw new HttpError(400, `Up to ${max} links`);
    }
    // Read first: a lookup that fails then leaves the edit unsaved, not saved behind an error.
    const linked = await isAuthorLinked(req.params.id);
    const saved = sites
      ? await editAuthorSites(req.params.id, edit, sites)
      : { ...(await editAuthor(req.params.id, edit)), claimed: linked };
    res.json({
      ...(await authorAnswer(req.userId!, saved.author, saved.claimed)),
      license_sync_failed: saved.licenseSyncFailed,
    });
  }),
);

// The editor's Retry after a save left LICENSE.txt files naming the author as before. Sends nothing to save.
router.post(
  "/author/:id/license-files",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { author, licenseSyncFailed } = await retryAuthorLicenseFiles(req.params.id);
    res.json({
      ...(await authorAnswer(req.userId!, author, await isAuthorLinked(author.id))),
      license_sync_failed: licenseSyncFailed,
    });
  }),
);

router.get(
  "/me/author-links",
  asyncHandler(async (req, res) => {
    const authors = await getLinkedAuthorsForUser(req.userId!);
    res.json(authors.map((a) => toAuthorOut(a, true)));
  }),
);

router.post(
  "/author/:id/link",
  asyncHandler(async (req, res) => {
    const { author, user } = await linkAuthorToUser(req.userId!, req.params.id);
    res.json({ author: await authorAnswer(req.userId!, author, true), user: toUserOut(user) });
  }),
);

export default router;
