import { backgroundText } from "./localize";

/** The instance's own message for an error it answered, and its code for why where it gives one. Thingport's backend
 *  gives every error a `detail`, so null means something in front of it answered instead: a reverse proxy, or the web
 *  server that ships with it. */
async function thingportError(res: Response): Promise<{ detail: string; code?: string } | null> {
  try {
    const body = (await res.json()) as { detail?: unknown; code?: unknown } | null;
    if (typeof body?.detail !== "string" || !body.detail.trim()) return null;
    return { detail: body.detail, ...(typeof body.code === "string" ? { code: body.code } : {}) };
  } catch {
    return null;
  }
}

export async function thingportDetail(res: Response): Promise<string | null> {
  return (await thingportError(res))?.detail ?? null;
}

/** What an error answered by something in front of the instance means, by its status. */
export function proxyErrorText(status: number): Promise<string> {
  if (status === 413) return backgroundText("proxyTooLarge");
  if (status === 502 || status === 503) return backgroundText("proxyNoAnswer", { status });
  if (status === 504) return backgroundText("proxyTimedOut");
  return backgroundText("proxyRefused", { status });
}

/** The instance's message for an error response, or, where something in front of it answered, what that means. */
export async function instanceErrorText(res: Response): Promise<string> {
  return (await instanceError(res)).text;
}

/** That message, with the instance's code for the error where it gave one. */
export async function instanceError(res: Response): Promise<{ text: string; code?: string }> {
  const own = await thingportError(res);
  return own ? { text: own.detail, code: own.code } : { text: await proxyErrorText(res.status) };
}
