import { beforeEach, describe, expect, it, vi } from "vitest";

const send = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => null);
const apiCall = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({ account: "maker" }));
vi.mock("../../shared/messages", async (original) => ({ ...(await original<object>()), send }));
vi.mock("../../background/api", () => ({ apiCall, requireConfig: vi.fn() }));

const { captureMyminifactoryAccount } = await import("./account");
const { myminifactoryHandlers } = await import("./background");

const save = () =>
  myminifactoryHandlers.SAVE_MYMINIFACTORY_SIGN_IN!({ code: "code-12345678", state: "thingport.abc" }, {
    tab: { id: 7 },
  } as chrome.runtime.MessageSender);
const opened = (name: string) =>
  vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ name } as PerformanceEntry]);

describe("Thingport's sign-in with the user's own MyMiniFactory app", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("document", { querySelector: () => null });
  });

  it("hands on the code MyMiniFactory sent the browser back with", () => {
    opened("https://www.myminifactory.com/?code=code-12345678&state=thingport.abc");
    captureMyminifactoryAccount();
    expect(send).toHaveBeenCalledWith("SAVE_MYMINIFACTORY_SIGN_IN", {
      code: "code-12345678",
      state: "thingport.abc",
    });
  });

  it("leaves any other sign-in's code alone", () => {
    for (const address of [
      "https://www.myminifactory.com/?code=code-12345678&state=someone-else",
      "https://www.myminifactory.com/?code=code-12345678",
      "https://www.myminifactory.com/object/3d-print-coin-42",
    ]) {
      opened(address);
      captureMyminifactoryAccount();
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("closes the tab once it's saved, unless the user has gone on", async () => {
    const remove = vi.fn<(id: number) => Promise<void>>(async () => undefined);
    let url = "https://www.myminifactory.com/?code=code-12345678&state=thingport.abc";
    vi.stubGlobal("chrome", { tabs: { get: async () => ({ url }), remove } });
    expect(await save()).toEqual({ account: "maker" });
    expect(apiCall).toHaveBeenCalledWith("PATCH", "/providers/myminifactory/connection/publish", {
      code: "code-12345678",
      state: "thingport.abc",
    });
    expect(remove).toHaveBeenCalledWith(7);
    remove.mockClear();
    url = "https://www.myminifactory.com/search/?query=coin";
    await save();
    expect(remove).not.toHaveBeenCalled();
  });
});
