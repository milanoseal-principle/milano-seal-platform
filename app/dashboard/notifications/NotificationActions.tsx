"use client";

import { useActionState } from "react";
import { manageNotification } from "./actions";

export function NotificationActions({ id, refresh, reconcile, retry }: {
  id: string;
  refresh: boolean;
  reconcile: boolean;
  retry: boolean;
}) {
  const [message, submit, pending] = useActionState(manageNotification.bind(null, id), "");

  return (
    <form action={submit} className="mt-3 space-y-2 text-xs">
      {reconcile && (
        <label className="block">
          Resend message ID
          <input name="providerId" required className="mt-1 block min-h-11 w-full rounded border border-white/20 bg-black px-2 text-white" />
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        {([
          [refresh, "refresh", "Refresh Resend status"],
          [reconcile, "reconcile", "Correlate original send"],
          [retry, "retry", "Retry eligible send"],
        ] as const).map(([visible, value, label]) => visible && (
          <button key={value} name="operation" value={value} disabled={pending}
            className="min-h-11 rounded border border-current/30 px-3 disabled:opacity-50">
            {label}
          </button>
        ))}
      </div>
      <p role="status">{pending ? "Checking notification evidence…" : message}</p>
    </form>
  );
}
