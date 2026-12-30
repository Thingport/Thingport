import { prisma } from "../db";

// The pages a model answers for though its files came from another: those duplicates were imported from before they were
// merged into it (modelMergeService.ts), each a link of the kept model under the id an import knows the page by, and
// the main source its owner gave it since (mainSourceService.ts). Importing such a page again finds that model instead
// of making it once more, and fetches nothing: the model's files stay its own page's.

/** `PrintSiteLink.addedBy` of a merged duplicate's page. */
export const MERGED_SOURCE = "merge";

/** The user's models that answer for one of these pages without its files, by the page's id. */
export async function mergedSourcePrints(
  userId: string,
  provider: string,
  externalIds: string[],
): Promise<Map<string, string>> {
  if (!externalIds.length) return new Map();
  const [mains, links] = await Promise.all([
    prisma.print.findMany({
      where: { userId, sourceProvider: provider, sourceExternalId: { in: externalIds }, filesProvider: { not: null } },
      select: { id: true, sourceExternalId: true },
    }),
    prisma.printSiteLink.findMany({
      where: { provider, externalId: { in: externalIds }, addedBy: MERGED_SOURCE, print: { userId } },
      select: { externalId: true, printId: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
  ]);
  return new Map([
    ...links.toReversed().map((link) => [link.externalId, link.printId] as const),
    ...mains.map((print) => [print.sourceExternalId!, print.id] as const),
  ]);
}
