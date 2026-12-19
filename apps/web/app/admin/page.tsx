"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { AuthButton } from "@/components/auth-button";
import { ThemeToggle } from "@/components/theme-toggle";

type Session = {
  authenticated: boolean;
  userId?: string;
  displayName?: string;
  platformRole?: string;
  status?: string;
};

type AuditLog = {
  id: string;
  admin_id: string;
  action: string;
  target: string;
  outcome: string;
  request_id: string;
  created_at: string;
};

type AdminAction = { type: "ban" | "close"; target: string };

export default function AdminPage() {
  const [session, setSession] = useState<Session | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [overview, setOverview] = useState<Record<string, unknown> | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [actionLoading, setActionLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<AdminAction | null>(null);
  const [banForm, setBanForm] = useState({ userId: "", reason: "", expiresAt: "" });
  const [closeForm, setCloseForm] = useState({ roomCode: "", reason: "" });

  const fetchOverview = useCallback(() => {
    fetch("/api/admin/overview", {
      cache: "no-store",
      headers: { Accept: "application/json" },
    })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`overview failed (HTTP ${response.status})`);
        }
        return response.json() as Promise<Record<string, unknown>>;
      })
      .then((data) => {
        setOverview(data);
        setOverviewError(null);
      })
      .catch((error) => {
        setOverviewError(
          error instanceof Error ? error.message : "overview unavailable",
        );
      });
  }, []);

  const fetchLogs = useCallback(() => {
    fetch("/api/admin/audit-logs?limit=50", {
      cache: "no-store",
      headers: { Accept: "application/json" },
    })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`audit logs failed (HTTP ${response.status})`);
        }
        return response.json() as Promise<{ logs?: AuditLog[]; count?: number }>;
      })
      .then((data) => {
        if (!data) {
          return;
        }
        setLogs(Array.isArray(data.logs) ? data.logs : []);
        setLogsError(null);
      })
      .catch((error) => {
        setLogsError(
          error instanceof Error ? error.message : "audit logs unavailable",
        );
      });
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/session", {
      cache: "no-store",
      headers: { Accept: "application/json" },
    })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`session check failed (HTTP ${response.status})`);
        }
        return (await response.json()) as Session;
      })
      .then((data) => {
        if (!cancelled) {
          setSession(data);
          setSessionError(null);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setSessionError(
            error instanceof Error ? error.message : "session check failed",
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (session?.authenticated && session.platformRole === "platform_admin") {
      fetchOverview();
      fetchLogs();
    }
  }, [session, fetchOverview, fetchLogs]);

  const filteredLogs = logs.filter((entry) => {
    const term = search.toLowerCase();
    return (
      entry.id.toLowerCase().includes(term) ||
      entry.admin_id.toLowerCase().includes(term) ||
      entry.action.toLowerCase().includes(term) ||
      entry.target.toLowerCase().includes(term) ||
      entry.outcome.toLowerCase().includes(term)
    );
  });

  const isAdmin = session?.authenticated && session.platformRole === "platform_admin";

  if (loading) {
    return <AdminShell title="Admin console">Loading admin session…</AdminShell>;
  }
  if (sessionError) {
    return <AdminShell title="Admin console">{sessionError}</AdminShell>;
  }
  if (!session?.authenticated) {
    return (
      <AdminShell title="Admin console — sign in required">
        <p className="text-neutral-900">
          You must sign in to access the admin console.
        </p>
        <p className="mt-2 text-sm text-neutral-500">
          Sign in through the application login flow, then return here.
        </p>
      </AdminShell>
    );
  }
  if (!isAdmin) {
    return (
      <AdminShell title="Admin console — access denied">
        <p className="text-neutral-900">
          Your account ({session.displayName ?? session.userId ?? "you"}) is
          not a Platform Admin.
        </p>
        <p className="mt-2 text-sm text-neutral-500">
          Platform Admin is assigned strictly server-side and cannot be granted
          from the client.
        </p>
      </AdminShell>
    );
  }

  return (
    <AdminShell title="Platform Admin console">
      <div className="space-y-6">
        <section
          aria-labelledby="overview-heading"
          className="rounded-2xl border border-neutral-200 bg-white p-5 sm:p-6"
        >
          <h2 id="overview-heading" className="text-sm font-semibold text-neutral-950">
            Overview
          </h2>
          {overviewError && (
            <p className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
              {overviewError}
            </p>
          )}
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            {overview ? (
              Object.entries(overview).map(([key, value]) => (
                <div
                  key={key}
                  className="rounded-lg border border-neutral-200 bg-neutral-50 p-3"
                >
                  <p className="text-xs font-medium uppercase tracking-[0.14em] text-neutral-500">
                    {key}
                  </p>
                  <p className="mt-1 text-sm font-mono text-neutral-800">
                    {String(value)}
                  </p>
                </div>
              ))
            ) : (
              <p className="text-xs text-neutral-500">No overview data.</p>
            )}
          </div>
        </section>

        <section
          aria-labelledby="audit-heading"
          className="rounded-2xl border border-neutral-200 bg-white p-5 sm:p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 id="audit-heading" className="text-sm font-semibold text-neutral-950">
                Audit log
              </h2>
              <p className="mt-1 text-xs text-neutral-500">
                Read-only admin audit trail from{" "}
                {session?.userId ?? "admin"}.
              </p>
            </div>
            <div className="relative w-full sm:w-72">
              <input
                id="audit-search"
                type="search"
                placeholder="Search actor, action, target…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                autoComplete="off"
                spellCheck={false}
                className="h-10 w-full rounded-lg border border-neutral-300 bg-white pl-8 pr-3 text-sm text-neutral-950 outline-none placeholder:text-neutral-400 focus-visible:border-neutral-950 focus-visible:ring-2 focus-visible:ring-neutral-950/10"
              />
            </div>
          </div>
          {logsError && (
            <p className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
              {logsError}
            </p>
          )}
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-neutral-200">
                  <th className="pb-2 font-medium text-neutral-500 uppercase tracking-[0.12em]">Time</th>
                  <th className="pb-2 font-medium text-neutral-500 uppercase tracking-[0.12em]">Actor</th>
                  <th className="pb-2 font-medium text-neutral-500 uppercase tracking-[0.12em]">Action</th>
                  <th className="pb-2 font-medium text-neutral-500 uppercase tracking-[0.12em]">Target</th>
                  <th className="pb-2 font-medium text-neutral-500 uppercase tracking-[0.12em]">Outcome</th>
                  <th className="pb-2 font-medium text-neutral-500 uppercase tracking-[0.12em]">Request</th>
                </tr>
              </thead>
              <tbody>
                {filteredLogs.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-4 text-center text-neutral-500">
                      {logsError
                        ? "Unable to load audit logs."
                        : logs.length === 0
                          ? "No audit log entries."
                          : "No matching entries."}
                  </td>
                  </tr>
                ) : (
                  filteredLogs.map((entry) => (
                    <tr
                      key={entry.id}
                      className="border-b border-neutral-100 hover:bg-neutral-50/50"
                    >
                      <td className="py-2 font-mono text-neutral-700">
                        {entry.created_at}
                      </td>
                      <td className="py-2 font-mono text-neutral-700">
                        {entry.admin_id}
                      </td>
                      <td className="py-2 text-neutral-900">{entry.action}</td>
                      <td className="py-2 font-mono text-neutral-700">
                        {entry.target}
                      </td>
                      <td className="py-2 text-neutral-700">
                        {entry.outcome === "success" ? (
                          <span className="text-emerald-700">success</span>
                        ) : entry.outcome === "denied" ? (
                          <span className="text-amber-700">denied</span>
                        ) : (
                          <span className="text-red-700">error</span>
                        )}
                      </td>
                      <td className="py-2 font-mono text-neutral-500">
                        {entry.request_id}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-neutral-500">
            Showing {filteredLogs.length} of {logs.length} entry{
              logs.length !== 1 ? "s" : ""
            }.
          </p>
        </section>

        <section
          aria-labelledby="moderation-heading"
          className="rounded-2xl border border-neutral-200 bg-white p-5 sm:p-6"
        >
          <h2 id="moderation-heading" className="text-sm font-semibold text-neutral-950">
            Moderation
          </h2>
          <p className="mt-2 text-sm leading-6 text-neutral-600">
            Force-close a room or ban a user. Both actions require a reason and
            an explicit confirmation step, and are recorded immutably in the
            audit log.
          </p>

          {actionError && (
            <p className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
              {actionError}
            </p>
          )}

          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <div className="rounded-lg border border-neutral-200 bg-white p-4 sm:p-5">
              <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-neutral-500 mb-3">
                Force-close room
              </h3>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  handleCloseRoom();
                }}
                className="space-y-3"
              >
                <div className="space-y-2">
                  <label
                    htmlFor="close-room-code"
                    className="block text-xs font-medium uppercase tracking-[0.12em] text-neutral-500"
                  >
                    Room code
                  </label>
                  <input
                    id="close-room-code"
                    type="text"
                    value={closeForm.roomCode}
                    onChange={(event) =>
                      setCloseForm({ ...closeForm, roomCode: event.target.value.toUpperCase() })
                    }
                    placeholder="ABCD-EFGH"
                    autoCapitalize="characters"
                    spellCheck={false}
                    maxLength={64}
                    disabled={actionLoading || confirm?.type !== null}
                    className="h-9 w-full rounded-lg border border-neutral-300 bg-white px-3 font-mono text-sm text-neutral-950 outline-none focus-visible:border-neutral-950 focus-visible:ring-2 focus-visible:ring-neutral-950/10 disabled:bg-neutral-50"
                  />
                </div>
                <div className="space-y-2">
                  <label
                    htmlFor="close-reason"
                    className="block text-xs font-medium uppercase tracking-[0.12em] text-neutral-500"
                  >
                    Reason (required)
                  </label>
                  <textarea
                    id="close-reason"
                    value={closeForm.reason}
                    onChange={(event) =>
                      setCloseForm({ ...closeForm, reason: event.target.value })
                    }
                    rows={2}
                    placeholder="Why is this room being closed?"
                    disabled={actionLoading || confirm?.type !== null}
                    className="h-12 w-full rounded-lg border border-neutral-300 bg-white px-3 text-sm text-neutral-950 outline-none focus-visible:border-neutral-950 focus-visible:ring-2 focus-visible:ring-neutral-950/10 disabled:bg-neutral-50"
                  />
                </div>
                {confirm?.type === "close" && confirm.target === closeForm.roomCode ? (
                  <>
                    <p className="text-xs font-medium text-red-700">
                      Confirm force-close of room{" "}
                      <span className="font-mono">{closeForm.roomCode}</span>?
                      This ends the room for everyone and cannot be undone.
                    </p>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="destructive"
                        onClick={executeCloseRoom}
                        disabled={actionLoading}
                        className="h-9 px-3 text-xs font-semibold"
                      >
                        Confirm close
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setConfirm(null)}
                        className="h-9 px-3 text-xs font-semibold text-neutral-600 border-neutral-300"
                      >
                        Cancel
                      </Button>
                    </div>
                  </>
                ) : (
                  <Button
                    type="submit"
                    disabled={
                      actionLoading ||
                      !closeForm.roomCode ||
                      !closeForm.reason ||
                      confirm?.type !== null
                    }
                    className="h-9 w-full rounded-lg px-3 text-xs font-semibold"
                  >
                    Close room
                  </Button>
                )}
              </form>
            </div>

            <div className="rounded-lg border border-neutral-200 bg-white p-4 sm:p-5">
              <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-neutral-500 mb-3">
                Ban user
              </h3>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  handleBanUser();
                }}
                className="space-y-3"
              >
                <div className="space-y-2">
                  <label
                    htmlFor="ban-user-id"
                    className="block text-xs font-medium uppercase tracking-[0.12em] text-neutral-500"
                  >
                    User ID
                  </label>
                  <input
                    id="ban-user-id"
                    type="text"
                    value={banForm.userId}
                    onChange={(event) =>
                      setBanForm({ ...banForm, userId: event.target.value })
                    }
                    placeholder="user UUID"
                    spellCheck={false}
                    disabled={actionLoading || confirm?.type !== null}
                    className="h-9 w-full rounded-lg border border-neutral-300 bg-white px-3 font-mono text-sm text-neutral-950 outline-none focus-visible:border-neutral-950 focus-visible:ring-2 focus-visible:ring-neutral-950/10 disabled:bg-neutral-50"
                  />
                </div>
                <div className="space-y-2">
                  <label
                    htmlFor="ban-reason"
                    className="block text-xs font-medium uppercase tracking-[0.12em] text-neutral-500"
                  >
                    Reason (required)
                  </label>
                  <textarea
                    id="ban-reason"
                    value={banForm.reason}
                    onChange={(event) =>
                      setBanForm({ ...banForm, reason: event.target.value })
                    }
                    rows={2}
                    placeholder="Why is this user being banned?"
                    disabled={actionLoading || confirm?.type !== null}
                    className="h-12 w-full rounded-lg border border-neutral-300 bg-white px-3 text-sm text-neutral-950 outline-none focus-visible:border-neutral-950 focus-visible:ring-2 focus-visible:ring-neutral-950/10 disabled:bg-neutral-50"
                  />
                </div>
                <div className="space-y-2">
                  <label
                    htmlFor="ban-expires-at"
                    className="block text-xs font-medium uppercase tracking-[0.12em] text-neutral-500"
                  >
                    Expires at (optional, ISO timestamp)
                  </label>
                  <input
                    id="ban-expires-at"
                    type="text"
                    value={banForm.expiresAt}
                    onChange={(event) =>
                      setBanForm({ ...banForm, expiresAt: event.target.value })
                    }
                    placeholder="2027-01-01T00:00:00Z"
                    disabled={actionLoading || confirm?.type !== null}
                    className="h-9 w-full rounded-lg border border-neutral-300 bg-white px-3 font-mono text-sm text-neutral-950 outline-none focus-visible:border-neutral-950 focus-visible:ring-2 focus-visible:ring-neutral-950/10 disabled:bg-neutral-50"
                  />
                </div>
                {confirm?.type === "ban" && confirm.target === banForm.userId ? (
                  <>
                    <p className="text-xs font-medium text-red-700">
                      Confirm ban of user{" "}
                      <span className="font-mono">{banForm.userId}</span>{" "}
                      {banForm.expiresAt ? `until ${banForm.expiresAt}` : ""}?
                      This is recorded immutably in the audit log.
                    </p>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="destructive"
                        onClick={executeBanUser}
                        disabled={actionLoading}
                        className="h-9 px-3 text-xs font-semibold"
                      >
                        Confirm ban
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setConfirm(null)}
                        className="h-9 px-3 text-xs font-semibold text-neutral-600 border-neutral-300"
                      >
                        Cancel
                      </Button>
                    </div>
                  </>
                ) : (
                  <Button
                    type="submit"
                    disabled={
                      actionLoading ||
                      !banForm.userId ||
                      !banForm.reason ||
                      confirm?.type !== null
                    }
                    className="h-9 w-full rounded-lg px-3 text-xs font-semibold"
                  >
                    Ban user
                  </Button>
                )}
              </form>
            </div>
          </div>
        </section>
      </div>
    </AdminShell>
  );

  function handleCloseRoom() {
    setActionError(null);
    setConfirm({ type: "close", target: closeForm.roomCode });
  }

  async function executeCloseRoom() {
    setActionLoading(true);
    setActionError(null);
    try {
      const response = await fetch(
        `/api/admin/rooms/${encodeURIComponent(closeForm.roomCode)}/close`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ reason: closeForm.reason }),
        },
      );
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(
          result.error || `close failed (HTTP ${response.status})`,
        );
      }
      setConfirm(null);
      setCloseForm({ roomCode: "", reason: "" });
      setOverviewError(null);
      void fetchOverview();
      void fetchLogs();
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "force-close failed",
      );
    } finally {
      setActionLoading(false);
    }
  }

  function handleBanUser() {
    setActionError(null);
    setConfirm({ type: "ban", target: banForm.userId });
  }

  async function executeBanUser() {
    setActionLoading(true);
    setActionError(null);
    try {
      const response = await fetch(
        `/api/admin/users/${encodeURIComponent(banForm.userId)}/ban`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            reason: banForm.reason,
            expiresAt: banForm.expiresAt || undefined,
          }),
        },
      );
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(result.error || `ban failed (HTTP ${response.status})`);
      }
      setConfirm(null);
      setBanForm({ userId: "", reason: "", expiresAt: "" });
      void fetchLogs();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "ban failed");
    } finally {
      setActionLoading(false);
    }
  }
}

function AdminShell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-5xl flex-col px-6 sm:px-10 lg:px-12">
      <header className="flex items-center justify-between gap-4 pt-8">
        <Link
          href="/"
          className="inline-flex items-center gap-3 rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-neutral-950"
        >
          <span className="text-sm font-semibold uppercase tracking-[0.22em] text-neutral-950">
            Marove
          </span>
        </Link>
        <ThemeToggle />
        <AuthButton />
        <span className="text-xs font-medium uppercase tracking-[0.18em] text-neutral-500">
          {title}
        </span>
      </header>
      <main className="flex-1 py-6">{children}</main>
    </div>
  );
}
