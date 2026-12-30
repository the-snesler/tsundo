import type { LogbookFeedSettings, NotificationSettings } from "@tsundo/shared";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useOutletContext } from "react-router";
import type { AppOutletContext } from "../../App";
import { authFetch } from "../../auth";
import { profileHref } from "../profile/profileLinks";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await authFetch(path, init);
  if (!response.ok) {
    const error = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(error?.error ?? `Request failed (${response.status})`);
  }
  return response.json() as Promise<T>;
}

/** Both secret-URL integrations (calendar feed, public logbook) share one
 *  shape: off until created, the URL revealed once, rotate or revoke. */
interface SecretUrlSettings {
  enabled: boolean;
  createdAt: number | null;
}

function SecretUrlSection<T extends SecretUrlSettings>({
  title,
  settingsPath,
  description,
  noun,
  revokedMessage,
  onChange,
  renderActive,
  children,
}: {
  title: string;
  settingsPath: string;
  description: ReactNode;
  /** e.g. "calendar subscription", used in labels and messages. */
  noun: string;
  revokedMessage: string;
  /** Called with the new settings after each change made here. */
  onChange?: (settings: T) => void;
  /** Extra controls while the URL is active; `patch` saves a change to its
   *  settings, and `busy` is set while any change is being saved. */
  renderActive?: (
    settings: T,
    patch: (changes: Partial<T>) => void,
    busy: boolean,
  ) => ReactNode;
  /** Extra content shown with a freshly revealed URL. */
  children?: (url: string) => ReactNode;
}) {
  const [settings, setSettings] = useState<T | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void request<T>(settingsPath).then(
      (result) => {
        if (active) setSettings(result);
      },
      () => {
        if (active) setError(`Could not load ${noun} settings.`);
      },
    );
    return () => {
      active = false;
    };
  }, [settingsPath, noun]);

  function update(next: T) {
    setSettings(next);
    onChange?.(next);
  }

  /** Runs one change at a time, so no response can undo a later one. */
  async function change(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await action();
    } catch (reason) {
      // It may have failed because another tab changed or revoked this.
      await request<T>(settingsPath).then(update, () => {});
      setError(
        reason instanceof Error ? reason.message : `Could not update ${noun}.`,
      );
    } finally {
      setBusy(false);
    }
  }
  const create = () =>
    change(async () => {
      const result = await request<T & { path: string }>(settingsPath, {
        method: "POST",
      });
      update(result);
      setUrl(new URL(result.path, window.location.origin).href);
      setMessage(
        `${capitalize(noun)} URL created. Previous URLs are now revoked.`,
      );
    });
  const revoke = () =>
    change(async () => {
      update(await request<T>(settingsPath, { method: "DELETE" }));
      setUrl(null);
      setMessage(revokedMessage);
    });
  const patch = (changes: Partial<T>) =>
    change(async () =>
      update(
        await request<T>(settingsPath, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(changes),
        }),
      ),
    );

  return (
    <Section title={title}>
      {description}
      {url && settings?.enabled && (
        <>
          <label className="mt-4 block text-sm text-muted">
            Private {noun} URL — copy it now
            <input
              aria-label={`Private ${noun} URL`}
              readOnly
              value={url}
              onFocus={(event) => event.currentTarget.select()}
              className={inputClass}
            />
          </label>
          {children?.(url)}
        </>
      )}
      {settings?.enabled && !url && (
        <p className="mt-3 text-sm text-muted">
          A {noun} is active. Generate a replacement to reveal a new private
          URL.
        </p>
      )}
      <div className="mt-4 flex flex-wrap gap-3">
        <button
          type="button"
          className={buttonClass}
          disabled={busy || !settings}
          onClick={() => void create()}
        >
          {settings?.enabled
            ? "Generate replacement URL"
            : `Create ${noun} URL`}
        </button>
        {settings?.enabled && (
          <button
            type="button"
            className={buttonClass}
            disabled={busy}
            onClick={() => void revoke()}
          >
            Revoke {noun}
          </button>
        )}
      </div>
      {settings?.enabled &&
        renderActive?.(settings, (changes) => void patch(changes), busy)}
      <Feedback message={message} error={error} />
    </Section>
  );
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function CalendarSubscriptionSection() {
  return (
    <SecretUrlSection
      title="Calendar subscription"
      settingsPath="/api/settings/calendar"
      noun="calendar subscription"
      revokedMessage="Calendar subscription revoked."
      description={
        <>
          <p className="text-sm text-muted">
            Add your collection’s releases, TV air dates, and completion history
            to a calendar app by URL. Dates come from Tsundo’s cached metadata
            and update when your calendar app refreshes the subscription.
          </p>
          <p className="mt-2 text-xs text-muted">
            Anyone with this private URL can read the calendar. Generating a
            replacement or revoking it disables the previous URL.
          </p>
        </>
      }
    />
  );
}

