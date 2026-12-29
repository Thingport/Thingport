// Links to a publish run's files, for a site that takes files only by their address and fetches them itself (Cults3D).
// They're on the instance's Public URL, hold a key made for the run, and open only the files and pictures it sends,
// only while it's going: once it's done, failed or stopped, they're gone. routes/publishFiles.ts serves them.

import crypto from "node:crypto";
import { prisma } from "../../db";
import { classifyHost } from "../../federation/addresses";
import { HttpError } from "../../utils/fileUtils";
import { getPublicUrl } from "../settingsService";
import type { FileToPublish } from "./files";
import type { PublishInput, PublishRun } from "./types";

type LinkState = { linkKey?: string };

/** The instance's Public URL where a site on the internet can open it: set, and not an address on this machine or a
 *  local network. Null otherwise. Whether something in between (a firewall, a sign-in proxy) stops it shows only once
 *  the site tries. */
export async function publicUrlForSites(): Promise<string | null> {
  const url = await getPublicUrl();
  if (!url) return null;
  const { kind } = await classifyHost(new URL(url).hostname).catch(() => ({ kind: "never" as const }));
  return kind === "public" ? url : null;
}

/** Makes the run's links, their key kept in its state: saved by the caller before a site is given one. `name` ends the
 *  address, as the site names the file by it. */
export function linksFor(run: Pick<PublishRun, "jobId" | "state">, publicUrl: string) {
  const state = run.state as LinkState;
  const key = (state.linkKey ??= crypto.randomBytes(32).toString("base64url"));
  return (kind: FileToPublish["kind"], id: string, name: string) =>
    `${publicUrl}/api/publish-files/${run.jobId}/${key}/${kind}/${id}/${encodeURIComponent(name)}`;
}

/** The file an address names. Throws the same 404 for a wrong key, a file the run doesn't send, and a run that's over. */
export async function fileOfOpenRun(at: {
  jobId: string;
  key: string;
  kind: string;
  id: string;
}): Promise<FileToPublish> {
  const notFound = () => new HttpError(404, "Not found");
  const job = await prisma.publishJob.findFirst({
    where: { id: at.jobId, status: { in: ["queued", "running", "reviewing"] } },
    select: { printId: true, state: true, input: true },
  });
  const key = (job?.state as LinkState | null)?.linkKey;
  if (!job || !key) throw notFound();
  const [given, own] = [at.key, key].map((value) => crypto.createHash("sha256").update(value).digest());
  if (!crypto.timingSafeEqual(given, own)) throw notFound();
  const input = job.input as unknown as PublishInput;
  if (at.kind === "picture" && input.pictures.includes(at.id))
    return { printId: job.printId, kind: "picture", id: at.id };
  const file = input.files.find((f) => f.kind === at.kind && f.id === at.id);
  if (!file) throw notFound();
  return { printId: job.printId, kind: file.kind, id: file.id };
}
