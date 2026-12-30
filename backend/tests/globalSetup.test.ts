import { afterEach, beforeEach, expect, it, vi } from "vitest";
import setup from "./globalSetup";

const statements = vi.hoisted(() => [] as string[]);

// As the real one does with backend/.env: a variable when it's loaded, and another when a client is made.
vi.mock("@prisma/client", () => {
  process.env.FROM_DOT_ENV_ON_LOAD = "dev";
  return {
    PrismaClient: class {
      constructor() {
        process.env.FROM_DOT_ENV_ON_USE = "dev";
      }
      $executeRawUnsafe = async (statement: string) => statements.push(statement);
      $disconnect = async () => {};
    },
  };
});

const leaked = () => Object.keys(process.env).filter((name) => name.startsWith("FROM_DOT_ENV"));

beforeEach(() => {
  statements.length = 0;
});
afterEach(() => vi.unstubAllEnvs());

it("loads nothing without a DATABASE_URL, so the suite still stops for want of one", async () => {
  vi.stubEnv("DATABASE_URL", undefined);
  vi.stubEnv("TEST_WORKERS", "2");
  expect(await setup()).toBeUndefined();
  expect(leaked()).toEqual([]);
  expect(statements).toEqual([]);
});

it("makes and drops each worker's database, and keeps backend/.env out of the workers", async () => {
  vi.stubEnv("DATABASE_URL", "postgresql://test:test@localhost:1/suite");
  vi.stubEnv("TEST_WORKERS", "2");
  const drop = await setup();
  expect(statements.filter((statement) => statement.startsWith("CREATE"))).toEqual([
    'CREATE DATABASE "suite_w1" TEMPLATE "suite"',
    'CREATE DATABASE "suite_w2" TEMPLATE "suite"',
  ]);
  expect(leaked()).toEqual([]);
  statements.length = 0;
  await drop!();
  expect(statements).toHaveLength(2);
  expect(leaked()).toEqual([]);
});
