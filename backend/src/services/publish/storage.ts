// Sending a file to a site's S3 storage at the address the site signs for it (Redpah, Cults3D).

import { fetchPublic } from "../../utils/remoteRequest";
import { PublishFailure, type PublishRun } from "./types";

const UPLOAD_TIMEOUT_MS = 10 * 60_000;
// By its shared name, its region's, or the bucket's own.
const STORAGE_HOST = /^(?:[a-z0-9-]+\.)?s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/;

/** Posts the file with the form the site signed, or puts it at the address where it gave no form. */
export async function sendToStorage(
  run: PublishRun,
  site: string,
  to: { url: string; fields: [name: string, value: string][] | null },
  file: { name: string; blob: Blob },
): Promise<void> {
  if (!URL.canParse(to.url)) throw new PublishFailure("site-refused", `${site} gave no upload address`);
  const url = new URL(to.url);
  if (url.protocol !== "https:" || url.port || url.username || !STORAGE_HOST.test(url.hostname)) {
    throw new PublishFailure("site-refused", `${site} gave storage Thingport won't send files to`);
  }
  let body: FormData | Blob = file.blob;
  if (to.fields) {
    body = new FormData();
    for (const [name, value] of to.fields) body.append(name, value);
    // Last, as a storage form's policy has it.
    body.append("file", file.blob, file.name);
  }
  if (run.cancelled()) throw new PublishFailure("cancelled");
  // Connected only to an address it resolved and checked: a name that resolves onto the instance's network is refused.
  const sent = await fetchPublic(url.href, {
    method: to.fields ? "POST" : "PUT",
    body,
    redirect: "error",
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  }).catch(() => null);
  await sent?.body?.cancel().catch(() => undefined);
  if (!sent?.ok) throw new PublishFailure("upload-failed", sent ? `HTTP ${sent.status}` : null, true);
}
