import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { User } from '@supabase/supabase-js';
import { resolveServerRole } from '../../lib/auth/server-role';

const session: User = { id: 'operator-id', app_metadata: { role: 'admin_operator' }, user_metadata: {}, aud: 'authenticated', created_at: '2026-01-01T00:00:00Z' };
const result = (user: User | null, error: unknown = null) => async () => ({ data: { user }, error });

test('authoritative disable, removal and demotion override a stale privileged session', async () => {
  for (const metadata of [{ role: 'admin_operator', disabled: true }, {}, { role: '' }]) {
    assert.equal(await resolveServerRole(session, result({ ...session, app_metadata: metadata })), '');
  }
  assert.equal(await resolveServerRole(session, result({ ...session, app_metadata: { role: 'client' } })), 'client');
});

test('deleted, banned and mismatched identities cannot inherit a session role', async () => {
  assert.equal(await resolveServerRole(session, result(null)), '');
  assert.equal(await resolveServerRole(session, result({ ...session, id: 'another-user' })), '');
  for (const banned_until of ['2999-01-01T00:00:00Z', 'invalid']) {
    assert.equal(await resolveServerRole(session, result({ ...session, banned_until } as User)), '');
  }
});

test('lookup errors and outages fail closed; successful current roles remain available', async () => {
  assert.equal(await resolveServerRole(session, result(null, new Error('unavailable'))), '');
  assert.equal(await resolveServerRole(session, async () => { throw new Error('offline'); }), '');
  assert.equal(await resolveServerRole(session, result(session)), 'admin_operator');
  assert.equal(await resolveServerRole({ ...session, app_metadata: { disabled: true } }, result(session)), '');
});

test('no API route or portal guard uses the session-only readAppRole for authorization', async () => {
  const { execFileSync } = await import('node:child_process');
  const hits = execFileSync('git', ['grep', '-l', 'readAppRole(', '--', 'app', 'lib'], { encoding: 'utf8' }).split('\n').filter(Boolean)
    .filter(file => file !== 'lib/auth/server-role.ts');
  assert.deepEqual(hits, []);
});

test('API routes resolve authorization roles authoritatively, never from session metadata alone', async () => {
  const { readdirSync, readFileSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name === 'route.ts') files.push(path);
    }
  };
  walk(join('app', 'api'));
  // Reads that are not authorization decisions about the caller:
  // debug/session reports the session claim; professionals/activate inspects
  // the role of the account being provisioned (not the operator's own role).
  const allowed: Record<string, RegExp> = {
    [join('app', 'api', 'debug', 'session', 'route.ts')]: /user\.app_metadata\?\.role/g,
    [join('app', 'api', 'admin', 'professionals', '[id]', 'activate', 'route.ts')]: /(?:linkedUser|invited\.user)\.app_metadata\?\.role|stamps app_metadata\.role/g,
    [join('app', 'api', 'auth', 'signup', 'route.ts')]: /stamps app_metadata\.role/g,
  };
  const offenders = files.filter(file => {
    let source = readFileSync(file, 'utf8');
    if (allowed[file]) source = source.replace(allowed[file], '');
    return /\b(?:user|operator)\??\.app_metadata\??\.role\b/.test(source);
  });
  assert.deepEqual(offenders, [], 'use resolveServerRole(user) so disabled and banned accounts are denied');
});

test('every /api/admin handler authorizes in-route (the proxy alone does not deny banned accounts)', async () => {
  const { readdirSync, readFileSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name === 'route.ts') files.push(path);
    }
  };
  walk(join('app', 'api', 'admin'));
  // Shared guards that resolve the role authoritatively (resolveServerRole underneath).
  const guard = /requireOperatorApiAccess\(|resolveServerRole\(|certificationActor\(|requireDashboardAccess\(|requireBindingAdmin\(|requireSeoControlApiAccess\(|requireAccountGovernor\(|authorize\(/;
  // Permanently disabled or retired endpoints that authorize nothing and never mutate.
  const inert = new Set([
    join('app', 'api', 'admin', 'matters', '[id]', 'confirm-payment', 'route.ts'),
    join('app', 'api', 'admin', 'discounts', 'comp-clear', 'route.ts'),
  ]);
  const unguarded = files.filter(file => !inert.has(file) && !guard.test(readFileSync(file, 'utf8')));
  assert.deepEqual(unguarded, []);
});
