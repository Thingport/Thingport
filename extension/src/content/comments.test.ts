import { describe, expect, it } from "vitest";
import { commentsMarkdown, type PageComment } from "./comments";

const comment = (text: string, more: Partial<PageComment> = {}): PageComment => ({
  author: "Ann",
  date: "2026-12-24T14:48:07Z",
  text,
  designer: false,
  replies: [],
  ...more,
});
const markdown = (comments: PageComment[], more = false) =>
  commentsMarkdown(
    { comments, more },
    "https://site.test/model/1?from=recommend#comments",
    new Date("2026-12-30T10:00:00Z"),
  );

describe("a page's comments as Markdown", () => {
  it("says who wrote what and when, replies under their comment", () => {
    const reply = comment("Use 0.2 mm.\nIt fits.\n\n", { author: "Bo", designer: true });
    expect(markdown([comment("Too tight", { stars: 4, replies: [reply], repliesLeft: 2 })])).toBe(
      [
        "# Comments",
        "Saved from <https://site.test/model/1> on 2026-12-30.",
        "---",
        "**Ann** · 2026-12-24 · 4/5",
        "Too tight",
        "> **Bo** (designer) · 2026-12-24\n> \n> Use 0.2 mm.\n> It fits.",
        "_Replies not saved: 2_",
        "",
      ].join("\n\n"),
    );
  });

  it("keeps words as words, and an address as it is", () => {
    const text = markdown([comment("# Hi\n![x](https://a.test/p.png)\n<b>1. *no*\n1. one\n---\nhttps://a.test/a_b#c")]);
    expect(text).toContain(
      "\\# Hi\n!\\[x\\](https://a.test/p.png)\n\\<b>1. \\*no\\*\n1\\. one\n\\---\nhttps://a.test/a_b#c",
    );
  });

  it("links a comment's pictures without showing them, and keeps one that's only a picture", () => {
    const pictures = [
      "https://cdn.test/a_(1).jpg",
      "javascript:alert(1)",
      "https://cdn.test/a\\",
      "https://cdn.test/b.jpg",
    ];
    expect(markdown([comment("", { pictures })])).toContain(
      "**Ann** · 2026-12-24\n\n[Picture 1](<https://cdn.test/a_(1).jpg>) · [Picture 2](<https://cdn.test/b.jpg>)\n",
    );
  });

  it("lets no comment draw a table or a line of its own", () => {
    expect(markdown([comment("a | b\n:--- | :---\n___")])).toContain("a | b\n\\:--- | :---\n\\___");
  });

  it("says where the page has more", () => {
    expect(markdown([comment("Hi")], true)).toContain("The page has more comments than these.");
  });

  it("keeps a rating of stars alone whose replies are missing, to say so", () => {
    expect(markdown([comment("", { stars: 5, repliesLeft: 2 })])).toContain("_Replies not saved: 2_");
  });

  it("leaves out a comment without words, and makes no file of none", () => {
    expect(markdown([comment(" "), comment("Hi")])?.match(/\*\*Ann\*\*/g)).toHaveLength(1);
    expect(markdown([comment("")])).toBeNull();
  });
});
