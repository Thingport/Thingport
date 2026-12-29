import { Router } from "express";
import { fileOfOpenRun } from "../services/publish/links";
import { findToPublish, pictureToPublish } from "../services/publish/files";
import { asyncHandler } from "../utils/asyncHandler";
import { attachmentDisposition } from "../utils/fileUtils";
import { sendStored } from "../utils/sendStored";

// A publish run's files for a site that fetches them itself (Cults3D), /api/publish-files/<run>/<key>/<kind>/<id>/<name>,
// for anyone with the address: the run's own files and pictures, and only while it's going (services/publish/links.ts).
// Read-only, and mounted before the routers that ask for a sign-in.

const router = Router();

router.get(
  "/:jobId/:key/:kind/:id/:filename",
  asyncHandler(async (req, res) => {
    const { jobId, key, kind, id } = req.params;
    const source = await fileOfOpenRun({ jobId, key, kind, id });
    const headers = () => {
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("Content-Disposition", attachmentDisposition(req.params.filename));
    };
    if (source.kind === "picture") {
      const { bytes, type } = await pictureToPublish(source.printId, source.id);
      headers();
      res.type(type).send(bytes);
      return;
    }
    const filePath = await findToPublish(source);
    await sendStored(res, {
      filePath,
      site: "publish.file",
      stillNames: async () => (await findToPublish(source)) === filePath,
      headers: () => {
        headers();
        res.type("application/octet-stream");
      },
    });
  }),
);

export default router;
