import rss from "@astrojs/rss";
import type { APIContext } from "astro";
import { getCollection } from "astro:content";
import { isTranslated, LANGUAGE } from "../lib/languages.mjs";
import { SITE_NAME } from "../lib/site.mjs";
import { translator } from "../lib/translations.mjs";
import { url } from "../lib/url";
import { isVisiblePost } from "../lib/posts.mjs";

export async function GET(context: APIContext) {
  const posts = (await getCollection("blog", isVisiblePost)).sort(
    (a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf(),
  );
  const translate = translator();
  return rss({
    title: translate(`${SITE_NAME} blog`),
    description: translate("Release notes, guides and news from the Thingport project."),
    site: new URL(url(), context.site),
    items: posts.map((post) => {
      const say = isTranslated(`blog/${post.id}/`) ? translate : (text: string) => text;
      return {
        title: say(post.data.title),
        description: say(post.data.description),
        pubDate: post.data.pubDate,
        categories: post.data.tags.map(say),
        link: url(`blog/${post.id}/`),
      };
    }),
    customData: `<language>${LANGUAGE.tag}</language>`,
  });
}
