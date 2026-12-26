import { prisma } from "../db";

// The pages duplicates were imported from before they were merged into another model (modelMergeService.ts): each is a
// link of the kept model, under the id an import knows the page by, so importing it again finds that model instead of
// making the duplicate once more. The kept model's files stay its own source's: nothing is fetched for such a page.

/** `PrintSiteLink.addedBy` of such a link. */
export const MERGED_SOURCE = "merge";

/** The user's models that a duplicate imported from one of these pages was merged into, by the page's id. */
export async function mergedSourcePrints(
  userId: string,
  provider: string,
  externalIds: string[],
): Promise<Map<string, string>> {
  if (!externalIds.length) return new Map();
  const links = await prisma.printSiteLink.findMany({
    where: { provider, externalId: { in: externalIds }, addedBy: MERGED_SOURCE, print: { userId } },
    select: { externalId: true, printId: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return new Map(links.toReversed().map((link) => [link.externalId, link.printId]));
}
