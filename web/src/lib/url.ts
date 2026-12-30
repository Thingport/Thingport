import { isEnglish, LANGUAGE } from "./languages.mjs";

/** Prefixes the base path to a site-internal route like `docs/install/`. */
export function url(route = ""): string {
  const base = import.meta.env.BASE_URL.replace(/\/?$/, "/");
  return base + route.replace(/^\//, "");
}

/** A date as this site's language writes it. */
export const formatDate = (date: Date) =>
  date.toLocaleDateString(isEnglish ? "en-GB" : LANGUAGE.tag, {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
