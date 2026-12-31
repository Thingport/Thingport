import { describe, expect, it, vi } from "vitest";

vi.mock("node:dns/promises", () => ({
  default: {
    resolve4: async () => ["93.184.216.34"],
    resolve6: async () => {
      throw new Error("no AAAA");
    },
  },
}));

import { makerworldDesignGuides, makerworldMetaFromDesign } from "../src/providers/makerworld/pageData";
import { openImportResponse } from "../src/services/importService";

describe("makerworldDesignGuides", () => {
  it("extracts design_guide, design_other and design_bom, deduplicates URLs, and maps size 0 to null", () => {
    const guides = makerworldDesignGuides({
      designExtension: {
        design_guide: [
          { name: "Assembly.pdf", url: "https://makerworld.bblmw.com/a.pdf", size: 0 },
          { name: "Duplicate.pdf", url: "https://makerworld.bblmw.com/a.pdf", size: 123 },
          { name: "Missing URL.pdf", url: "   " },
        ],
        design_other: [{ name: "", url: "https://makerworld.bblmw.com/path/manual.pdf?dl=1", size: 4096 }],
        design_bom: [{ name: "BOM.pdf", url: "https://makerworld.bblmw.com/bom.pdf" }],
      },
    });

    expect(guides).toEqual([
      { name: "Assembly.pdf", url: "https://makerworld.bblmw.com/a.pdf", size: null, folder: null },
      { name: "manual.pdf", url: "https://makerworld.bblmw.com/path/manual.pdf?dl=1", size: 4096, folder: null },
      { name: "BOM.pdf", url: "https://makerworld.bblmw.com/bom.pdf", size: null, folder: null },
    ]);
  });

  it("sets meta.siteFilesOffered only when attached files are present", () => {
    expect(makerworldMetaFromDesign({ title: "Plain", designExtension: {} }).siteFilesOffered).toBeUndefined();
    expect(
      makerworldMetaFromDesign({
        title: "With guide",
        designExtension: {
          design_guide: [{ name: "Guide.pdf", url: "https://makerworld.bblmw.com/g.pdf", size: 0 }],
        },
      }).siteFilesOffered,
    ).toEqual([{ name: "Guide.pdf", url: "https://makerworld.bblmw.com/g.pdf", size: null, folder: null }]);
  });
});

describe("makerworldMetaFromExtension: attached design guides", () => {
  it("drops non-bblmw.com guide URLs from client-supplied makerworld_design", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const opened = await openImportResponse("https://makerworld.com/en/models/42-example", {
        url: "https://makerworld.com/en/models/42-example",
        resolved_download_url: "https://makerworld.bblmw.com/model/42.3mf",
        resolved_instance_id: "100",
        makerworld_design: {
          id: 42,
          title: "Example",
          designExtension: {
            model_files: [],
            design_guide: [
              { name: "Safe.pdf", url: "https://makerworld.bblmw.com/safe.pdf", size: 0 },
              { name: "Evil.pdf", url: "https://evil.example/ssrf.pdf", size: 0 },
              { name: "Http.pdf", url: "http://makerworld.bblmw.com/plain.pdf", size: 0 },
            ],
          },
        },
      });
      expect(opened.meta.siteFilesOffered).toEqual([
        { name: "Safe.pdf", url: "https://makerworld.bblmw.com/safe.pdf", size: null, folder: null },
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
