import React from "react";
import { useTranslation } from "react-i18next";
import {
  ApiTokenLimitError,
  apiTokensApi,
  type ApiToken,
  type ApiTokenCatalog,
  type NewApiToken,
} from "../../../api/apiTokens";
import { UnauthorizedError } from "../../../api/client";
import { grabApi, type GrabConnection } from "../../../api/grab";
import { useToast } from "../../../components/ToastProvider";

export type ConnectedApps = {
  tokens: ApiToken[];
  browsers: GrabConnection[];
  catalog: ApiTokenCatalog;
};

/** Everything that signs in to Thingport as this user: their API tokens and the browsers with Thingport Grab. */
export function useConnectedApps(onUnauthorized?: () => void) {
  const { t } = useTranslation("app");
  const toast = useToast();
  const [apps, setApps] = React.useState<ConnectedApps | null>(null);
  const [failed, setFailed] = React.useState(false);
  // Kept here rather than with the token's details: those can go, by picking another token or closing the dialog, while
  // the replacement is on its way, and the old token is dead by then.
  const [replaced, setReplaced] = React.useState<NewApiToken | null>(null);
  const changes = React.useRef(0);

  /** Reads it all, keeping what's shown until the answer is in. */
  const load = React.useCallback(() => {
    setFailed(false);
    const before = changes.current;
    Promise.all([apiTokensApi.list(), grabApi.list()])
      // A list asked for before a change may lack it, so the one with the change stays.
      .then(([{ tokens, ...catalog }, browsers]) =>
        setApps((current) => (current && changes.current !== before ? current : { tokens, browsers, catalog })),
      )
      .catch((err) => {
        if (err instanceof UnauthorizedError) onUnauthorized?.();
        else setFailed(true);
      });
  }, [onUnauthorized]);
  React.useEffect(load, [load]);

  /** Runs a change, saying so if it fails. Whether it went through. */
  const attempt = React.useCallback(
    async (change: () => Promise<void>): Promise<boolean> => {
      try {
        await change();
        return true;
      } catch (err) {
        if (err instanceof UnauthorizedError) onUnauthorized?.();
        else {
          const key = err instanceof ApiTokenLimitError ? "limit" : "failed";
          toast({ message: t(`profile.connectedApps.${key}`), severity: "error" });
        }
        return false;
      }
    },
    [onUnauthorized, t, toast],
  );

  const setTokens = React.useCallback((change: (tokens: ApiToken[]) => ApiToken[]) => {
    changes.current += 1;
    setApps((current) => current && { ...current, tokens: change(current.tokens) });
  }, []);
  const setBrowsers = React.useCallback((change: (browsers: GrabConnection[]) => GrabConnection[]) => {
    changes.current += 1;
    setApps((current) => current && { ...current, browsers: change(current.browsers) });
  }, []);
  /** Puts a token the server answered with in the list: in its place, or first if it's new. */
  const putToken = React.useCallback(
    (token: ApiToken) =>
      setTokens((tokens) =>
        tokens.some((other) => other.id === token.id)
          ? tokens.map((other) => (other.id === token.id ? token : other))
          : [token, ...tokens],
      ),
    [setTokens],
  );

  return { apps, failed, load, attempt, putToken, setTokens, setBrowsers, replaced, setReplaced };
}

export type ConnectedAppsState = ReturnType<typeof useConnectedApps>;
