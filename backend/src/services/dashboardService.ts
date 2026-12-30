import { createHash } from "node:crypto";
import { prisma } from "../db";
import { RENDERABLE_MODEL_EXTS } from "../config";
import {
  coverThumbUrl,
  galleryCover,
  hasOwnColors,
  lookAtPictures,
  plateThumbUrl,
  previewImageUrl,
  renderUrl,
} from "../dto";
import type { AssetsSeen } from "./modelAssets";

const TOP_MODELS_PREVIEW = 3;
const TOP_MODELS_LIST_MAX = 50;
const TOP_AUTHORS_PREVIEW = 5;
const TOP_AUTHORS_LIST_MAX = 50;
const RECENTLY_ADDED_LIMIT = 3;
const RECENTLY_ADDED_LIST_MAX = 50;

export type DashboardModel = {
  id: string;
  name: string;
  thumbUrl: string | null;
  /** The model's own picture, where it has one; null for a model we have nothing but our own render of, which the
   *  row then tints instead. */
  photoUrl: string | null;
  /** The first plate's render for the browser to tint. Unversioned until it exists: asking for it queues it. */
  renderUrl: string | null;
  viewCount: number;
  printCount: number;
  createdAt: Date;
};

export type DashboardAuthor = {
  id: string;
  name: string | null;
  handle: string | null;
  avatarUrl: string | null;
  modelCount: number;
};

export type DashboardProvider = {
  provider: string;
  modelCount: number;
};

export type DashboardSummary = {
  collectionCount: number;
  modelCount: number;
  authorCount: number;
  categoryCount: number;
  topViewed: DashboardModel[];
  topPrinted: DashboardModel[];
  topAuthors: DashboardAuthor[];
  topProviders: DashboardProvider[];
  recentlyAdded: DashboardModel[];
};

type PrintForModelSummary = {
  id: string;
  name: string;
  viewCount: number;
  printCount: number;
  createdAt: Date;
  assetsPath: string | null;
  plates: { id: string; filename: string; thumbGenerated: boolean }[];
  previewImages: { id: string; generated: boolean }[];
};

/** By the same rule the model cards follow (frontend components/media/modelPicture.ts): the model's thumbnail unless
 *  that thumbnail is one we drew, and then the cover, which is the model in its own colours wherever the render found
 *  any. */
function ownPictureUrl(print: PrintForModelSummary, seen?: AssetsSeen): string | null {
  const cover = galleryCover(print.previewImages, print.assetsPath, seen);
  const coverThumb = coverThumbUrl(cover, print.assetsPath, seen);
  if (coverThumb) return coverThumb;
  const plate = print.plates[0];
  if (!plate) return null;
  const thumb = plateThumbUrl(plate.id, print.assetsPath, seen);
  if (thumb && !plate.thumbGenerated) return thumb;
  if (!cover?.generated || !hasOwnColors(plate.id, print.assetsPath, seen)) return null;
  return previewImageUrl(cover.id, print.assetsPath, seen);
}

/** Many models at once, their pictures looked for together. */
export async function toModelSummaries(prints: PrintForModelSummary[]): Promise<DashboardModel[]> {
  // A card goes by its first picture that's there, nearly always the first.
  const seen = await lookAtPictures(
    prints.map((print) => ({
      home: print.assetsPath,
      plates: print.plates,
      images: print.previewImages.slice(0, 1),
    })),
  );
  return prints.map((print) => toModelSummary(print, seen));
}

export function toModelSummary(print: PrintForModelSummary, seen?: AssetsSeen): DashboardModel {
  const first = print.plates[0];
  const plateId = first?.id ?? null;
  return {
    id: print.id,
    name: print.name,
    thumbUrl:
      coverThumbUrl(galleryCover(print.previewImages, print.assetsPath, seen), print.assetsPath, seen) ??
      (plateId ? plateThumbUrl(plateId, print.assetsPath, seen) : null),
    photoUrl: ownPictureUrl(print, seen),
    renderUrl: first ? renderUrl(first, print.assetsPath, seen) : null,
    viewCount: print.viewCount,
    printCount: print.printCount,
    createdAt: print.createdAt,
  };
}

export const MODEL_SUMMARY_SELECT = {
  id: true,
  name: true,
  viewCount: true,
  printCount: true,
  createdAt: true,
  assetsPath: true,
  plates: {
    take: 1,
    orderBy: { position: "asc" as const },
    select: { id: true, filename: true, thumbGenerated: true },
  },
  // All of them, as the card goes by the first that's there (galleryCover).
  previewImages: { orderBy: { position: "asc" as const }, select: { id: true, generated: true } },
};

async function fetchTopViewed(userId: string, limit: number): Promise<DashboardModel[]> {
  const prints = await prisma.print.findMany({
    where: { userId, viewCount: { gt: 0 } },
    orderBy: { viewCount: "desc" },
    take: limit,
    select: MODEL_SUMMARY_SELECT,
  });
  return toModelSummaries(prints);
}

