// Shippo API origin. Production always uses the public Shippo API. An override is accepted
// only for a loopback test double (http://127.0.0.1:<port>), so a misconfigured value can
// never send the Shippo key to another host.
const PRODUCTION_BASE = "https://api.goshippo.com";
const LOOPBACK = /^http:\/\/127\.0\.0\.1:\d{2,5}$/;

export function shippoBaseUrl(override: string | undefined = process.env.SHIPPO_BASE_URL): string {
  const value = (override ?? "").trim().replace(/\/+$/, "");
  return LOOPBACK.test(value) ? value : PRODUCTION_BASE;
}
