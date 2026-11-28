/** Isolated development only. Hosted checkout does not use the draft policy. */
export function localApprovedCheckoutEnabled(): boolean {
  return process.env.MS_LOCAL_APPROVED_CHECKOUT === "true"
    && process.env.NODE_ENV !== "production"
    && /^http:\/\/(?:localhost|127[.]0[.]0[.]1):[0-9]+\/?$/.test(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "");
}
