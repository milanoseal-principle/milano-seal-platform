/**
 * Roles that may record credential, commission, compliance and Tool Belt verification, or change
 * a partner's standing. These decide routing eligibility, so execution and operations
 * coordinators are excluded.
 */
export const ALLIANCE_VERIFICATION_ROLES = new Set(["founder", "founder_admin", "admin", "admin_operator", "owner"]);

export const canVerifyAlliance = (role: string | null | undefined) => ALLIANCE_VERIFICATION_ROLES.has(String(role ?? ""));
