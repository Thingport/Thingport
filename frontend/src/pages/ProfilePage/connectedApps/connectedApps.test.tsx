import i18next from "i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { ThemeProvider } from "@mui/material/styles";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiToken } from "../../../api/apiTokens";
import type { GrabConnection } from "../../../api/grab";
import en from "../../../i18n/locales/en.json";
import { buildTheme } from "../../../theme";
import { ConnectedAppsRow } from "./ConnectedAppsSection";
import { TOKEN_PRESETS } from "./newTokenPresets";
import { summarizeApps, tokenState } from "./tokenStatus";
import type { ConnectedApps } from "./useConnectedApps";

const NOW = Date.UTC(2027, 0, 2, 12);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (offset: number) => new Date(NOW + offset).toISOString();

const token = (fields: Partial<ApiToken> = {}): ApiToken => ({
  id: "t1",
  name: "Homarr",
  kind: "dashboard",
  hint: "m0Te",
  created_at: at(-30 * DAY),
  last_used_at: null,
  expires_at: null,
  expired: false,
  mcp_tools: [],
  rest_scopes: ["search"],
  ...fields,
});
const browser = (fields: Partial<GrabConnection> = {}): GrabConnection => ({
  id: "b1",
  name: "Chrome on macOS",
  connected_at: at(-30 * DAY),
  last_used_at: null,
  ...fields,
});

const i18n = i18next.createInstance();
await i18n.init({
  lng: "en",
  defaultNS: "app",
  ns: ["app", "common"],
  resources: { en: { app: en.app, common: en.common } },
  interpolation: { escapeValue: false },
});

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("tokenState", () => {
  it("points a token out in its last week, and once it's over", () => {
    expect(tokenState(token())).toBe("ok");
    expect(tokenState(token({ expires_at: at(8 * DAY) }))).toBe("ok");
    expect(tokenState(token({ expires_at: at(7 * DAY) }))).toBe("expiring");
    expect(tokenState(token({ expires_at: at(-1) }))).toBe("expired");
  });

  it("takes the server's word over this device's clock", () => {
    expect(tokenState(token({ expires_at: at(DAY), expired: true }))).toBe("expired");
  });
});

describe("summarizeApps", () => {
  it("counts what works, and finds the latest use and the first to expire", () => {
    const tokens = [
      token({ last_used_at: at(-5 * DAY), expires_at: at(3 * DAY) }),
      token({ id: "t2", expires_at: at(2 * DAY) }),
      token({ id: "t3", expires_at: at(-DAY), expired: true }),
    ];
    expect(summarizeApps(tokens, [browser({ last_used_at: at(-HOUR) })])).toEqual({
      active: 2,
      browsers: 1,
      lastUsed: at(-HOUR),
      expiring: 2,
      nextExpiry: at(2 * DAY),
    });
  });
});

describe("the presets", () => {
  it("never allow chats or everything else, and only the assistant's turns MCP on", () => {
    for (const [kind, preset] of Object.entries(TOKEN_PRESETS)) {
      expect(preset.scopes).not.toContain("chats");
      expect(preset.scopes).not.toContain("other");
      expect(preset.mcp).toBe(kind === "assistant");
    }
  });
});

describe("the profile row", () => {
  const row = (tokens: ApiToken[] | null, browsers: GrabConnection[] = [], failed = false) => {
    const catalog: ConnectedApps["catalog"] = {
      available_rest_scopes: [],
      available_mcp_tools: [],
      mcp_access: "write",
    };
    const none = () => undefined;
    return renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <ThemeProvider theme={buildTheme("light")}>
          <ConnectedAppsRow
            apps={tokens && { tokens, browsers, catalog }}
            failed={failed}
            onRetry={none}
            onManage={none}
            onNewToken={none}
          />
        </ThemeProvider>
      </I18nextProvider>,
    )
      .replace(/<style[^>]*>.*?<\/style>/gs, "")
      .replace(/<[^>]+>/g, " ")
      .replaceAll("&#x27;", "'")
      .replace(/\s+/g, " ")
      .trim();
  };

  it("offers a first token to someone with nothing connected", () => {
    expect(row([])).toBe(
      "Tokens and connected apps Let other apps, scripts and AI assistants use your library. New token",
    );
  });

  it("sums up tokens and browsers, and warns of one about to expire", () => {
    const tokens = [token({ last_used_at: at(-60_000) }), token({ id: "t2", expires_at: at(3 * DAY) })];
    expect(row(tokens, [browser()])).toBe(
      "Tokens and connected apps 1 expires in 3 days 2 active API tokens · 1 browser with Thingport Grab · " +
        "last used 1 minute ago Manage",
    );
  });

  it("doesn't count an expired token or warn of it, nor mention tokens to someone with only Grab", () => {
    expect(row([token({ expires_at: at(-DAY), expired: true })])).toBe(
      "Tokens and connected apps 0 active API tokens Manage",
    );
    expect(row([], [browser()])).toBe("Tokens and connected apps 1 browser with Thingport Grab Manage");
  });

  it("offers to try again when it couldn't load", () => {
    expect(row(null, [], true)).toBe("Tokens and connected apps Couldn't load your tokens and connected apps. Retry");
  });
});
