// What a visitor picked on the site, the theme and the language. In cookies rather than localStorage, which each
// language's subdomain has its own of. No imports, as the components' scripts take this to the browser.

/** The language picked in the header's menu, or kept by closing the offer of another one. */
export const LANGUAGE_KEY = "thingport-language";

/** @param {string} key @returns {string | undefined} */
export function preference(key) {
  try {
    return document.cookie.match(new RegExp(`(?:^|; )${key}=([\\w-]+)`))?.[1];
  } catch {
    return undefined; // cookies blocked
  }
}

/** @param {string} key @param {string | null} value null forgets it */
export function setPreference(key, value) {
  const domain = location.hostname.endsWith("thingport.net") ? "; domain=thingport.net" : "";
  const secure = location.protocol === "https:" ? "; secure" : "";
  const age = value === null ? 0 : 365 * 24 * 60 * 60;
  try {
    document.cookie = `${key}=${value ?? ""}; path=/; max-age=${age}; samesite=lax${domain}${secure}`;
  } catch {
    /* cookies blocked: the choice just won't persist */
  }
}
