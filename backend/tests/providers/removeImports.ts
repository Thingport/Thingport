import { prisma } from "../../src/db";
import { withModels } from "../../src/modelFiles/lane";

/** Deletes the models `userId` imported from `sourceProvider`, in a turn of their lanes: an import's first thumbnails
 *  are saved after it has answered, and a delete outside the lane can deadlock with one. */
export async function removeImports(userId: string, sourceProvider: string): Promise<void> {
  const prints = await prisma.print.findMany({ where: { userId, sourceProvider }, select: { id: true } });
  const ids = prints.map((print) => print.id);
  if (ids.length) await withModels(ids, "test-clean-up", () => prisma.print.deleteMany({ where: { id: { in: ids } } }));
}
