import {
  LIBRARY_THEMES,
  type AccountInfo,
  type LibraryTheme,
  type UserSettings,
} from "@tsundo/shared";
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { useOutletContext } from "react-router";
import IconDownload from "~icons/tabler/download";
import IconUpload from "~icons/tabler/upload";
import type { AppOutletContext } from "../../App";
import {
  AuthRequestError,
  changePassword,
  changeUsername,
  finishSsoLink,
  getAccount,
  startSso,
  unlinkSso,
} from "../../auth";
import { refreshCardCaches } from "../../db/refreshCards";
import { updatePreferences } from "../../settings";
import { takeSsoReturn } from "../../ssoReturn";
import {
  CalendarSubscriptionSection,
  LogbookFeedSection,
  ReleaseNotificationsSection,
} from "./IntegrationSettings";
import { ImportSources } from "./ImportSources";
import {
  exportLibraryCsv,
  importLibraryCsv,
  prepareLibraryImport,
} from "./libraryCsv";

const THEME_LABELS: Record<LibraryTheme, string> = {
  classic: "Classic",
  black: "Black",
  oak: "Oak",
  walnut: "Walnut",
};

const THEME_COLORS: Record<LibraryTheme, string> = {
  classic: "bg-[#372f29]",
  black: "bg-[#171717]",
  oak: "bg-[#9b6a3d]",
  walnut: "bg-[#5c3827]",
};