export function LogbookFeedSection() {
  const { settings, setSettings } = useOutletContext<AppOutletContext>();
  return (
    <SecretUrlSection<LogbookFeedSettings>
      title="Public logbook feed"
      settingsPath="/api/settings/logbook-feed"
      noun="logbook feed"
      revokedMessage="Logbook feed revoked. Your profile is not public."
      onChange={({ profileEnabled }) =>
        setSettings((current) => ({
          ...current,
          publicProfile: profileEnabled,
        }))
      }
      renderActive={({ profileEnabled }, patch, busy) => (
        <ProfileToggle
          username={settings.username}
          enabled={profileEnabled}
          busy={busy}
          onChange={(profileEnabled) => patch({ profileEnabled })}
        />
      )}
      description={
        <>
          <p className="text-sm text-muted">
            Embed your logbook on another site. The feed is JSON with each
            entry’s title, date, cover, rating and catalog link, newest first,
            and any website can fetch it. Notes and the rest of your library
            stay private.
          </p>
          <p className="mt-2 text-xs text-muted">
            Anyone with this URL can read your logbook, including visitors who
            read your site’s source. Generating a replacement or revoking it
            disables the previous URL within five minutes.
          </p>
          <p className="mt-2 text-xs text-muted">
            A new feed also makes your profile public: a page with your username
            and logbook, at an address anyone can guess. You can turn it off and
            keep the feed.
          </p>
        </>
      }
    >
      {(url) => (
        <pre className="mt-3 overflow-x-auto rounded bg-bg p-3 text-xs text-muted ring-1 ring-divider">
          {`const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
const res = await fetch(\`${url}?limit=20&tz=\${tz}\`);
const { entries } = await res.json();
// entries[i]: { title, date, at, coverUrl, url, rating, mediaType, kind, episodes? }`}
        </pre>
      )}
    </SecretUrlSection>
  );
}

function ProfileToggle({
  username,
  enabled,
  busy,
  onChange,
}: {
  username: string;
  enabled: boolean;
  busy: boolean;
  onChange: (enabled: boolean) => void;
}) {
  const href = profileHref(username);
  return (
    <div className="mt-5 border-t border-divider pt-4">
      <label className="flex items-center gap-2 text-sm text-ink">
        <input
          type="checkbox"
          checked={enabled}
          disabled={busy}
          onChange={(event) => onChange(event.currentTarget.checked)}
          className="size-4 accent-[var(--color-accent)]"
        />
        Public profile
      </label>
      <p className="mt-2 text-xs text-muted">
        Shows your username and logbook to anyone, without signing in. Unlike
        the feed’s private URL, the address is easy to guess: it is just your
        username. A replacement feed URL does not change it.
      </p>
      {enabled && (
        <p className="mt-2 text-sm break-all">
          <Link to={href} className="text-accent underline">
            {new URL(href, window.location.origin).href}
          </Link>
        </p>
      )}
    </div>
  );
}

