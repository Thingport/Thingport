import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Logger } from "../logger";
import {
  httpError,
  noSecretError,
  readableNetworkError,
  retryDelayFor,
  waitToRetry,
  type ProviderSettings,
} from "./aiProviderClient";

// Decision models (TypeSafe's Jev and those on OpenRouter): asked to pick one of a list of options, they answer with
// how likely each is instead of writing text. Both services take the same questions at different addresses.

/** The most options Jev and Gemini take in one question. */
export const MAX_DECISION_OPTIONS = 255;

const PICK = "pick";
const FITS = "fits";

/** OpenRouter's API is under /api/v1, also behind a proxy that keeps its path; anything else is TypeSafe's. */
function onOpenRouter(baseUrl: string): boolean {
  return baseUrl.endsWith("/api/v1");
}

export function decisionUrl(baseUrl: string): string {
  return `${baseUrl}/${onOpenRouter(baseUrl) ? "decisions" : "systemone"}`;
}

/** Where the service lists its models: OpenRouter's list has every kind unless asked for these. */
export function decisionModelsUrl(baseUrl: string): string {
  return `${baseUrl}/models${onOpenRouter(baseUrl) ? "?output_modalities=decisions" : ""}`;
}

const probability = z.number().finite().min(0).max(1);
const answerSchema = z.object({
  answers: z.object({
    [PICK]: z.object({
      type: z.literal("choice"),
      choice: z.string(),
      confidence: probability.optional(),
      probabilities: z.record(z.string(), probability).optional(),
    }),
    [FITS]: z.object({ type: z.literal("noul"), noul: probability }),
  }),
});

function refused(body: unknown): boolean {
  const answers = (body as { answers?: Record<string, { type?: unknown } | null> } | null)?.answers;
  return Boolean(answers && Object.values(answers).some((answer) => answer?.type === "refusal"));
}

export type Decision = {
  settings: ProviderSettings;
  /** What is being decided about. */
  state: string;
  /** A JPEG in base64; the services take none with a side under 280 px. */
  image: string | null;
  /** Which option to pick. */
  pick: string;
  /** Whether any option fits at all: a pick always names one. Asked on its own, so the options are listed in it. */
  fits: string;
  options: string[];
  attempts?: number;
  log: Logger;
};

/** The option picked and how sure the model is of it, or null when none fits. */
export async function askDecision(decision: Decision): Promise<{ option: string | null; confidence: number }> {
  const { settings, state, image, pick, fits, options, attempts = 3, log } = decision;
  if (options.length > MAX_DECISION_OPTIONS)
    throw new Error(`A decision model takes up to ${MAX_DECISION_OPTIONS} categories, and there are ${options.length}`);
  const url = decisionUrl(settings.baseUrl!);
  // A picture is named in the state by a reference, which mustn't occur in the text by accident.
  const reference = randomUUID();
  const body = JSON.stringify({
    model: settings.model,
    state: image ? [state, reference] : state,
    ...(image ? { assets: { [reference]: { type: "image", format: "jpg", data_base64: image } } } : {}),
    questions: {
      [PICK]: {
        type: "choice",
        instructions: pick,
        // Without a description, an option is read by its name.
        criteria: Object.fromEntries(options.map((option) => [option, null])),
      },
      [FITS]: { type: "noul", instructions: [fits, ...options].join("\n") },
    },
  });
  const headers = {
    "content-type": "application/json",
    ...(settings.apiKey ? { authorization: `Bearer ${settings.apiKey}` } : {}),
    // TypeSafe turns pictures down without it, as they're still an early feature there.
    ...(image && !onOpenRouter(settings.baseUrl!) ? { "TypeSafe-Danger-Zone-Images": "true" } : {}),
  };
  for (let attempt = 0; ; attempt++) {
    const last = attempt >= attempts - 1;
    const started = Date.now();
    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body,
        signal: AbortSignal.timeout(settings.timeoutMs),
      });
      if (!response.ok) {
        const problem = await response.text();
        if (last || (response.status !== 429 && response.status < 500))
          throw httpError(response.status, problem, settings.apiKey);
        const delay = retryDelayFor(response, attempt);
        log.warn("provider request failed, retrying", {
          status: response.status,
          attempt: attempt + 1,
          attempts,
          delay_ms: delay,
        });
        await waitToRetry(delay);
        continue;
      }
      const json: unknown = await response.json().catch((error: unknown) => {
        if (error instanceof SyntaxError) return undefined;
        throw error;
      });
      if (refused(json)) throw new Error("The AI model declined to answer");
      const parsed = answerSchema.safeParse(json);
      const picked = parsed.success ? parsed.data.answers[PICK] : undefined;
      const confidence = picked?.confidence ?? picked?.probabilities?.[picked.choice];
      if (!parsed.success || !picked || confidence === undefined || !options.includes(picked.choice)) {
        log.warn("provider answer unusable", { ms: Date.now() - started, answer: JSON.stringify(json)?.slice(0, 300) });
        throw new Error("AI provider returned an answer that is not a decision");
      }
      const fit = parsed.data.answers[FITS].noul;
      log.debug("provider answered", { ms: Date.now() - started, category: picked.choice, confidence, fit });
      return { option: fit >= 0.5 ? picked.choice : null, confidence };
    } catch (error) {
      const timedOut = error instanceof Error && error.name === "TimeoutError";
      const readable = timedOut
        ? new Error(`The AI provider did not answer within ${Math.round(settings.timeoutMs / 1000)} s`)
        : readableNetworkError(error, { timeoutMs: settings.timeoutMs });
      if (last || !(timedOut || error instanceof TypeError)) throw noSecretError(readable);
      log.warn("provider unreachable, retrying", { error: noSecretError(readable), attempt: attempt + 1, attempts });
      await waitToRetry(attempt === 0 ? 1000 : 3000);
    }
  }
}
