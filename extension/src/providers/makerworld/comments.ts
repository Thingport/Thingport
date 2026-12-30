import { COMMENTS_LIMIT, type PageComment, type PageComments } from "../../content/comments";
import { providerCredentialRequest } from "../../shared/providerCredentialRequest";
import { MANIFESTS } from "../index.generated";
import { MAKERWORLD_CLIENT_HEADERS } from "./downloadResolver";
import { loadMakerworldDesignForPage } from "./pageData";

// The most replies MakerWorld gives at once, and how many comments are asked for theirs at a time.
const REPLIES_LIMIT = 50;
const REPLIES_AT_ONCE = 5;
// Short of what the import waits, so a popular model's comments still go in when their replies take too long.
const TIME_LIMIT_MS = 15_000;

type Person = { uid?: string | number; name?: string } | null;
/** A comment, a print profile's rating (the one with a score), or a reply to either. */
type Item = {
  id?: number;
  user?: Person;
  creator?: Person;
  createTime?: string;
  content?: string;
  images?: string[] | null;
  score?: number;
  replyCount?: number;
  /** A comment's first few; a rating comes without. */
  commentReply?: Item[] | null;
};
type Answer = { total?: number; hits?: { comment?: Item | null; ratingItem?: Item | null }[] };

async function ask<T>(path: string, signal: AbortSignal): Promise<T> {
  const res = await providerCredentialRequest(
    "makerworld-extension",
    `${MANIFESTS.makerworld.endpoints.api}/comment-service/${path}`,
    { headers: { Accept: "application/json", ...MAKERWORLD_CLIENT_HEADERS }, signal },
  );
  if (!res.ok) throw new Error(`MakerWorld gave no comments (HTTP ${res.status})`);
  return (await res.json()) as T;
}

/** The model's comments and ratings, by the requests its own page makes for them: one for them all, then one for each
 *  that has more replies than came with it. */
export async function loadMakerworldComments(url: string): Promise<PageComments> {
  const signal = AbortSignal.timeout(TIME_LIMIT_MS);
  const design = (await loadMakerworldDesignForPage(url))?.design;
  if (design?.id == null) throw new Error("No design on the page");
  const { hits, total = 0 } = await ask<Answer>(
    `commentandrating?designId=${design.id}&limit=${COMMENTS_LIMIT}&offset=0&sort=3&type=0&msgId=0&msgType=0`,
    signal,
  );
  if (!Array.isArray(hits)) throw new Error("MakerWorld gave no comments");

  const designer = design.designCreator?.uid;
  const commentOf = (item: Item): PageComment => {
    const by = item.user ?? item.creator;
    const replies = (item.commentReply ?? []).map(commentOf);
    return {
      author: by?.name ?? "",
      date: item.createTime ?? "",
      text: item.content ?? "",
      designer: designer != null && String(by?.uid) === String(designer),
      stars: item.score,
      pictures: item.images ?? [],
      replies,
      repliesLeft: Math.max(0, (item.replyCount ?? 0) - replies.length),
    };
  };
  const items = hits.flatMap(({ comment, ratingItem }) => comment ?? ratingItem ?? []);

  const short = items.filter((item) => (item.replyCount ?? 0) > (item.commentReply?.length ?? 0));
  try {
    for (let i = 0; i < short.length; i += REPLIES_AT_ONCE) {
      await Promise.all(
        short.slice(i, i + REPLIES_AT_ONCE).map(async (item) => {
          const kind = item.score == null ? "comment" : "rating";
          const path = `${kind}/${item.id}/reply?limit=${REPLIES_LIMIT}&after=0&msgCommentReplyId=0`;
          const answer = await ask<{ replies?: Item[]; hits?: Item[] }>(path, signal);
          item.commentReply = answer.replies ?? answer.hits ?? item.commentReply;
        }),
      );
    }
  } catch {
    // Refused one, it would refuse the rest, or the time is up: the comments go in with the replies there are, and say how many aren't.
  }
  return { comments: items.map(commentOf), more: total > hits.length };
}
