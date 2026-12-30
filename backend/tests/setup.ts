import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import { beginTest, endTest } from "./harness/lifecycle";
import { databaseOf, testWorkers, withDatabase, workerDatabase } from "./workers";

// backend/.env is the dev instance's: its database, its storage folder and its FlareSolverr. config.ts loads it, but
// never over a variable already set, so the suite sets its own first. The database has to be given, as CI does: the
// suite registers accounts and deletes rows. An empty FLARESOLVERR_URL counts as set, so .env's stays out.
if (!process.env.DATABASE_URL) {
  throw new Error(
    "Set DATABASE_URL to a test database (see docs/DEVELOPMENT.md): the one in backend/.env is the dev instance's.",
  );
}
let storage = process.env.FILE_STORAGE || join(os.tmpdir(), "thingport-test-storage");
if (testWorkers() > 1) {
  const id = Number(process.env.VITEST_POOL_ID);
  process.env.DATABASE_URL = withDatabase(
    process.env.DATABASE_URL,
    workerDatabase(databaseOf(process.env.DATABASE_URL), id),
  );
  // Beside each other, on one disk: files are moved from the temp folder into storage.
  const temp = join(storage, `w${id}`, "tmp");
  storage = join(storage, `w${id}`, "storage");
  fs.mkdirSync(temp, { recursive: true });
  process.env.TMPDIR = fs.realpathSync(temp);
}
fs.mkdirSync(storage, { recursive: true });
// By its real path: services compare the real paths of what they move, and macOS's temp folders are behind links.
process.env.FILE_STORAGE = fs.realpathSync(storage);
process.env.FLARESOLVERR_URL ??= "";

// Each test's storage faults and pauses (tests/harness): none unless it asks for them, and one it asked for and never
// met fails it. A file's own afterEach runs before this one, so it mustn't wait on an operation its test paused.
beforeEach(beginTest);
afterEach(endTest);

// Tests mock global.fetch; send browserFetch through it too, read at call time so each test's mock applies.
vi.mock("../src/utils/browserFetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/utils/browserFetch")>()),
  browserFetch: (
    url: string,
    {
      method,
      body,
      headers,
      signal,
      redirect,
    }: {
      method?: string;
      body?: string | FormData;
      headers?: Record<string, string>;
      signal?: AbortSignal;
      redirect?: RequestRedirect;
    },
  ) => fetch(url, { method, body, headers, signal, redirect }),
}));
