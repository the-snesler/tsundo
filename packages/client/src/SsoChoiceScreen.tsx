import { USERNAME_RULE, type SsoChoice } from "@tsundo/shared";
import { useEffect, useState, type FormEvent } from "react";
import {
  AuthForm,
  errorMessage,
  Field,
  FormError,
  SubmitButton,
  SwitchMode,
} from "./AuthScreen";
import { createSsoAccount, linkSsoByPassword } from "./auth";
import { abandonSignIns } from "./session";

/** After a first single sign-on: a new account, or one they already have? */
export function SsoChoiceScreen({
  choice: { ticket, label, username: suggestion },
  onCancel,
}: {
  choice: SsoChoice;
  onCancel: () => void;
}) {
  const [linking, setLinking] = useState(false);
  const [username, setUsername] = useState(suggestion);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => abandonSignIns, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (linking) await linkSsoByPassword(ticket, username, password);
      else await createSsoAccount(ticket, username);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function change(linking: boolean) {
    setLinking(linking);
    setUsername(linking ? "" : suggestion);
    setPassword("");
    setError(null);
  }

  return (
    <AuthForm
      // A fresh form, so a password manager sees which of the two it is.
      key={String(linking)}
      onSubmit={(event) => void submit(event)}
      intro={
        linking
          ? `Log in once with your password to link ${label} to your account.`
          : `This is your first time here with ${label}. Pick a username for your new account.`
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
        hint={linking ? undefined : USERNAME_RULE}
      />
      {linking && (
        <Field
          label="Password"
          type="password"
          autoComplete="current-password"
          value={password}
          onValue={setPassword}
        />
      )}
      <FormError error={error} />
      <SubmitButton
        busy={busy}
        disabled={!username.trim() || (linking && !password)}
        label={linking ? "Log in and link" : "Create account"}
      />
      <SwitchMode
        question={linking ? "New here?" : "Already have an account?"}
        action={linking ? "Create an account" : "Link it"}
        onClick={() => change(!linking)}
      />
      <button
        type="button"
        onClick={onCancel}
        className="mt-4 w-full text-sm text-muted hover:text-ink"
      >
        Back to login
      </button>
    </AuthForm>
  );
}
