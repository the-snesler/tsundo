import { useEffect, useRef, useState } from "react";
import type { SsoChoice, UserSettings } from "@tsundo/shared";
import { Link, Navigate, Outlet, useLocation } from "react-router";
import {
  AuthRequestError,
  finishSsoLogin,
  getAuthStatus,
  logout,
} from "./auth";
import { createAuthSessionMonitor, type AuthSessionState } from "./authSession";
import { AuthScreen, errorMessage } from "./AuthScreen";
import { getDatabase, type TsundoDatabase } from "./db/database";
import { startReplication, stopReplication } from "./db/replication";
import IconMenu2 from "~icons/tabler/menu-2";
import { Sidebar } from "./features/layout/Sidebar";
import {
  adoptStoredSession,
  currentSession,
  endSession,
  hasUserId,
  identifySession,
  onSessionLost,
  onSessionStarted,
  onStoredSessionChange,
  type Session,
} from "./session";
import { SsoChoiceScreen } from "./SsoChoiceScreen";
import { takeSsoReturn, type SsoReturn } from "./ssoReturn";
import {
  cachedSettings,
  cacheSettings,
  getSettings,
  GUEST_SETTINGS,
} from "./settings";
import { FIRST_USER_ID, GUEST_SCOPE, type UserScope } from "./userScope";

export type AuthMode = AuthSessionState["mode"] | "login" | "signup";

const SIGNED_OUT_WHILE_LINKING = new AuthRequestError(
  403,
  "You were signed out before the link was made. Log in and link it again in Settings.",
);
export type AppOutletContext = {
  db: TsundoDatabase;
  /** Whose data is shown; per-user browser storage is filed under it. */
  scope: UserScope;
  settings: UserSettings;
  /** Pass a function to change part of it: a response may arrive after other
   *  changes. */
  setSettings: (
    update: UserSettings | ((current: UserSettings) => UserSettings),
  ) => void;
  authenticated: boolean;
  requestLogin: () => void;
};

/** `session` is set exactly when `mode` is "app". */
interface AuthView {
  mode: AuthMode;
  session: Session | null;
}

export default function App() {
  const [{ mode, session }, setView] = useState<AuthView>(() => {
    const session = currentSession();
    return session && hasUserId(session)
      ? { mode: "app", session }
      : { mode: "checking", session: null };
  });
  const [setupRequired, setSetupRequired] = useState(false);
  const [registrationOpen, setRegistrationOpen] = useState(false);
  const [ssoLabel, setSsoLabel] = useState<string | null>(null);
  const [ssoProblem, setSsoProblem] = useState<string | null>(null);
  /** Set while someone new decides how to go on after single sign-on. */
  const [ssoChoice, setSsoChoice] = useState<SsoChoice | null>(null);
  const monitorRef = useRef<ReturnType<typeof createAuthSessionMonitor> | null>(
    null,
  );
  const show = (mode: AuthMode, session: Session | null = null) =>
    setView((view) =>
      view.mode === mode && view.session === session ? view : { mode, session },
    );

  /** Asks what the sign-in form should offer: this tab may have been open for
   *  long, or started offline. */
  const refreshAuthOptions = () =>
    void getAuthStatus(null)
      .then(({ setupRequired, registrationOpen, ssoLabel }) => {
        setSetupRequired(setupRequired);
        setRegistrationOpen(registrationOpen);
        setSsoLabel(ssoLabel);
        setView((view) =>
          view.mode === (setupRequired ? "login" : "setup")
            ? { ...view, mode: setupRequired ? "setup" : "login" }
            : view,
        );
      })
      .catch(() => {});

  const openLogin = () => {
    setSsoProblem(null);
    setSsoChoice(null);
    show(setupRequired ? "setup" : "login");
    refreshAuthOptions();
  };

  useEffect(() => {
    const monitor = createAuthSessionMonitor({
      currentSession,
      adoptStoredSession,
      identifySession,
      endSession,
      readStatus: getAuthStatus,
      stopSync: stopReplication,
      onState: (state) => {
        if (state.setupRequired !== undefined)
          setSetupRequired(state.setupRequired);
        if (state.registrationOpen !== undefined)
          setRegistrationOpen(state.registrationOpen);
        if (state.ssoLabel !== undefined) setSsoLabel(state.ssoLabel);
        if (state.mode === "app") setSsoChoice(null);
        show(state.mode, state.mode === "app" ? state.session : null);
      },
    });
    monitorRef.current = monitor;
    /** Goes on where single sign-on left, now that the browser is back. */
    async function completeSso(returned: SsoReturn) {
      try {
        if (returned.intent === "link") throw SIGNED_OUT_WHILE_LINKING;
        const choice = await finishSsoLogin(returned);
        if (choice) setSsoChoice(choice);
        // Another tab signed in meanwhile, and so did this one.
        else if (!currentSession()) void monitor.check();
      } catch (error) {
        // Another tab signed in meanwhile: no reason to show a login form.
        if (currentSession()) return;
        setSsoProblem(errorMessage(error));
        show("login");
        refreshAuthOptions();
      }
    }
    // With a session, only linking has something to finish; Settings does that.
    const returned = currentSession() ? null : takeSsoReturn();
    if (returned) void completeSso(returned);
    else void monitor.check({ allowOffline: true });
    const removeListeners = [
      onStoredSessionChange(() => void monitor.storageChanged()),
      onSessionLost(() => void monitor.storageChanged()),
      // Straight from a successful sign-in or credential change in this tab,
      // so there is nothing to check.
      onSessionStarted(() => {
        monitor.invalidate();
        setSetupRequired(false);
        setSsoChoice(null);
        show("app", currentSession());
      }),
    ];
    return () => {
      monitor.dispose();
      monitorRef.current = null;
      for (const remove of removeListeners) remove();
    };
  }, []);

  if (ssoChoice && mode !== "app")
    return <SsoChoiceScreen choice={ssoChoice} onCancel={openLogin} />;

  if (mode !== "app" && mode !== "guest") {
    return (
      <AuthScreen
        // A fresh form per mode, so no password carries over.
        key={mode}
        mode={mode}
        registrationOpen={registrationOpen}
        ssoLabel={ssoLabel}
        problem={ssoProblem}
        onModeChange={(mode) => {
          setSsoProblem(null);
          show(mode);
        }}
        onSetupTaken={refreshAuthOptions}
        onRetry={() => {
          show("checking");
          void monitorRef.current?.check();
        }}
        onCancel={() => {
          monitorRef.current?.invalidate();
          show("guest");
        }}
      />
    );
  }

  return (
    <BrowsingApp
      // Everything below belongs to one user: another one starts afresh, and
      // so does a session whose user has just become known.
      key={session ? (session.userId ?? "unknown user") : GUEST_SCOPE}
      session={session}
      requestLogin={() => {
        monitorRef.current?.invalidate();
        openLogin();
      }}
      onLogout={() => {
        // Hide private local state immediately, even if the network is offline.
        monitorRef.current?.invalidate();
        stopReplication();
        void logout();
        show("guest");
      }}
    />
  );
}

