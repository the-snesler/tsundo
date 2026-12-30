import {
  credentialsProblem,
  PASSWORD_MIN_LENGTH,
  USERNAME_RULE,
} from "@tsundo/shared";
import type React from "react";
import { useEffect, useState } from "react";
import type { AuthMode } from "./App";
import {
  AuthRequestError,
  getRememberedUsername,
  loginAccount,
  setupAccount,
  signUpAccount,
  startSso,
} from "./auth";
import { abandonSignIns } from "./session";

/** What went wrong, for the person at the form. */
export function errorMessage(error: unknown): string {
  if (!(error instanceof AuthRequestError))
    return "Could not reach the server. Try again.";
  // Only a wrong password is answered with 401.
  return error.status === 401
    ? "Incorrect username or password."
    : error.message;
}

export function AuthScreen({
  mode,
  registrationOpen,
  ssoLabel,
  problem,
  onModeChange,
  onSetupTaken,
  onRetry,
  onCancel,
}: {
  mode: AuthMode;
  /** Whether to offer signing up. */
  registrationOpen: boolean;
  /** What to call single sign-on; null when there is none. */
  ssoLabel: string | null;
  /** Why the sign-in this screen follows did not work. */
  problem: string | null;
  onModeChange: (mode: "login" | "signup") => void;
  /** Someone else created the first account meanwhile. */
  onSetupTaken: () => void;
  onRetry: () => void;
  onCancel: () => void;
}) {
  const creating = mode === "setup" || mode === "signup";
  const [username, setUsername] = useState(() =>
    creating ? "" : getRememberedUsername(),
  );
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(problem);
  const incomplete = !username.trim() || !password || (creating && !confirm);

  // Leaving the form, such as to go on as a guest, gives up on its request.
  useEffect(() => abandonSignIns, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (incomplete || busy) return;
    if (creating) {
      const problem =
        credentialsProblem(username.trim(), password) ??
        (password === confirm ? null : "The passwords do not match.");
      if (problem) {
        setError(problem);
        return;
      }
    }
    setBusy(true);
    setError(null);
    try {
      // Success starts a session, which App hears of and leaves this screen.
      if (mode === "setup") await setupAccount(username, password);
      else if (mode === "signup") await signUpAccount(username, password);
      else await loginAccount(username, password);
    } catch (err) {
      setError(errorMessage(err));
      if (
        mode === "setup" &&
        err instanceof AuthRequestError &&
        err.status === 409
      )
        onSetupTaken();
    } finally {
      setBusy(false);
    }
  }

  async function leaveForProvider() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await startSso("login");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (mode === "checking") {
    return (
      <div className="flex h-full items-center justify-center bg-bg text-muted">
        Loading…
      </div>
    );
  }

  if (mode === "unreachable") {
    return (
      <div className="flex h-full items-center justify-center bg-bg px-4">
        <div className="w-full max-w-sm rounded border border-divider bg-panel p-5 shadow">
          <h1 className="text-lg font-semibold text-ink">Server unavailable</h1>
          <p className="mt-2 text-sm text-muted">
            Start the server, then try again.
          </p>
          <button
            type="button"
            onClick={onRetry}
            className="mt-4 w-full rounded bg-accent px-3 py-2 text-sm font-medium text-accent-ink hover:brightness-110"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <AuthForm
      onSubmit={(e) => void submit(e)}
      intro={
        mode === "setup"
          ? `Create the first account to get started.${
              ssoLabel
                ? ` It needs a password; you can link ${ssoLabel} to it in Settings.`
                : ""
            }`
          : mode === "signup"
            ? "Create an account"
            : "Welcome back"
      }
    >
      <Field
        label="Username"
        autoFocus
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        value={username}
        maxLength={64}
        onValue={setUsername}
        hint={creating ? USERNAME_RULE : undefined}
      />
      <Field
        label="Password"
        type="password"
        autoComplete={creating ? "new-password" : "current-password"}
        value={password}
        onValue={setPassword}
        hint={
          creating ? `At least ${PASSWORD_MIN_LENGTH} characters.` : undefined
        }
      />
      {creating && (
        <Field
          label="Confirm password"
          type="password"
          autoComplete="new-password"
          value={confirm}
          onValue={setConfirm}
        />
      )}
      <FormError error={error} />
      <SubmitButton
        busy={busy}
        disabled={incomplete}
        label={creating ? "Create account" : "Log in"}
      />
      {ssoLabel && mode !== "setup" && (
        <>
          <p className="my-4 flex items-center gap-3 text-xs text-faint before:h-px before:flex-1 before:bg-divider after:h-px after:flex-1 after:bg-divider">
            or
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void leaveForProvider()}
            className="w-full truncate rounded border border-divider bg-well px-3 py-2 text-sm font-medium text-ink hover:border-muted disabled:cursor-not-allowed disabled:opacity-50"
          >
            Log in with {ssoLabel}
          </button>
        </>
      )}
      {mode === "signup" ? (
        <SwitchMode
          question="Already have an account?"
          action="Log in"
          onClick={() => onModeChange("login")}
        />
      ) : (
        mode === "login" &&
        registrationOpen && (
          <SwitchMode
            question="New here?"
            action="Create an account"
            onClick={() => onModeChange("signup")}
          />
        )
      )}
      <button
        type="button"
        onClick={onCancel}
        className="mt-4 w-full text-sm text-muted hover:text-ink"
      >
        Continue as a guest
      </button>
    </AuthForm>
  );
}

/** The panel in the middle of the screen, under the logo. */
export function AuthForm({
  intro,
  onSubmit,
  children,
}: {
  intro: string;
  onSubmit: React.FormEventHandler;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-full items-center justify-center bg-bg px-4 py-8">
      <form
        onSubmit={onSubmit}
        className="w-full max-w-sm rounded-xl border border-divider bg-panel p-8 shadow"
      >
        <h1>
          <img src="/logo.svg" alt="Tsundo" className="mx-auto h-12 w-auto" />
        </h1>
        <p className="mt-1 text-center text-sm text-balance text-muted">
          {intro}
        </p>
        {children}
      </form>
    </div>
  );
}

export function FormError({ error }: { error: string | null }) {
  return (
    error && (
      <p role="alert" className="mt-3 text-sm text-danger">
        {error}
      </p>
    )
  );
}

export function SubmitButton({
  busy,
  disabled,
  label,
}: {
  busy: boolean;
  disabled: boolean;
  label: string;
}) {
  return (
    <button
      type="submit"
      disabled={disabled || busy}
      className="mt-6 w-full rounded bg-accent px-3 py-2 text-sm font-medium text-accent-ink hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
    >
      {busy ? "Working…" : label}
    </button>
  );
}

export function Field({
  label,
  hint,
  onValue,
  ...input
}: {
  label: string;
  hint?: string;
  onValue: (value: string) => void;
} & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="mt-5 block text-sm font-medium text-muted">
      {label}
      <input
        {...input}
        onChange={(e) => onValue(e.target.value)}
        className="mt-1 w-full rounded bg-bg px-3 py-2 text-ink outline-none ring-1 ring-divider focus:ring-accent"
      />
      {hint && (
        <span className="mt-1 block text-xs font-normal text-faint">
          {hint}
        </span>
      )}
    </label>
  );
}

export function SwitchMode({
  question,
  action,
  onClick,
}: {
  question: string;
  action: string;
  onClick: () => void;
}) {
  return (
    <p className="mt-6 text-center text-sm text-muted">
      {question}{" "}
      <button
        type="button"
        onClick={onClick}
        className="font-medium text-accent hover:underline"
      >
        {action}
      </button>
    </p>
  );
}