export default function Settings() {
  const { db, settings, setSettings } = useOutletContext<AppOutletContext>();
  const [preferenceError, setPreferenceError] = useState<string | null>(null);
  const [savingPreference, setSavingPreference] = useState(false);
  const [dataMessage, setDataMessage] = useState<string | null>(null);
  const [dataError, setDataError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  async function savePreferences(
    patch: Parameters<typeof updatePreferences>[0],
  ) {
    setSavingPreference(true);
    setPreferenceError(null);
    try {
      setSettings(await updatePreferences(patch));
    } catch {
      setPreferenceError("Could not save that preference.");
    } finally {
      setSavingPreference(false);
    }
  }

  async function exportCsv() {
    setDataError(null);
    setDataMessage(null);
    try {
      const items = await db.library_items.find().exec();
      const csv = exportLibraryCsv(items);
      const blob = new Blob(["\uFEFF", csv], {
        type: "text/csv;charset=utf-8",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `tsundo-library-${new Date().toISOString().slice(0, 10)}.csv`;
      link.click();
      URL.revokeObjectURL(url);
      setDataMessage(`Exported ${items.length} items.`);
    } catch {
      setDataError("Could not export your library.");
    }
  }

  async function importCsv(file: File) {
    setImporting(true);
    setDataError(null);
    setDataMessage(null);
    try {
      const imported = importLibraryCsv(await file.text());
      const ids = imported.map((item) => item.id);
      const found = await db.library_items.findByIds(ids).exec();
      const existing = new Map(
        [...found].map(([id, item]) => [id, item] as const),
      );
      const prepared = prepareLibraryImport(imported, existing);
      const result = await db.library_items.bulkUpsert(prepared.documents);
      if (result.error.length > 0) {
        throw new Error("The database rejected one or more rows.");
      }
      // Warm card metadata for every imported title, not just the ones the
      // library grid shows — finished items would otherwise have no name or
      // cover in the logbook. Runs in the background; cards appear as each
      // batch lands.
      void refreshCardCaches(db, prepared.documents);
      setDataMessage(
        `Imported ${prepared.added} new and updated ${prepared.updated} existing items.`,
      );
    } catch (error) {
      setDataError(error instanceof Error ? error.message : "Import failed.");
    } finally {
      setImporting(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-5 py-8 md:px-8">
      <header>
        <h1 className="font-display text-3xl font-semibold tracking-tight text-ink">
          Settings
        </h1>
        <p className="mt-1 text-sm text-muted">
          Customize your shelf, move your data, and manage your account.
        </p>
      </header>

      <SettingsSection title="Appearance">
        <fieldset disabled={savingPreference}>
          <legend className="text-sm font-medium text-ink">
            Library theme
          </legend>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {LIBRARY_THEMES.map((theme) => (
              <label
                key={theme}
                className={`cursor-pointer rounded-lg border p-2 transition-colors focus-within:ring-2 focus-within:ring-accent ${
                  settings.libraryTheme === theme
                    ? "border-accent bg-well"
                    : "border-divider bg-panel hover:border-muted"
                }`}
              >
                <input
                  type="radio"
                  name="library-theme"
                  value={theme}
                  checked={settings.libraryTheme === theme}
                  onChange={() => void savePreferences({ libraryTheme: theme })}
                  className="sr-only"
                />
                <span
                  aria-hidden="true"
                  className={`block h-14 rounded ${THEME_COLORS[theme]} ring-1 ring-white/10`}
                />
                <span className="mt-2 block text-sm font-medium text-ink">
                  {THEME_LABELS[theme]}
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <label className="mt-6 flex items-center justify-between gap-4">
          <span>
            <span className="block text-sm font-medium text-ink">
              Library progress bars
            </span>
            <span className="mt-0.5 block text-xs text-muted">
              Show progress when Tsundo can calculate a meaningful percentage.
            </span>
          </span>
          <input
            type="checkbox"
            checked={settings.showProgressBars}
            disabled={savingPreference}
            onChange={(event) =>
              void savePreferences({
                showProgressBars: event.currentTarget.checked,
              })
            }
            className="size-5 shrink-0 accent-[var(--color-accent)]"
          />
        </label>

        <label className="mt-6 flex items-center justify-between gap-4">
          <span>
            <span className="block text-sm font-medium text-ink">
              Separate wishlist shelf
            </span>
            <span className="mt-0.5 block text-xs text-muted">
              Show wishlisted titles in their own section below Planned instead
              of mixing them in with your backlog.
            </span>
          </span>
          <input
            type="checkbox"
            checked={settings.separateWishlist}
            disabled={savingPreference}
            onChange={(event) =>
              void savePreferences({
                separateWishlist: event.currentTarget.checked,
              })
            }
            className="size-5 shrink-0 accent-[var(--color-accent)]"
          />
        </label>
        {preferenceError && (
          <p className="mt-3 text-sm text-danger">{preferenceError}</p>
        )}
      </SettingsSection>

      <SettingsSection title="Data">
        <p className="text-sm text-muted">
          Export a Tsundo CSV backup or restore one. Imports overwrite matching
          items only after every row has been validated.
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => void exportCsv()}
            className={buttonClass}
          >
            <IconDownload className="size-4" /> Export CSV
          </button>
          <label className={`${buttonClass} cursor-pointer`}>
            <IconUpload className="size-4" />
            {importing ? "Importing…" : "Import CSV"}
            <input
              ref={inputRef}
              type="file"
              accept=".csv,text/csv"
              disabled={importing}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                if (file) void importCsv(file);
              }}
              className="sr-only"
            />
          </label>
        </div>
        {dataMessage && (
          <p className="mt-3 text-sm text-accent">{dataMessage}</p>
        )}
        {dataError && (
          <p className="mt-3 whitespace-pre-wrap text-sm text-danger">
            {dataError}
          </p>
        )}
      </SettingsSection>

      <ImportSources />
      <CalendarSubscriptionSection />
      <LogbookFeedSection />
      <ReleaseNotificationsSection />

      <SettingsSection title="Account">
        <AccountForms settings={settings} setSettings={setSettings} />
      </SettingsSection>
    </div>
  );
}

function credentialError(error: unknown): string {
  if (!(error instanceof AuthRequestError))
    return "Could not reach the server. Try again.";
  return error.status === 403
    ? "Your current password is not right."
    : error.message;
}

/** Outcome of linking or unlinking single sign-on. */
interface SsoResult {
  message?: string;
  error?: string;
}

function AccountForms({
  settings,
  setSettings,
}: {
  settings: UserSettings;
  setSettings: AppOutletContext["setSettings"];
}) {
  const [account, setAccount] = useState<AccountInfo | null>(null);
  const [failed, setFailed] = useState(false);
  const [ssoResult, setSsoResult] = useState<SsoResult>({});

  async function load() {
    try {
      setAccount(await getAccount());
    } catch {
      setFailed(true);
    }
  }

  useEffect(() => {
    void (async () => {
      const returned = takeSsoReturn("link");
      if (returned)
        try {
          await finishSsoLink(returned);
          setSsoResult({ message: "Linked. You can log in with it now." });
        } catch (error) {
          setSsoResult({ error: credentialError(error) });
        }
      await load();
    })();
  }, []);

  if (!account)
    return (
      <p className="text-sm text-muted">
        {failed
          ? "Could not load your account. Refresh to try again."
          : "Loading…"}
      </p>
    );
  const divider = <div className="my-6 border-t border-divider" />;
  return (
    <>
      <UsernameForm
        settings={settings}
        setSettings={setSettings}
        hasPassword={account.hasPassword}
      />
      {divider}
      <PasswordForm
        hasPassword={account.hasPassword}
        onChanged={() => void load()}
      />
      {account.sso && (
        <>
          {divider}
          <SsoForm
            sso={account.sso}
            hasPassword={account.hasPassword}
            result={ssoResult}
            setResult={setSsoResult}
            onChanged={load}
          />
        </>
      )}
    </>
  );
}

function SsoForm({
  sso: { label, linked, email },
  hasPassword,
  result,
  setResult,
  onChanged,
}: {
  sso: NonNullable<AccountInfo["sso"]>;
  hasPassword: boolean;
  result: SsoResult;
  setResult: (result: SsoResult) => void;
  onChanged: () => Promise<void>;
}) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const needsPassword = !linked && hasPassword;
  const form = useRef<HTMLFormElement>(null);

  // Back from the provider, the page would open far above the outcome.
  useEffect(() => {
    if (result.message || result.error)
      form.current?.scrollIntoView({ block: "center" });
  }, [result]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setResult({});
    try {
      if (linked) {
        await unlinkSso();
        await onChanged();
        setResult({ message: "Unlinked." });
      } else await startSso("link", password);
    } catch (error) {
      setResult({ error: credentialError(error) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form ref={form} onSubmit={(event) => void submit(event)}>
      <h3 className="text-sm font-medium text-ink">Single sign-on</h3>
      <p className="mt-1 text-sm break-words text-muted">
        {!linked
          ? `Link your ${label} login to use it as well as your password.`
          : `Linked to ${label}${email ? ` as ${email}` : ""}. ${
              hasPassword
                ? "You can log in with it or with your password."
                : "It is your only way to log in. Set a password to be able to unlink it."
            }`}
      </p>
      {needsPassword && (
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field label="Current password">
            <input
              type="password"
              value={password}
              autoComplete="current-password"
              onChange={(event) => setPassword(event.target.value)}
              className={inputClass}
            />
          </Field>
        </div>
      )}
      <SubmitRow
        busy={busy}
        disabled={(linked && !hasPassword) || (needsPassword && !password)}
        label={linked ? `Unlink ${label}` : `Link ${label}`}
        message={result.message ?? null}
        error={result.error ?? null}
      />
    </form>
  );
}

function UsernameForm({
  settings,
  setSettings,
  hasPassword,
}: {
  hasPassword: boolean;
  settings: UserSettings;
  setSettings: AppOutletContext["setSettings"];
}) {
  const [username, setUsername] = useState(settings.username);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      await changeUsername(password, username);
      const trimmed = username.trim();
      setUsername(trimmed);
      setPassword("");
      setSettings((current) => ({ ...current, username: trimmed }));
      setMessage("Username changed. Other sessions were signed out.");
    } catch (error) {
      setError(credentialError(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)}>
      <h3 className="text-sm font-medium text-ink">Change username</h3>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <Field label="New username">
          <input
            value={username}
            maxLength={64}
            autoComplete="username"
            onChange={(event) => setUsername(event.target.value)}
            className={inputClass}
          />
        </Field>
        {hasPassword && (
          <Field label="Current password">
            <input
              type="password"
              value={password}
              autoComplete="current-password"
              onChange={(event) => setPassword(event.target.value)}
              className={inputClass}
            />
          </Field>
        )}
      </div>
      <SubmitRow
        busy={busy}
        disabled={!username.trim() || (hasPassword && !password)}
        label="Change username"
        message={message}
        error={error}
      />
    </form>
  );
}

function PasswordForm({
  hasPassword,
  onChanged,
}: {
  hasPassword: boolean;
  onChanged: () => void;
}) {
  const action = hasPassword ? "Change password" : "Set a password";
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setMessage(null);
    setError(null);
    if (next !== confirm) {
      setError("New passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      await changePassword(current, next);
      setCurrent("");
      setNext("");
      setConfirm("");
      setMessage(
        `Password ${hasPassword ? "changed" : "set"}. Other sessions were signed out.`,
      );
      onChanged();
    } catch (error) {
      setError(credentialError(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)}>
      <h3 className="text-sm font-medium text-ink">{action}</h3>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        {hasPassword && (
          <Field label="Current password">
            <input
              type="password"
              value={current}
              autoComplete="current-password"
              onChange={(e) => setCurrent(e.target.value)}
              className={inputClass}
            />
          </Field>
        )}
        <Field label="New password">
          <input
            type="password"
            value={next}
            autoComplete="new-password"
            onChange={(e) => setNext(e.target.value)}
            className={inputClass}
          />
        </Field>
        <Field label="Confirm password">
          <input
            type="password"
            value={confirm}
            autoComplete="new-password"
            onChange={(e) => setConfirm(e.target.value)}
            className={inputClass}
          />
        </Field>
      </div>
      <SubmitRow
        busy={busy}
        disabled={(hasPassword && !current) || !next || !confirm}
        label={action}
        message={message}
        error={error}
      />
    </form>
  );
}

function SettingsSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="rounded-xl border border-divider bg-panel p-5 shadow">
      <h2 className="font-display text-xl font-medium text-ink">{title}</h2>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block text-sm text-muted">
      {label}
      {children}
    </label>
  );
}

function SubmitRow({
  busy,
  disabled,
  label,
  message,
  error,
}: {
  busy: boolean;
  disabled: boolean;
  label: string;
  message: string | null;
  error: string | null;
}) {
  return (
    <div className="mt-4 flex flex-wrap items-center gap-3">
      <button
        type="submit"
        disabled={busy || disabled}
        className="rounded bg-accent px-3 py-2 text-sm font-medium text-accent-ink hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {busy ? "Saving…" : label}
      </button>
      {message && <p className="text-sm text-accent">{message}</p>}
      {error && <p className="text-sm text-danger">{error}</p>}
    </div>
  );
}

const inputClass =
  "mt-1 w-full rounded bg-bg px-3 py-2 text-ink outline-none ring-1 ring-divider focus:ring-accent";
const buttonClass =
  "inline-flex items-center gap-2 rounded border border-divider bg-well px-3 py-2 text-sm font-medium text-ink hover:border-muted disabled:cursor-not-allowed disabled:opacity-50";
