import { PrismaClient } from "@prisma/client";
import { databaseOf, testWorkers, workerDatabase } from "./workers";

/** A copy of the migrated test database for each worker, dropped after the run. */
export default async function setup(): Promise<(() => Promise<void>) | undefined> {
  const url = process.env.DATABASE_URL;
  const workers = testWorkers();
  // Without a DATABASE_URL, tests/setup.ts says what to do.
  if (!url || workers === 1) return undefined;
  const source = databaseOf(url);
  const copies = Array.from({ length: workers }, (_, index) => workerDatabase(source, index + 1));
  const run = async (statements: string[]) => {
    const client = new PrismaClient({ datasources: { db: { url } } });
    try {
      for (const statement of statements) await client.$executeRawUnsafe(statement);
    } finally {
      await client.$disconnect();
    }
  };
  const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;
  const drops = copies.map((name) => `DROP DATABASE IF EXISTS ${quoted(name)} WITH (FORCE)`);
  await run([...drops, ...copies.map((name) => `CREATE DATABASE ${quoted(name)} TEMPLATE ${quoted(source)}`)]);
  return () => run(drops);
}
