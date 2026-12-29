// What a failed step of the guided collection import means for the run: a CAPTCHA pauses it, what every later model
// would meet too stops it, and anything else is about that one model, which is set aside while the run carries on.

import { ApiError, ImportTaskError } from "../../background/api";
import { backgroundText } from "../../background/localize";
import { MAKERWORLD_DOWNLOAD_LIMIT_REPLY, MAKERWORLD_PRINT_ONLY_REPLY } from "../../shared/messages";
import { MANIFESTS } from "../index.generated";

/** The model's page couldn't do its part of the step. */
export class PageStepError extends Error {}

export type StepFailure = { kind: "captcha" | "stop" | "printOnly" | "model"; message: string };

const { session, downloadLimit, printOnly } = MANIFESTS.makerworld.errorCodes;
// The instance's own code for a provider an admin turned off (its providerSettingsService.ts).
const PROVIDER_DISABLED = "provider_disabled";
const STOP_CODES = new Set<string>([session, downloadLimit, PROVIDER_DISABLED]);
// The instance answering a call itself with one of these found something wrong with the model or its file. Any other
// error status is about the connection, a proxy in between or the instance.
const MODEL_STATUSES = new Set([400, 404, 413, 415, 422]);

/** The page's CAPTCHA reply (MAKERWORLD_CAPTCHA_REPLY) and the instance's both say so, in English. */
const isCaptchaMessage = (message: string) => /captcha/i.test(message);

function stopsRun(err: unknown): boolean {
  if (err instanceof PageStepError) return false;
  // No answer from the instance at all, or none it can be asked for: no later model would get one either.
  if (!(err instanceof ApiError)) return true;
  if ((err.code && STOP_CODES.has(err.code)) || err.status === 401 || err.status === 429) return true;
  // The import ran and failed, whatever its status: a 500 there is that model's.
  return !(err instanceof ImportTaskError) && !MODEL_STATUSES.has(err.status);
}

export async function readStepFailure(err: unknown): Promise<StepFailure> {
  const message = err instanceof Error ? err.message : String(err);
  if (isCaptchaMessage(message)) return { kind: "captcha", message };
  if (message === MAKERWORLD_DOWNLOAD_LIMIT_REPLY) {
    return { kind: "stop", message: await backgroundText("makerworldDownloadLimit") };
  }
  if (message === MAKERWORLD_PRINT_ONLY_REPLY || (err instanceof ApiError && err.code === printOnly)) {
    return { kind: "printOnly", message };
  }
  return { kind: stopsRun(err) ? "stop" : "model", message };
}