function BrowsingApp({
  session,
  requestLogin,
  onLogout,
}: {
  /** Null for guests. */
  session: Session | null;
  requestLogin: () => void;
  onLogout: () => void;
}) {
  const authenticated = session !== null;
  // A session of unknown user (upgraded while offline) is most likely the first
  // account's. Its library is shown, but not synced until that is certain.
  const scope = session ? (session.userId ?? FIRST_USER_ID) : GUEST_SCOPE;
  // The parent remounts on a user change, so these outlive a mere new token.
  const initialSession = useRef(session);
  const [db, setDb] = useState<TsundoDatabase | null>(null);
  const [settings, setSettings] = useState<UserSettings | null>(
    authenticated ? null : GUEST_SETTINGS,
  );
  const [loadError, setLoadError] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const location = useLocation();

  useEffect(() => {
    let active = true;
    async function loadSettings(): Promise<UserSettings> {
      const session = initialSession.current;
      if (!session) return GUEST_SETTINGS;
      const cached = cachedSettings(scope);
      if (!hasUserId(session)) return cached ?? GUEST_SETTINGS;
      try {
        const settings = await getSettings(session);
        cacheSettings(scope, settings);
        return settings;
      } catch (error) {
        if (!cached) throw error;
        return cached;
      }
    }
    async function load() {
      const database = await getDatabase(scope);
      if (!active) return;
      const loaded = await loadSettings();
      if (!active) return;
      setDb(database);
      setSettings(loaded);
    }
    void load().catch(() => {
      if (active) setLoadError(true);
    });
    return () => {
      active = false;
    };
  }, [scope]);

  // Restarts with a new token, such as after a password change.
  useEffect(() => {
    if (db && session && hasUserId(session))
      return startReplication(db, session);
  }, [db, session]);

  useEffect(() => {
    setNavOpen(false);
  }, [location.pathname]);

  if (loadError) {
    return (
      <div className="flex h-full items-center justify-center text-muted">
        Could not load Tsundo. Refresh to try again.
      </div>
    );
  }
  if (!db || !settings) {
    return (
      <div className="flex h-full items-center justify-center text-muted">
        Loading…
      </div>
    );
  }

  // Guests get every screen against their local-only shelf, except the
  // account's server-side settings and integrations.
  if (!authenticated && /^\/settings\/?$/.test(location.pathname))
    return <Navigate to="/" replace />;

  const outlet = (
    <Outlet
      context={
        {
          db,
          scope,
          settings,
          setSettings: (update) =>
            setSettings((current) =>
              typeof update !== "function"
                ? update
                : current && update(current),
            ),
          authenticated,
          requestLogin,
        } satisfies AppOutletContext
      }
    />
  );

  // The year in review fills the screen, without the app around it.
  if (/^\/tsundone(\/|$)/.test(location.pathname)) return outlet;

  return (
    // The document scrolls, not <main>, so react-router's <ScrollRestoration />
    // restores positions on back/forward; the sidebar and phone header stick.
    <div className="flex min-h-full flex-col md:flex-row">
      <div className="sticky top-0 z-30 flex items-center gap-3 border-b border-divider bg-sidebar px-4 py-3 md:hidden">
        <button
          type="button"
          onClick={() => setNavOpen(true)}
          title="Open menu"
          className="rounded-md p-1.5 text-muted hover:bg-well hover:text-ink"
        >
          <IconMenu2 className="size-5" />
        </button>
        <Link to="/" aria-label="Home">
          <img src="/logo.svg" alt="Tsundo" className="h-7 w-auto" />
        </Link>
      </div>
      <Sidebar
        onLogout={onLogout}
        onLogin={requestLogin}
        authenticated={authenticated}
        username={settings.username}
        publicProfile={settings.publicProfile}
        open={navOpen}
        onClose={() => setNavOpen(false)}
      />
      {/* A grid, so pages' `min-h-full` resolves against the stretched row. */}
      <main className="room-light grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)]">
        {outlet}
      </main>
    </div>
  );
}
