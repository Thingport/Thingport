import { COMMENTS_LIMIT, COMMENTS_TIME_LIMIT_MS, type PageComment, type PageComments } from "../../content/comments";
import { graphql } from "./adaptSite";
import { mediaUrl } from "./content";
import { parsePrintablesModelUrl } from "./urls.generated";

// The most Printables gives at once, whatever is asked.
const PAGE_SIZE = 20;
const SAID = "text created author { id publicUsername } images { filePath }";
const COMMENTS_QUERY = `query ($id: ID!, $limit: Int, $offset: Int) { print(id: $id) { user { id } comments(limit: $limit, offset: $offset) { ${SAID} replies { ${SAID} } } } }`;

/** A picture as a browser shows it: Printables sends the uploaded file itself as a download. */
const pictureUrl = (image: unknown) =>
  mediaUrl(image)?.replace(/([^/]+)\.(\w+)$/, (_file, name, type) => `thumbs/inside/1600x1200/${type}/${name}.webp`);

type Comment = {
  text?: string | null;
  created?: string | null;
  author?: { id?: string; publicUsername?: string | null } | null;
  images?: unknown[] | null;
  replies?: Comment[] | null;
};
type Answer = { user?: { id?: string } | null; comments?: Comment[] | null } | null;

/** The model's comments, every reply among them, a page at a time as its own page loads them. */
export async function loadPrintablesComments(url: string): Promise<PageComments> {
  const id = parsePrintablesModelUrl(url)?.modelId;
  if (!id) throw new Error("Not a Printables model");
  const signal = AbortSignal.timeout(COMMENTS_TIME_LIMIT_MS);
  const comments: PageComment[] = [];
  for (;;) {
    const variables = { id, limit: PAGE_SIZE, offset: comments.length };
    const answer = await graphql(COMMENTS_QUERY, variables, signal).catch((err: unknown) =>
      comments.length ? null : Promise.reject(err),
    );
    const print = answer?.print as Answer | undefined;
    if (!Array.isArray(print?.comments)) {
      // A later page that fails, or the time being up, leaves the ones before it.
      if (comments.length) return { comments, more: true };
      throw new Error("Printables gave no comments");
    }
    const commentOf = ({ text, created, author, images, replies }: Comment): PageComment => ({
      author: author?.publicUsername ?? "",
      date: created ?? "",
      text: text ?? "",
      designer: author?.id != null && author.id === print.user?.id,
      pictures: (images ?? []).flatMap((image) => pictureUrl(image) ?? []),
      replies: (replies ?? []).map(commentOf),
    });
    comments.push(...print.comments.map(commentOf));
    const more = comments.length > COMMENTS_LIMIT;
    if (more || print.comments.length < PAGE_SIZE) return { comments: comments.slice(0, COMMENTS_LIMIT), more };
  }
}
