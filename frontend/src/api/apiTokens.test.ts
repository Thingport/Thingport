import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiTokenLimitError, apiTokensApi } from "./apiTokens";

const answer = (status: number) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ detail: "No" }), { status })),
  );

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("apiTokensApi", () => {
  it("tells having too many tokens from any other failure, and from an expired one that can't be replaced", async () => {
    answer(409);
    await expect(apiTokensApi.create({ name: "Homarr", kind: "dashboard" })).rejects.toBeInstanceOf(ApiTokenLimitError);
    await expect(apiTokensApi.replace("t1")).rejects.not.toBeInstanceOf(ApiTokenLimitError);
    answer(500);
    await expect(apiTokensApi.create({ name: "Homarr", kind: "dashboard" })).rejects.not.toBeInstanceOf(
      ApiTokenLimitError,
    );
  });
});
