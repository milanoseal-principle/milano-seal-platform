"use client";

import { useEffect, useId, useState, type FormEvent } from "react";

import { ACCOUNT_GOVERNANCE_FOUNDER_ROLES as founderRoles, ACCOUNT_GOVERNANCE_STAFF_ROLES as staffRoles } from "@/lib/auth/accountGovernanceRoles";

type Account = { id: string; email: string | null; role: string; disabled: boolean; banned: boolean };
type Audit = {
  id: string;
  actor_id: string;
  previous_role: string;
  resulting_role: string;
  previous_disabled: boolean;
  resulting_disabled: boolean;
  reason: string;
  recorded_at: string;
};
type Review = { accounts: Account[]; actorId: string; actorRole: string; history: Audit[] | null };
const endpoint = "/api/admin/accounts";
const errors: Record<string, string> = {
  ACCOUNT_GOVERNANCE_FORBIDDEN: "Your current access does not permit this action.",
  ACCOUNT_NOT_FOUND: "This account is unavailable.",
  ACCOUNT_CHANGED: "This account changed. Reload its details before trying again.",
  LAST_FOUNDER: "At least one eligible founder must remain.",
  INVALID_ACCOUNT_CHANGE: "Check the selected role and change reason.",
};
const control = "min-h-11 max-w-full rounded border border-current bg-transparent px-3 py-2 text-inherit";
const status = (account: Account) => account.banned ? "Banned" : account.disabled ? "Disabled" : "Active";

async function readReview(query: string, signal: AbortSignal): Promise<Review> {
  const response = await fetch(endpoint + query, { signal, cache: "no-store" });
  if (!response.ok) throw Error("Account information is unavailable.");
  return response.json();
}

export function Accounts() {
  const [review, setReview] = useState<Review | null>(null);
  const [cursors, setCursors] = useState<string[]>([""]);
  const [selected, select] = useState("");
  const [revision, reload] = useState(0);
  const [loadError, setLoadError] = useState("");
  const cursor = cursors.at(-1) ?? "";

  useEffect(() => {
    const controller = new AbortController();
    const query = selected ? "?account=" + encodeURIComponent(selected) : cursor ? "?after=" + encodeURIComponent(cursor) : "";
    readReview(query, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setReview(result);
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) setLoadError(error.message);
      });
    return () => controller.abort();
  }, [cursor, selected, revision]);

  function navigate(action: () => void) {
    setReview(null);
    setLoadError("");
    action();
  }

  if (loadError) return <div><p role="alert">{loadError}</p><button className={control} onClick={() => navigate(() => reload(revision + 1))}>Retry</button></div>;
  if (!review) return <p role="status">Loading accounts…</p>;

  if (selected && review.accounts[0]) {
    return (
      <div className="space-y-4">
        <button className={control} onClick={() => navigate(() => select(""))}>Back to accounts</button>
        <AccountDetail account={review.accounts[0]} review={review} onReload={() => navigate(() => reload(revision + 1))} />
      </div>
    );
  }

  return (
    <>
      {review.accounts.length === 0 && <p>No accounts on this page.</p>}
      <ul className="space-y-2">
        {review.accounts.map((account) => (
          <li key={account.id} className="rounded border border-white/20">
            <button className="grid w-full gap-1 p-3 text-left sm:grid-cols-[2fr_1fr_1fr]" onClick={() => navigate(() => select(account.id))}>
              <span className="break-all">{account.email || account.id}</span>
              <span>{account.role || "Unassigned"}</span>
              <span>{status(account)}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        {cursors.length > 1 && <button className={control} onClick={() => navigate(() => setCursors(cursors.slice(0, -1)))}>Previous page</button>}
        {review.accounts.length === 50 && (
          <button className={control} onClick={() => navigate(() => setCursors([...cursors, review.accounts[49].id]))}>Next page</button>
        )}
      </div>
    </>
  );
}

function AccountDetail({ account, review, onReload }: { account: Account; review: Review; onReload: () => void }) {
  const roleId = useId();
  const [role, setRole] = useState(account.role);
  const [disabled, setDisabled] = useState(account.disabled);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [saving, setSaving] = useState(false);
  const founder = founderRoles.includes(review.actorRole);
  const protectedAccount = founderRoles.includes(account.role) || ["admin", "admin_operator"].includes(account.role);
  const canEdit = review.actorId !== account.id && (founder || !protectedAccount);
  const canChangeRole = [...staffRoles, ...founderRoles, "admin"].includes(account.role);
  const roles = [...new Set([
    account.role,
    ...(canChangeRole ? staffRoles.filter((value) => founder || value !== "admin_operator") : []),
    ...(canChangeRole && founder ? ["admin", "founder_admin"] : []),
  ])];

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setSaving(true);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          account: account.id, expectedRole: account.role, expectedDisabled: account.disabled,
          role, disabled, reason,
        }),
      });
      const result = await response.json();
      if (!response.ok) {
        setError(errors[result.error as string] ?? "The change could not be confirmed. Reload the account before retrying.");
        return;
      }
      setSaved(result.changed ? "Change recorded. Reload to view current access and history." : "This account already has the requested access.");
    } catch {
      setError("The change could not be confirmed. Reload the account before retrying.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-4">
      <h2 className="break-all text-xl">{account.email || account.id}</h2>
      <p>{account.role || "Unassigned"} · {status(account)}</p>
      {canEdit && !saved && (
        <form className="grid max-w-lg gap-3" onSubmit={submit}>
          <div className="grid gap-1">
            {/* Explicit association: a wrapping label would also absorb the selected option's text into the name. */}
            <label htmlFor={roleId}>Role</label>
            <select id={roleId} className={control} value={role} onChange={(event) => setRole(event.target.value)}>
              {roles.map((value) => <option key={value} value={value}>{value || "Unassigned"}</option>)}
            </select>
          </div>
          <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" checked={disabled} onChange={(event) => setDisabled(event.target.checked)} />
            Disable platform access
          </label>
          <label className="grid gap-1">Reason for change
            <textarea className={control} required maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
          </label>
          <button className={control} disabled={saving || !reason.trim() || (role === account.role && disabled === account.disabled)}>
            {saving ? "Saving…" : "Save access change"}
          </button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {saved && <p role="status">{saved}</p>}
      <button className={control} onClick={onReload}>Reload account</button>

      <h3 className="text-lg">Recent governance history</h3>
      {!review.history?.length && <p>No governance changes recorded.</p>}
      <ul className="space-y-3">
        {review.history?.map((entry) => (
          <li key={entry.id} className="break-words rounded border border-white/20 p-3">
            <p>{entry.previous_role || "Unassigned"} ({entry.previous_disabled ? "disabled" : "enabled"}) → {entry.resulting_role || "Unassigned"} ({entry.resulting_disabled ? "disabled" : "enabled"})</p>
            <p>{entry.reason}</p>
            <p className="break-all text-sm"><time dateTime={entry.recorded_at}>{new Date(entry.recorded_at).toLocaleString()}</time> · {entry.actor_id}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
