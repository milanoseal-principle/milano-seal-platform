'use client';

import { useEffect, useState } from 'react';
import { usePortal } from './portal-context';

type NotificationRow = {
  id: string;
  subject: string | null;
  delivery_status: string | null;
};

function MatterNotificationHistory({ matterId }: { matterId: string }) {
  const [result, setResult] = useState<{ rows: NotificationRow[] } | { error: true } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/portal/me/notifications?deal_id=${encodeURIComponent(matterId)}`, {
      cache: 'no-store',
      signal: controller.signal,
    }).then(async (response) => {
      if (!response.ok) throw new Error('NOTIFICATION_STATUS_UNAVAILABLE');
      const body = await response.json();
      if (!Array.isArray(body.notifications)) throw new Error('NOTIFICATION_STATUS_UNAVAILABLE');
      if (!controller.signal.aborted) setResult({ rows: body.notifications });
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ error: true });
    });
    return () => controller.abort();
  }, [matterId]);

  if (!result) return <p role="status">Loading notification history…</p>;
  if ('error' in result) return <p role="alert">Delivery status is unavailable. Contact your coordinator if a message is missing.</p>;
  if (!result.rows.length) return <p>No recent email delivery records for this Matter and recipient.</p>;

  return (
    <ul className="space-y-2">
      {result.rows.map((row) => {
        const status = row.delivery_status ?? 'unknown';
        return (
          <li key={row.id} className="break-words">
            <span>{row.subject ?? 'Matter notification'}</span>{' · '}
            <strong>{status.replaceAll('_', ' ')}</strong>
            {['failed', 'bounced', 'complained', 'suppressed', 'unknown'].includes(status) && (
              <p>Contact your coordinator if you need this message. You can review your Matter here.</p>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export default function ClientNotificationLog() {
  const { deal } = usePortal();
  if (!deal?.id) return null;

  return (
    <section className="my-6 rounded-2xl border border-[#C6A55A]/20 p-4 text-sm text-white/70">
      <h2 className="font-serif text-xl text-[#F6F1E6]">Notification delivery</h2>
      <p className="my-2">Provider acceptance is separate from delivery. Your current Matter details remain available in this portal.</p>
      <MatterNotificationHistory key={deal.id} matterId={deal.id} />
    </section>
  );
}
