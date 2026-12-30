/** What a function that only looks up words needs of `t`, whichever namespaces the caller's own is of. */
export type Translate = {
  (key: string): string;
  (key: string, options: Record<string, unknown>): string;
};
