/** Isolated development only. Hosted checkout does not use the draft policy. */
export function localApprovedCheckoutEnabled(): boolean {
  return process.env.MS_LOCAL_APPROVED_CHECKOUT === "true"
    && process.env.NODE_ENV !== "production"
    && /^http:\/\/(?:localhost|127[.]0[.]0[.]1):[0-9]+\/?$/.test(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "");
}

/** Hosted activation is explicit and is checked against the schema at build time. */
export function approvedCheckoutEnabled(): boolean {
  return localApprovedCheckoutEnabled() || (
    process.env.MS_HOSTED_APPROVED_CHECKOUT === "true"
    && process.env.VERCEL_ENV === "production"
    && process.env.NODE_ENV === "production"
  );
}
