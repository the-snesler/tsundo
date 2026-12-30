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
} from "./auth";
import { abandonSignIns } from "./session";

/** What went wrong, for the person at the form. */
function errorMessage(error: unknown): string {
  if (!(error instanceof AuthRequestError))
    return "Could not reach the server. Try again.";
  // Only a login is answered with 401.
  return error.status === 401
    ? "Incorrect username or password."
    : error.message;
}

export function AuthScreen({
  mode,
  registrationOpen,
  onModeChange,
  onSetupTaken,
  onRetry,
  onCancel,
}: {
  mode: AuthMode;
  /** Whether to offer signing up. */
  registrationOpen: boolean;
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
  const [error, setError] = useState<string | null>(null);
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
    <div className="flex min-h-full items-center justify-center bg-bg px-4 py-8">
      <form
        onSubmit={(e) => void submit(e)}
        className="w-full max-w-sm rounded-xl border border-divider bg-panel p-8 shadow"
      >
        <h1>
          <img src="/logo.svg" alt="Tsundo" className="mx-auto h-12 w-auto" />
        </h1>
        <p className="mt-1 text-center text-sm text-muted">
          {mode === "setup"
            ? "Create the first account to get started."
            : mode === "signup"
              ? "Create an account"
              : "Welcome back"}
        </p>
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
        {error && (
          <p role="alert" className="mt-3 text-sm text-danger">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={incomplete || busy}
          className="mt-6 w-full rounded bg-accent px-3 py-2 text-sm font-medium text-accent-ink hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? "Working…" : creating ? "Create account" : "Log in"}
        </button>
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
      </form>
    </div>
  );
}

function Field({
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

function SwitchMode({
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
