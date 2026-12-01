export const ACCOUNT_GOVERNANCE_FOUNDER_ROLES = ["founder", "founder_admin", "owner"];
export const ACCOUNT_GOVERNANCE_STAFF_ROLES = ["operator", "admin_operator", "va", "virtual_assistant"];

export function canReviewSignInAccounts(role: string | undefined) {
  return role === "admin" || (role !== undefined && ACCOUNT_GOVERNANCE_FOUNDER_ROLES.includes(role));
}
