// Each user's own MyMiniFactory sign-in, which publishing needs: its upload API takes no API key, only a user signed in
// through an app. Thingport sends the user to allow an app of their own, by its Client ID, and MyMiniFactory sends the
// browser to the app's redirect address, myminifactory.com itself, with a code in it. Thingport Grab lifts it from
// there, or the user pastes that address, and Thingport trades it, with the app's secret, for a token that lasts an
// hour and another that renews it.
import crypto from "node:crypto";
import { z } from "zod";
import { asRecord, asText } from "../../services/trendingModel";
import { HttpError } from "../../utils/fileUtils";
import { parseBody } from "../../utils/validate";
import { readConnection, rejectConnectionHolding, replaceConnection, writeConnection } from "../connections";
import { browserCredentialRequest, credentialRequest } from "../credentialRequest";
import type { ConnectionSlot } from "../types";
import manifest from "./manifest.generated";
import {
  MYMINIFACTORY_CALLBACK_URL,
  MYMINIFACTORY_STATE_PREFIX,
  myminifactoryAuthorizeUrl,
  myminifactorySignInFrom,
} from "./urls.generated";

const ID = manifest.id;
const SLOT = "publish";
const TOKENS_URL = "https://auth.myminifactory.com/v1/oauth/tokens";
const TIMEOUT_MS = 30_000;
/** How long a started sign-in waits for MyMiniFactory's answer. */
const PENDING_MS = 30 * 60_000;
/** A token this near its end is renewed before it's used. */
const RENEW_BEFORE_MS = 10 * 60_000;
const CLIENT_ID = /^[\w.-]{3,200}$/;
const CHANGED = "Your MyMiniFactory sign-in changed meanwhile, in another tab or window. Try again.";

type App = { clientId: string; clientSecret: string };
type User = { token: string; account: string | null };
type Tokens = { token: string; refreshToken: string | null; expiresAt: Date };
/** `pending`: a sign-in started and not answered yet, which a code has to answer. */
type Secret = Partial<App> & {
  token?: string | null;
  refreshToken?: string | null;
  pending?: (App & { state: string; at: number }) | null;
};

const schema = z.object({
  /** Starts a sign-in with the user's own app: answers the page to allow it at. */
  client_id: z.string().max(300).optional(),
  client_secret: z.string().max(500).optional(),
  /** The whole address MyMiniFactory sent the browser to; null forgets the sign-in. */
  token: z.string().max(4000).nullable().optional(),
  /** What Grab lifted from that address: the code and the sign-in it answers. */
  code: z.string().max(600).optional(),
  state: z.string().max(200).optional(),
  verify: z.boolean().optional(),
});

/** Its sign-in service turned down a code, a refresh token or the app itself. */
class SignInRefused extends Error {}

/** Trades a code or a refresh token for new tokens, as the user's app. */
async function tokensFor(app: App, grant: Record<string, string>): Promise<Tokens> {
  const res = await credentialRequest("myminifactory-auth", TOKENS_URL, {
    method: "POST",
    headers: {
      Accept: "application/json",
      Authorization: `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString("base64")}`,
    },
    body: new URLSearchParams(grant),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const answer = asRecord(await res.json().catch(() => null));
  const token = asText(answer?.access_token);
  if (res.ok && token) {
    const seconds = Number(answer?.expires_in);
    return {
      token,
      refreshToken: asText(answer?.refresh_token) || null,
      expiresAt: new Date(Date.now() + (seconds > 0 ? seconds : 3600) * 1000),
    };
  }
  if (res.status === 400 || res.status === 401 || res.status === 403) throw new SignInRefused();
  throw new Error(`MyMiniFactory's sign-in service answered HTTP ${res.status}`);
}

/** Whose account a token is. */
async function usernameOf(token: string): Promise<string> {
  const res = await browserCredentialRequest("myminifactory-api", `${manifest.site}/api/v2/user`, {
    headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
    timeoutMs: TIMEOUT_MS,
  });
  const username = asText(asRecord(await res.json().catch(() => null))?.username);
  if (res.status === 401) throw new SignInRefused();
  if (!res.ok || !username) throw new Error(`MyMiniFactory's API answered HTTP ${res.status}`);
  return username;
}

async function start(userId: string, clientId: string, clientSecret: string): Promise<{ authorize_url: string }> {
  if (!CLIENT_ID.test(clientId) || !clientSecret) {
    throw new HttpError(
      422,
      "Copy both the Client key and the Client secret from the email MyMiniFactory sent you about your app.",
    );
  }
  const state = `${MYMINIFACTORY_STATE_PREFIX}${crypto.randomBytes(16).toString("hex")}`;
  // Added to the sign-in as it is when written, so one saved or forgotten meanwhile isn't undone.
  for (let attempt = 0; attempt < 3; attempt++) {
    const stored = await readConnection<Secret>(userId, ID, SLOT);
    // A sign-in that works stays in use until the new one is answered.
    const secret: Secret = { ...stored?.secret, pending: { state, clientId, clientSecret, at: Date.now() } };
    if (await replaceConnection<Secret>(userId, ID, { secret }, stored, SLOT)) {
      return { authorize_url: myminifactoryAuthorizeUrl(clientId, state) };
    }
  }
  throw new HttpError(409, CHANGED);
}

/** Keeps the sign-in a code is traded for, once MyMiniFactory says whose it is: only for the sign-in this user started
 *  here, so nobody else's account can be slipped in, and only while it's as it was then. */
async function finish(userId: string, signIn: { code: string; state: string }) {
  const connection = await readConnection<Secret>(userId, ID, SLOT);
  const pending = connection?.secret?.pending;
  if (!pending || pending.state !== signIn.state || Date.now() - pending.at >= PENDING_MS) {
    throw new HttpError(
      422,
      "This MyMiniFactory sign-in wasn't started in Thingport, or too long ago. Start it again.",
    );
  }
  let tokens: Tokens;
  let username: string;
  try {
    tokens = await tokensFor(pending, {
      grant_type: "authorization_code",
      code: signIn.code,
      redirect_uri: MYMINIFACTORY_CALLBACK_URL,
    });
    username = await usernameOf(tokens.token);
  } catch (err) {
    if (err instanceof SignInRefused) {
      throw new HttpError(
        422,
        "MyMiniFactory didn't accept this sign-in. Check your app's Client secret, then allow it again.",
      );
    }
    throw new HttpError(503, "Couldn't reach MyMiniFactory to finish this sign-in. Start it again in a moment.");
  }
  const { clientId, clientSecret } = pending;
  const { token, refreshToken, expiresAt } = tokens;
  const kept = await replaceConnection<Secret>(
    userId,
    ID,
    {
      secret: { token, refreshToken, clientId, clientSecret, pending: null },
      expiresAt,
      rejectedAt: null,
      accountName: username,
    },
    connection,
    SLOT,
  );
  if (!kept) throw new HttpError(409, CHANGED);
  return { configured: true, account: username };
}

/** Marks the token MyMiniFactory turned down, while it's still the one stored. */
export async function rejectMyminifactoryUserToken(userId: string, token: string): Promise<void> {
  await rejectConnectionHolding(userId, ID, SLOT, "token", token);
}

/** Whether the user's sign-in is there and not turned down, without renewing it. */
export async function hasMyminifactoryUser(userId: string): Promise<boolean> {
  const connection = await readConnection<Secret>(userId, ID, SLOT);
  return Boolean(connection?.secret?.token && !connection.rejectedAt);
}

/** Its new tokens in the place of the ones they came from, whatever sign-in was started meanwhile. */
async function keepRenewed(userId: string, used: string, tokens: Tokens): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const stored = await readConnection<Secret>(userId, ID, SLOT);
    if (stored?.secret?.token !== used) return;
    const secret: Secret = {
      ...stored.secret,
      token: tokens.token,
      refreshToken: tokens.refreshToken ?? stored.secret.refreshToken,
    };
    if (await replaceConnection<Secret>(userId, ID, { secret, expiresAt: tokens.expiresAt }, stored, SLOT)) return;
  }
}

