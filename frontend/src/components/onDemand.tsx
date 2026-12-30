import React from "react";
import { useTranslation } from "react-i18next";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import { keyframes } from "@mui/material/styles";
import { reloadForNewVersion } from "../utils/pageReload";
import { ListRowSkeletons } from "./ListSkeleton";

/** The code of something loaded on demand didn't arrive: no connection, or an update replaced the file. */
class LoadError extends Error {}

const appear = keyframes`from { opacity: 0 } to { opacity: 1 }`;

/** A page's place while its code loads. It shows only once that takes a moment, so a quick load doesn't flash. */
function PageSkeleton() {
  return (
    <Box
      aria-busy
      sx={{
        pt: 1,
        animation: `${appear} 200ms ease-out 250ms both`,
        "@media (prefers-reduced-motion: reduce)": { animationDuration: "1ms" },
      }}
    >
      <ListRowSkeletons count={8} twoLines />
    </Box>
  );
}

function LoadFailed() {
  const { t } = useTranslation("app");
  return (
    <Alert
      severity="error"
      sx={{ m: 1 }}
      action={
        <Button color="inherit" size="small" onClick={() => window.location.reload()}>
          {t("shell.reload")}
        </Button>
      }
    >
      {t("shell.loadFailed")}
    </Alert>
  );
}

type BoundaryProps = { autoReload: boolean; waiting: React.ReactNode; children: React.ReactNode };

class LoadBoundary extends React.Component<BoundaryProps, { error: unknown; gaveUp: boolean }> {
  state = { error: null as unknown, gaveUp: false };
  mounted = false;

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  componentDidMount() {
    this.mounted = true;
  }

  componentDidCatch(error: unknown) {
    if (!(error instanceof LoadError)) return;
    const reloading = this.props.autoReload ? reloadForNewVersion(() => this.mounted) : Promise.resolve(false);
    void reloading.then((reloaded) => {
      if (!reloaded && this.mounted) this.setState({ gaveUp: true });
    });
  }

  componentWillUnmount() {
    this.mounted = false;
  }

  render() {
    const { error, gaveUp } = this.state;
    if (!error) return this.props.children;
    // Only what failed to load is answered here: a mistake in the page itself goes on up, as without this.
    if (!(error instanceof LoadError)) throw error;
    return gaveUp ? <LoadFailed /> : this.props.waiting;
  }
}

type Options = {
  /** Shown while it loads. A page's skeleton unless given. */
  fallback?: React.ReactNode;
  /** Whether the app may load itself again when the file is gone. Not for a part of a page where something may have
   *  been typed or picked: that one only says so. */
  autoReload?: boolean;
};

export type OnDemand<P> = React.FunctionComponent<P> & {
  /** Fetches the code ahead of need. A failure is left for when it's opened. */
  preload: () => Promise<void>;
};

/** A component whose code is fetched when it's first shown. Unlike `React.lazy` alone, code already here shows at once
 *  with no placeholder, and code that can't be fetched says so instead of blanking the app. */
export function onDemand<P extends object>(
  load: () => Promise<{ default: React.ComponentType<P> }>,
  { fallback = <PageSkeleton />, autoReload = true }: Options = {},
): OnDemand<P> {
  let ready: React.ComponentType<P> | null = null;
  let loading: Promise<{ default: React.ComponentType<P> }> | null = null;
  const fetchCode = () =>
    (loading ??= load().then(
      (module) => {
        ready = module.default;
        return module;
      },
      (cause: unknown) => {
        // Forgotten, so opening it again asks again.
        loading = null;
        throw new LoadError("Code didn't load", { cause });
      },
    ));

  function Part(props: P) {
    const [Component] = React.useState(() => ready ?? (React.lazy(fetchCode) as unknown as React.ComponentType<P>));
    return (
      <LoadBoundary autoReload={autoReload} waiting={fallback}>
        <React.Suspense fallback={fallback}>
          <Component {...props} />
        </React.Suspense>
      </LoadBoundary>
    );
  }
  Part.preload = () =>
    fetchCode().then(
      () => undefined,
      () => undefined,
    );
  return Part;
}
