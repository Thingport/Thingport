import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { onBadgeRound } from "./badgeRound";

let page: {
  visibilityState: string;
  addEventListener: (type: string, run: () => void) => void;
  removeEventListener: () => void;
};
let changed: () => void;
const stops: (() => void)[] = [];
const listen = () => {
  const heard = vi.fn<(visible: boolean) => void>();
  stops.push(onBadgeRound(heard));
  return heard;
};
const show = (state: "visible" | "hidden") => {
  page.visibilityState = state;
  changed();
};

beforeEach(() => {
  vi.useFakeTimers();
  page = {
    visibilityState: "visible",
    addEventListener: (_type, run) => (changed = run),
    removeEventListener: () => (changed = () => undefined),
  };
  vi.stubGlobal("document", page);
});
afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("calls everyone at the same moment, twice a minute", () => {
  const first = listen();
  vi.advanceTimersByTime(10_000);
  const second = listen();
  vi.advanceTimersByTime(20_000);
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(1);
});

it("goes on once a minute in a hidden tab, and at once when it's back", () => {
  const heard = listen();
  show("hidden");
  vi.advanceTimersByTime(120_000);
  expect(heard.mock.calls).toEqual([[false], [false]]);
  show("visible");
  expect(heard).toHaveBeenLastCalledWith(true);
  vi.advanceTimersByTime(29_000);
  expect(heard).toHaveBeenCalledTimes(3);
});

it("stops with its last listener", () => {
  listen();
  stops.splice(0).forEach((stop) => stop());
  expect(vi.getTimerCount()).toBe(0);
});
