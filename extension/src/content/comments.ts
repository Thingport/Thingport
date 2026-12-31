// A model page's comments, as the import keeps them beside the model: one Markdown file, comments.md.

export type PageComment = {
  author: string;
  /** ISO 8601, as the site gives it. */
  date: string;
  text: string;
  /** By the model's own designer. */
  designer: boolean;
  /** A rating's, out of 5. */
  stars?: number;
  /** Where the site has its pictures. */
  pictures?: string[];
  replies: PageComment[];
  /** Replies the site has that didn't come with the comment. */
  repliesLeft?: number;
};

/** `more`: the page has comments past these. */
export type PageComments = { comments: PageComment[]; more: boolean };

/** How many of a model's comments are kept, replies not counted. */
export const COMMENTS_LIMIT = 100;

/** How long a site is asked for them: short of what the import waits, so nothing is asked once it has gone on. */
export const COMMENTS_TIME_LIMIT_MS = 15_000;

/** Anyone's words, kept as words: nothing in them makes a picture, a link with another name, a heading or a list. */
function plain(text: string): string {
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) =>
      line
        .trim()
        .replace(/[\\`*[\]<]/g, "\\$&")
        .replace(/^[#>=+~|:_-]/, "\\$&")
        .replace(/^(\d+)([.)])/, "$1\\$2"),
    )
    .join("\n");
}

/** Links, not pictures: they're the site's to serve, and only when one is opened. */
function pictureLinks(pictures: string[] = []): string {
  return pictures
    .filter((url) => /^https:\/\/[^\s<>\\]+$/.test(url))
    .map((url, i) => `[Picture ${i + 1}](<${url}>)`)
    .join(" · ");
}

function commentMarkdown(comment: PageComment): string {
  const { author, date, text, designer, stars, pictures, replies, repliesLeft } = comment;
  const head = [`**${plain(author)}**${designer ? " (designer)" : ""}`, date.slice(0, 10), stars ? `${stars}/5` : ""];
  const parts = [head.filter(Boolean).join(" · "), plain(text), pictureLinks(pictures)];
  for (const reply of replies) parts.push(commentMarkdown(reply).replace(/^/gm, "> "));
  if (repliesLeft) parts.push(`_Replies not saved: ${repliesLeft}_`);
  return parts.filter(Boolean).join("\n\n");
}

/** Null where there's nothing to keep: stars alone say nothing. */
export function commentsMarkdown({ comments, more }: PageComments, pageUrl: string, savedAt: Date): string | null {
  const said = comments.filter(
    ({ text, pictures, replies, repliesLeft }) => text.trim() || pictures?.length || replies.length || repliesLeft,
  );
  if (!said.length) return null;
  const intro = `Saved from <${pageUrl.split(/[?#]/)[0]}> on ${savedAt.toISOString().slice(0, 10)}.`;
  return [
    "# Comments",
    more ? `${intro} The page has more comments than these.` : intro,
    ...said.map((comment) => `---\n\n${commentMarkdown(comment)}`),
    "",
  ].join("\n\n");
}