export function ReleaseNotificationsSection() {
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [endpoint, setEndpoint] = useState("");
  const [destinations, setDestinations] = useState("");
  const [daysBefore, setDaysBefore] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void request<NotificationSettings>("/api/settings/notifications").then(
      (result) => {
        if (!active) return;
        setSettings(result);
        setEnabled(result.enabled);
        setEndpoint(result.endpoint);
        setDaysBefore(result.daysBefore);
      },
      () => {
        if (active) setError("Could not load notification settings.");
      },
    );
    return () => {
      active = false;
    };
  }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await request<NotificationSettings>(
        "/api/settings/notifications",
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            enabled,
            endpoint,
            daysBefore,
            ...(destinations.trim() ? { destinations } : {}),
          }),
        },
      );
      setSettings(result);
      setDestinations("");
      setEndpoint(result.endpoint);
      setMessage("Notification settings saved.");
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not save notification settings.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await request("/api/settings/notifications/test", { method: "POST" });
      setMessage("Test notification sent to your saved destinations.");
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not send the test notification.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section title="Release notifications">
      <p className="text-sm text-muted">
        Use an{" "}
        <a
          href="https://appriseit.com/api/"
          target="_blank"
          rel="noreferrer"
          className="text-accent underline"
        >
          Apprise API server
        </a>{" "}
        to receive reminders for releases and TV episodes in your collection.
        Tsundo checks cached dates each minute, using UTC days. Keep Tsundo
        running to receive reminders.
      </p>
      <form className="mt-4" onSubmit={(event) => void save(event)}>
        <fieldset disabled={busy || !settings} className="flex flex-col gap-4">
          <label className="flex items-center gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => setEnabled(event.currentTarget.checked)}
              className="size-4 accent-[var(--color-accent)]"
            />
            Enable release reminders
          </label>
          <label className="block text-sm text-muted">
            Apprise API base URL
            <input
              type="url"
              value={endpoint}
              maxLength={2048}
              placeholder="http://apprise:8000"
              onChange={(event) => setEndpoint(event.currentTarget.value)}
              className={inputClass}
            />
          </label>
          <label className="block text-sm text-muted">
            Destination URLs, one per line
            <textarea
              value={destinations}
              rows={3}
              maxLength={16000}
              autoComplete="off"
              placeholder={
                settings?.destinationsConfigured
                  ? "Saved destinations are hidden. Leave blank to keep them."
                  : "ntfy://ntfy.sh/your-topic"
              }
              onChange={(event) => setDestinations(event.currentTarget.value)}
              className={inputClass}
            />
            <span className="mt-1 block text-xs">
              Saving replacement URLs replaces all saved destinations.
            </span>
          </label>
          <label className="block text-sm text-muted">
            Days before release (0 means release day)
            <input
              type="number"
              min={0}
              max={30}
              step={1}
              value={daysBefore}
              onChange={(event) =>
                setDaysBefore(Number(event.currentTarget.value))
              }
              className={inputClass}
            />
          </label>
          <div className="flex flex-wrap gap-3">
            <button type="submit" className={buttonClass}>
              {busy ? "Saving…" : "Save notifications"}
            </button>
            <button
              type="button"
              className={buttonClass}
              disabled={!settings?.destinationsConfigured || !settings.endpoint}
              onClick={() => void test()}
            >
              Send test to saved destinations
            </button>
          </div>
        </fieldset>
      </form>
      {settings && (
        <p className="mt-3 text-xs text-muted">
          {settings.pending} pending · {settings.failed} failed or cancelled
          {settings.lastSentAt
            ? ` · Last sent ${new Date(settings.lastSentAt).toLocaleString()}`
            : ""}
        </p>
      )}
      <Feedback message={message} error={error} />
    </Section>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-divider bg-panel p-5 shadow">
      <h2 className="font-display text-xl font-medium text-ink">{title}</h2>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Feedback({
  message,
  error,
}: {
  message: string | null;
  error: string | null;
}) {
  return (
    <div aria-live="polite">
      {message && <p className="mt-3 text-sm text-accent">{message}</p>}
      {error && <p className="mt-3 text-sm text-danger">{error}</p>}
    </div>
  );
}

const inputClass =
  "mt-1 w-full rounded bg-bg px-3 py-2 text-ink outline-none ring-1 ring-divider focus:ring-accent";
const buttonClass =
  "inline-flex items-center gap-2 rounded border border-divider bg-well px-3 py-2 text-sm font-medium text-ink hover:border-muted disabled:cursor-not-allowed disabled:opacity-50";
