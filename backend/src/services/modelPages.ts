import type { Prisma, Print } from "@prisma/client";

// The two pages a model can stand for. Its source is the main one: its badge, licence, credit and "Fetch missing
// details" go by it. Its files came from one page, which stays the same when its owner makes another the main source
// (mainSourceService.ts): their repair, print profiles and "is this page imported" go by that one. Types are all this
// imports: providers use it, and anything that reaches their registry from here would be a cycle.

/** `PrintSiteLink.addedBy` of the page a model's files came from, once another is its main source
 *  (mainSourceService.ts); the link is dated by the model's import. */
export const FILES_SOURCE = "source";

export type ModelPage = { provider: string; externalId: string };

export type PageColumns = Pick<Print, "sourceProvider" | "sourceExternalId" | "filesProvider" | "filesExternalId">;

export const PAGE_SELECT = {
  sourceProvider: true,
  sourceExternalId: true,
  filesProvider: true,
  filesExternalId: true,
} as const;

/** The page a model's files came from: its source, unless that was changed since. Null for an upload. */
export function filesPageOf(print: PageColumns): ModelPage | null {
  const [provider, externalId] = print.filesProvider
    ? [print.filesProvider, print.filesExternalId]
    : [print.sourceProvider, print.sourceExternalId];
  return provider && externalId ? { provider, externalId } : null;
}

/** Its source, then the page its files came from where that's another. */
export function modelPagesOf(print: PageColumns): ModelPage[] {
  const { sourceProvider: provider, sourceExternalId: externalId } = print;
  const files = filesPageOf(print);
  const main = provider && externalId ? [{ provider, externalId }] : [];
  return files && !main.some((page) => samePage(page, files)) ? [...main, files] : main;
}

export const samePage = (a: ModelPage, b: ModelPage): boolean =>
  a.provider === b.provider && a.externalId === b.externalId;

const ids = (externalId: string | string[]) => (Array.isArray(externalId) ? { in: externalId } : externalId);

/** Models whose files came from this page, or one of these. */
export function filesFrom(provider: string, externalId: string | string[]): Prisma.PrintWhereInput {
  return {
    OR: [
      { filesProvider: provider, filesExternalId: ids(externalId) },
      { filesProvider: null, sourceProvider: provider, sourceExternalId: ids(externalId) },
    ],
  };
}

/** Models that stand for any of these pages, as their source or as where their files came from. */
export function standsFor(pages: ModelPage[]): Prisma.PrintWhereInput {
  return {
    OR: pages.flatMap(({ provider, externalId }) => [
      { sourceProvider: provider, sourceExternalId: externalId },
      { filesProvider: provider, filesExternalId: externalId },
    ]),
  };
}
