import type { SlotState } from "../api/providers";
import { describe, expect, it } from "vitest";
import { firstSide, screenForStatus, waitEnded } from "./AppAccountDialog";

describe("screenForStatus", () => {
  it("shows the account once its status says it's connected, or setting the app up once it says it isn't", () => {
    expect(screenForStatus("app", true)).toBe("done");
    expect(screenForStatus("done", false)).toBe("app");
  });

  it("leaves a sign-in started in the dialog going", () => {
    expect(screenForStatus("allow", true)).toBe("allow");
    expect(screenForStatus("allow", false)).toBe("allow");
  });
});

describe("waitEnded", () => {
  it("tells a sign-in answered from one left unanswered past its time, though an older one is still connected", () => {
    expect(waitEnded({ status: "connected", account: "maker", pending: false, timedOut: false })).toBe("answered");
    expect(waitEnded({ status: "connected", account: "maker", pending: false, timedOut: true })).toBe("timedOut");
    expect(waitEnded({ status: "disconnected", account: null, pending: false, timedOut: true })).toBe("timedOut");
    // Answered, then turned down by Thingiverse before the dialog looked: the account shows it.
    expect(waitEnded({ status: "expired", account: "maker", pending: false, timedOut: false })).toBe("answered");
  });

  it("isn't over while it waits, or before anything is connected", () => {
    expect(waitEnded({ status: "connected", account: "maker", pending: true, timedOut: false })).toBeNull();
    expect(waitEnded({ status: "disconnected", account: null, pending: false, timedOut: false })).toBeNull();
    expect(waitEnded(undefined)).toBeNull();
  });
});

describe("firstSide", () => {
  const slot = (status: SlotState["status"]) => ({ status, account: null }) as SlotState;

  it("opens on publishing, whether nothing or everything is connected", () => {
    expect(firstSide(slot("disconnected"), slot("disconnected"))).toBe("publish");
    expect(firstSide(slot("connected"), slot("connected"))).toBe("publish");
    expect(firstSide(undefined, undefined)).toBe("publish");
  });

  it("opens on the imports' sign-in once it's the one that needs connecting", () => {
    expect(firstSide(slot("connected"), slot("disconnected"))).toBe("imports");
    expect(firstSide(slot("disconnected"), slot("expired"))).toBe("imports");
  });
});