async function fetchTopPrinted(userId: string, limit: number): Promise<DashboardModel[]> {
  const prints = await prisma.print.findMany({
    where: { userId, printCount: { gt: 0 } },
    orderBy: { printCount: "desc" },
    take: limit,
    select: MODEL_SUMMARY_SELECT,
  });
  return toModelSummaries(prints);
}

async function fetchRecentlyAdded(userId: string, limit: number): Promise<DashboardModel[]> {
  const prints = await prisma.print.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: MODEL_SUMMARY_SELECT,
  });
  return toModelSummaries(prints);
}

/** The authors of the user's models with how many each made, most first. One joined on several sites counts once. */
async function fetchAuthors(userId: string): Promise<DashboardAuthor[]> {
  const grouped = await prisma.print.groupBy({
    by: ["authorId"],
    where: { userId, authorId: { not: null } },
    _count: true,
  });
  const select = { id: true, name: true, handle: true, avatarUrl: true } as const;
  const authors = await prisma.author.findMany({
    where: { id: { in: grouped.map((g) => g.authorId as string) } },
    select: { ...select, main: { select } },
  });
  const byId = new Map(authors.map(({ main, ...author }) => [author.id, main ?? author]));
  const shown = new Map<string, DashboardAuthor>();
  for (const { authorId, _count: count } of grouped) {
    const author = byId.get(authorId as string);
    if (!author) continue;
    shown.set(author.id, { ...author, modelCount: (shown.get(author.id)?.modelCount ?? 0) + count });
  }
  return [...shown.values()].toSorted((a, b) => b.modelCount - a.modelCount);
}

async function fetchTopAuthors(userId: string, limit: number): Promise<DashboardAuthor[]> {
  return (await fetchAuthors(userId)).slice(0, limit);
}

async function fetchTopProviders(userId: string): Promise<DashboardProvider[]> {
  const grouped = await prisma.print.groupBy({
    by: ["sourceProvider"],
    where: { userId },
    _count: true,
  });
  const buckets = new Map<string, number>();
  for (const g of grouped) {
    const key = g.sourceProvider ?? "thingport";
    buckets.set(key, (buckets.get(key) ?? 0) + g._count);
  }
  return [...buckets.entries()]
    .map(([provider, modelCount]) => ({ provider, modelCount }))
    .toSorted((a, b) => b.modelCount - a.modelCount);
}

/** How many of each list the summary holds. The defaults suit a quick overview, as the MCP tool gives; the web
 *  dashboard asks for as many as a panel can be set to show. */
export type SummaryListSizes = { models: number; authors: number; recent: number };

export async function getDashboardSummary(
  userId: string,
  sizes: SummaryListSizes = { models: TOP_MODELS_PREVIEW, authors: TOP_AUTHORS_PREVIEW, recent: RECENTLY_ADDED_LIMIT },
): Promise<DashboardSummary> {
  const [collectionCount, modelCount, authors, categoryCount, topViewed, topPrinted, topProviders, recentlyAdded] =
    await Promise.all([
      prisma.collection.count({ where: { userId } }),
      prisma.print.count({ where: { userId } }),
      fetchAuthors(userId),
      prisma.category.count({ where: { userId } }),
      fetchTopViewed(userId, sizes.models),
      fetchTopPrinted(userId, sizes.models),
      fetchTopProviders(userId),
      fetchRecentlyAdded(userId, sizes.recent),
    ]);

  return {
    collectionCount,
    modelCount,
    authorCount: authors.length,
    categoryCount,
    topViewed,
    topPrinted,
    topAuthors: authors.slice(0, sizes.authors),
    topProviders,
    recentlyAdded,
  };
}

export function getTopViewedList(userId: string): Promise<DashboardModel[]> {
  return fetchTopViewed(userId, TOP_MODELS_LIST_MAX);
}

export function getTopPrintedList(userId: string): Promise<DashboardModel[]> {
  return fetchTopPrinted(userId, TOP_MODELS_LIST_MAX);
}

export function getTopAuthorsList(userId: string): Promise<DashboardAuthor[]> {
  return fetchTopAuthors(userId, TOP_AUTHORS_LIST_MAX);
}

/**
 * One of the user's models whose first file can be shown in 3D, the same one all day. The day is the
 * caller's own date, so the pick changes at the user's midnight rather than the server's.
 */
export async function getFeaturedModelId(userId: string, day: string): Promise<string | null> {
  // Plates are renumbered from 0 on every delete and reorder, so position 0 is the one a preview shows.
  const where = {
    userId,
    plates: {
      some: {
        position: 0,
        OR: [...RENDERABLE_MODEL_EXTS].map((ext) => ({ filename: { endsWith: ext, mode: "insensitive" as const } })),
      },
    },
  };
  const count = await prisma.print.count({ where });
  if (!count) return null;
  const seed = createHash("sha256").update(`${userId}:${day}`).digest().readUInt32BE(0);
  const pick = await prisma.print.findFirst({
    where,
    orderBy: { id: "asc" },
    skip: seed % count,
    select: { id: true },
  });
  return pick?.id ?? null;
}

export function getRecentlyAddedList(userId: string): Promise<DashboardModel[]> {
  return fetchRecentlyAdded(userId, RECENTLY_ADDED_LIST_MAX);
}
