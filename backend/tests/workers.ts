// Test files run one at a time on DATABASE_URL's own database, unless TEST_WORKERS asks for more at once: each worker then
// has a copy of that database, a storage folder and a temp folder of its own, as files change rows and look through
// folders the whole instance shares. More need more memory and a server that can create databases.

export function testWorkers(): number {
  const asked = Number(process.env.TEST_WORKERS || 1);
  if (!Number.isInteger(asked) || asked < 1) throw new Error("TEST_WORKERS must be a whole number, 1 or more");
  return asked;
}

/** The name of worker `id`'s copy of the database `name`; Postgres cuts one over 63 bytes. */
export const workerDatabase = (name: string, id: number): string => `${name.slice(0, 55)}_w${id}`;

export function databaseOf(url: string): string {
  return decodeURIComponent(new URL(url).pathname.slice(1));
}

export function withDatabase(url: string, name: string): string {
  const next = new URL(url);
  next.pathname = `/${encodeURIComponent(name)}`;
  return next.toString();
}
