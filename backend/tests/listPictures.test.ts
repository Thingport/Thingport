import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { STORAGE } from "../src/config";
import { prisma } from "../src/db";
import { toModelSummaries, MODEL_SUMMARY_SELECT } from "../src/services/dashboardService";
import {
  assetTarget,
  galleryImageFile,
  legacyAssetPath,
  plateRenderFile,
  plateThumbFile,
  type AssetFile,
} from "../src/services/modelAssets";
import { listPrints } from "../src/services/printQuery";

const stamp = Date.now();
const home = `list-pictures-${stamp}/Images`;
let userId: string;
let plateId: string;
let images: string[];

function put(file: string, changedAt: number): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "picture");
  fs.utimesSync(file, changedAt, changedAt);
  return file;
}
const own = (file: AssetFile, changedAt: number) => put(assetTarget(home, file), changedAt);

/** Every look at a file in storage that stopped the server while `work` ran. */
async function looksDuring(work: () => Promise<unknown>): Promise<string[]> {
  const spies = [vi.spyOn(fs, "statSync"), vi.spyOn(fs, "existsSync")];
  try {
    await work();
    return spies.flatMap((spy) => spy.mock.calls.map(([file]) => String(file))).filter((f) => f.startsWith(STORAGE));
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

beforeAll(async () => {
  const user = await prisma.user.create({
    data: { displayName: "List pictures", email: `list-pictures-${stamp}@example.com` },
  });
  userId = user.id;
  const print = await prisma.print.create({
    data: {
      userId,
      name: "Pictured",
      nameNormalized: "pictured",
      assetsPath: home,
      plates: {
        create: {
          position: 0,
          filename: "part.stl",
          mime: "model/stl",
          storagePath: `list-pictures-${stamp}/part.stl`,
        },
      },
      previewImages: { create: [0, 1, 2].map((position) => ({ position })) },
    },
    include: { plates: true, previewImages: { orderBy: { position: "asc" } } },
  });
  plateId = print.plates[0].id;
  images = print.previewImages.map((image) => image.id);
  own(plateThumbFile(plateId), 1000);
  own(plateRenderFile(plateId), 2000);
  own(galleryImageFile(images[0]), 3000);
  // Not moved in beside the model yet, and gone.
  put(legacyAssetPath(galleryImageFile(images[1])), 4000);
});

afterAll(async () => {
  await prisma.user.delete({ where: { id: userId } });
  fs.rmSync(path.join(STORAGE, path.dirname(home)), { recursive: true, force: true });
  fs.rmSync(legacyAssetPath(galleryImageFile(images[1])), { force: true });
});

describe("a list's pictures", () => {
  it("are looked for without stopping the server, wherever they are", async () => {
    let page: Awaited<ReturnType<typeof listPrints>> | undefined;
    const looks = await looksDuring(async () => {
      page = await listPrints(userId, {}, { limit: 24 });
    });
    expect(looks).toEqual([]);
    const [model] = page!.prints;
    expect(model.plates[0]).toMatchObject({
      thumb_url: `/plate/${plateId}/thumb.jpg?v=1000000`,
      render_url: `/plate/${plateId}/render.png?v=2000000`,
      preview_glb_url: null,
      own_colors: false,
    });
    expect(model.preview_images.map((image) => image.url)).toEqual([
      `/preview-image/${images[0]}/file.jpg?v=3000000`,
      `/preview-image/${images[1]}/file.jpg?v=4000000`,
    ]);
    expect(model.thumb_url).toBe(`/preview-image/${images[0]}/thumb.jpg?v=3000000`);
  });

  it("are looked for the same way on the dashboard", async () => {
    const prints = await prisma.print.findMany({ where: { userId }, select: MODEL_SUMMARY_SELECT });
    const looks = await looksDuring(async () => {
      expect(await toModelSummaries(prints)).toMatchObject([
        {
          thumbUrl: `/preview-image/${images[0]}/thumb.jpg?v=3000000`,
          photoUrl: `/preview-image/${images[0]}/thumb.jpg?v=3000000`,
          renderUrl: `/plate/${plateId}/render.png?v=2000000`,
        },
      ]);
    });
    expect(looks).toEqual([]);
  });
});
