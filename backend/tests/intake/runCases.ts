import fs from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app";
import { prisma } from "../../src/db";
import { setThingiverseAccessToken } from "../../src/providers/thingiverse/token";
import { getLicenseFiles, setLicenseFiles, setSocialSettings } from "../../src/services/settingsService";
import { installFetch, type FetchHandler, type FetchStub } from "../providers/support";
import { type Case, caseName, treeOf } from "./cases";
import { linesOf, runWay, THINGIVERSE_TOKEN } from "./ways";

// Every cell of the cases table (cases.ts), run through its way in: the outcome it pins is all of what the way in made,
// so a change to how files become models fails exactly the cells it changes. See docs/STORAGE_DEVELOPMENT.md. The cells
// are shared out over cases.test.ts and casesMore.test.ts, so that two workers can run them at once.

/** Runs `cells`, in the test file that calls it. */
export function runCases(cells: Case[]): void {
  const app = createApp();
  let handler: FetchHandler = () => undefined;
  let stub: FetchStub;
  // INTAKE_RECORD=<file> writes what every cell made to <file> instead of checking it: how a pull request that changes
  // cells reads their new outcomes, to look over before they go in the table.
  const recording = process.env.INTAKE_RECORD;
  const recorded: Record<string, string[]> = {};
  let licenseFiles: boolean;

  beforeAll(async () => {
    await setThingiverseAccessToken(THINGIVERSE_TOKEN);
    await setSocialSettings({ enabled: true });
    // Instance-wide: on, as it is by default, so a model with a licence has its LICENSE.txt whatever ran before.
    licenseFiles = await getLicenseFiles();
    await setLicenseFiles(true);
    stub = installFetch((call) => handler(call));
  });

  afterEach(() => {
    handler = () => undefined;
  });

  afterAll(async () => {
    stub.restore();
    await setThingiverseAccessToken(null);
    await setSocialSettings({ enabled: false });
    await setLicenseFiles(licenseFiles);
    await prisma.setting.deleteMany({ where: { key: { in: ["consume_mode", "consume_user_id"] } } });
    if (!recording) return;
    // With what the other test file wrote there.
    const others = fs.existsSync(recording) ? JSON.parse(fs.readFileSync(recording, "utf8")) : {};
    fs.writeFileSync(recording, `${JSON.stringify({ ...others, ...recorded }, null, 2)}\n`);
  });

  describe("how each way in turns files into models", () => {
    it.each(cells.map((cell) => [caseName(cell), cell] as const))("%s", async (_name, cell) => {
      const outcome = linesOf(
        await runWay(
          {
            app,
            serve: (next) => {
              const previous = handler;
              handler = async (call) => (await next(call)) ?? previous(call);
            },
          },
          cell.way,
          treeOf(cell),
          caseName(cell),
        ),
      );
      if (recording) recorded[caseName(cell)] = outcome;
      // oxlint-disable-next-line vitest/no-conditional-expect -- a recording run writes outcomes down instead
      else expect(outcome).toEqual(cell.today);
    });
  });
}
