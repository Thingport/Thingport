import type { Print } from "../../api/prints";

/** The site the model's licence is that of: the one it was read from. One not read, or read as none stated, is that of
 *  the page its files came from, until its owner takes that of another page made its main source. */
export function licenseSiteOf(print: Pick<Print, "license" | "files_provider" | "source_provider">): string | null {
  const read = print.license?.source === "provider" ? print.license.provider : null;
  return read ?? print.files_provider ?? print.source_provider ?? null;
}
