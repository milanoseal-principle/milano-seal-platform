import { requireDashboardAccess } from "@/lib/dashboardAuth";
import { FounderCommandCenter } from "@/components/founder/FounderCommandCenter";
import { loadFounderMatterStateSnapshot } from "@/lib/intelligence/enterprise/server/founderMatterSource";
import { loadFinancialPortfolio } from "@/lib/financial/loadPortfolio";
import { FinancialPortfolio } from "@/components/founder/FinancialPortfolio";
import { loadFounderOrganizationSnapshot } from "@/lib/intelligence/enterprise/server/founderOrganizationSource";
import { loadFounderRelationshipSnapshot } from "@/lib/intelligence/enterprise/server/founderRelationshipSource";
import { loadFounderCapacitySnapshot } from "@/lib/intelligence/enterprise/server/founderCapacitySource";
import { loadFounderIntegrationSnapshot } from "@/lib/intelligence/enterprise/server/founderIntegrationSource";
export const dynamic = "force-dynamic";
export const metadata = { title: "Founder OS — The Milano Seal™", robots: { index: false } };
export default async function FounderDashboardPage() { await requireDashboardAccess(); const [matterState, portfolio, organizations, relationship, capacity, integration] = await Promise.all([loadFounderMatterStateSnapshot(30), loadFinancialPortfolio(), loadFounderOrganizationSnapshot(30), loadFounderRelationshipSnapshot(30), loadFounderCapacitySnapshot(30), loadFounderIntegrationSnapshot()]); return <main className="min-h-screen bg-[#05070b] px-4 py-8 text-white sm:px-6 lg:px-10 pb-[calc(2rem+env(safe-area-inset-bottom))]"><div className="mx-auto max-w-7xl"><FounderCommandCenter matterState={matterState} organizations={organizations} relationship={relationship} capacity={capacity} integration={integration} financialAuthority="financial_portfolio" /><FinancialPortfolio snapshot={portfolio} /></div></main>; }