// One renewal at a time per user: MyMiniFactory may end a refresh token once it's used.
const renewing = new Map<string, Promise<User | null>>();

/** The user's token and whose account it is, renewed first where it's out or nearly. Null without one that works;
 *  throws where MyMiniFactory can't be asked to renew it. */
export async function myminifactoryUser(userId: string): Promise<User | null> {
  const connection = await readConnection<Secret>(userId, ID, SLOT);
  const secret = connection?.secret;
  if (!secret?.token || connection?.rejectedAt) return null;
  const used = secret.token;
  if (connection?.expiresAt && connection.expiresAt.getTime() - Date.now() > RENEW_BEFORE_MS) {
    return { token: used, account: connection.accountName };
  }
  let running = renewing.get(userId);
  if (!running) {
    running = (async () => {
      // Read again: one renewed since this was read has ended its refresh token.
      const now = await readConnection<Secret>(userId, ID, SLOT);
      const account = now?.accountName ?? null;
      if (now?.secret?.token && now.secret.token !== used) {
        return now.rejectedAt ? null : { token: now.secret.token, account };
      }
      const { refreshToken, clientId, clientSecret } = now?.secret ?? {};
      if (!refreshToken || !clientId || !clientSecret) {
        await rejectMyminifactoryUserToken(userId, used);
        return null;
      }
      try {
        const grant = { grant_type: "refresh_token", refresh_token: refreshToken };
        const tokens = await tokensFor({ clientId, clientSecret }, grant);
        await keepRenewed(userId, used, tokens);
        return { token: tokens.token, account };
      } catch (err) {
        if (!(err instanceof SignInRefused)) throw err;
        await rejectMyminifactoryUserToken(userId, used);
        return null;
      }
    })().finally(() => renewing.delete(userId));
    renewing.set(userId, running);
  }
  return running;
}

export const myminifactoryAccountConnection: ConnectionSlot = {
  async status(userId) {
    const connection = await readConnection<Secret>(userId, ID, SLOT);
    const started = connection?.secret?.pending;
    // The app's sign-in dialog waits on it for Grab's answer, and tells one left unanswered from one answered.
    const pending = Boolean(started && Date.now() - started.at < PENDING_MS);
    const timedOut = Boolean(started) && !pending;
    if (!connection?.secret?.token) return { status: "disconnected", account: null, pending, timedOut };
    const status = connection.rejectedAt ? "expired" : "connected";
    return { status, account: connection.accountName, pending, timedOut };
  },
  async save(userId, raw) {
    const body = parseBody(schema, raw);
    if (body.client_id !== undefined) {
      return start(userId, body.client_id.trim(), (body.client_secret ?? "").trim());
    }
    if (body.code !== undefined) return finish(userId, { code: body.code, state: body.state ?? "" });
    if (body.token) {
      const signIn = myminifactorySignInFrom(body.token);
      if (!signIn) {
        throw new HttpError(
          422,
          "There's no MyMiniFactory sign-in in that: paste the whole address of the page MyMiniFactory sent you to.",
        );
      }
      return finish(userId, signIn);
    }
    await writeConnection<Secret>(userId, ID, { secret: null, expiresAt: null, rejectedAt: null }, SLOT);
    return { configured: false };
  },
};
