import { defineMiddleware } from "astro:middleware";
import { isEnglish, isTranslated, LANGUAGE, routeOf } from "./lib/languages.mjs";
import { lookupIn, translatePage } from "./lib/translate.mjs";
import { translationsOf } from "./lib/translations.mjs";

// Read again for each page in dev, so a translation shows on reload.
const read = () => lookupIn(translationsOf(LANGUAGE.code));
const built = isEnglish || import.meta.env.DEV ? undefined : read();

/** Translates each page as it's made (lib/translate.mjs). English pages go out as they are. */
export const onRequest = defineMiddleware(async (context, next) => {
  const response = await next();
  if (isEnglish || !response.headers.get("content-type")?.startsWith("text/html")) return response;
  const content = isTranslated(routeOf(context.url.pathname, import.meta.env.BASE_URL));
  const html = translatePage(await response.text(), built ?? read(), { content });
  return new Response(html, { status: response.status, headers: response.headers });
});
