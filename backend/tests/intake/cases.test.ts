import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app";
import { STORAGE } from "../../src/config";
import { prisma } from "../../src/db";
import { CASES } from "./cases";
import { filesOf } from "./files";
import { runCases } from "./runCases";
import { linesOf, modelsOf, register } from "./ways";

vi.mock("node:dns/promises", () => ({
  default: {
    resolve4: async () => ["93.184.216.34"],
    resolve6: async () => {
      throw new Error("no AAAA");
    },
  },
}));

const app = createApp();

// Every other cell; the rest are in casesMore.test.ts.
runCases(CASES.filter((_, index) => index % 2 === 0));

describe("how an outcome reads", () => {
  it("marks a file the disk doesn't hold, and a prepared file the model doesn't point at", async () => {
    const account = await register(app, "outcome-marks");
    const req = request(app)
      .post("/api/upload")
      .set({ Authorization: `Bearer ${account.session}` })
      .field("mode", "multiplate");
    for (const file of await filesOf({ "Frog.stl": null, "Tower.gcode": null }, "outcome-marks")) {
      req.attach("files", file.bytes, { filename: file.path });
    }
    const id = (await req).body.prints[0].id as string;
    expect(linesOf({ models: await modelsOf(account.id) })).toEqual(["Frog: P Frog.stl, PP Tower.gcode"]);

    const print = await prisma.print.update({
      where: { id },
      data: { preparedFile: { disconnect: true } },
      include: { plates: true },
    });
    fs.rmSync(path.join(STORAGE, print.plates[0].storagePath));
    expect(linesOf({ models: await modelsOf(account.id) })).toEqual(["Frog: P Frog.stl (missing), pp Tower.gcode"]);
  });
});
