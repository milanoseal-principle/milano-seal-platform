import { notFound } from "next/navigation";
import { DashboardPageHeader } from "@/components/dashboard/system/DashboardPageHeader";
import { requireOperatorApiAccess } from "@/lib/auth/operatorApiAccess";
import { canReviewSignInAccounts } from "@/lib/auth/accountGovernanceRoles";
import { Accounts } from "./Accounts";

export default async function AccountGovernancePage() {
  const access = await requireOperatorApiAccess();
  if (!access.ok || !canReviewSignInAccounts(access.role)) {
    notFound();
  }

  return (
    <div className="space-y-5">
      <DashboardPageHeader title="Account governance" description="Review sign-in accounts and record authorized access changes." />
      <Accounts />
    </div>
  );
}
