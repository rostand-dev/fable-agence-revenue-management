import { IdleGuard } from "@/components/IdleGuard";
import { FlashNotice } from "@/components/FlashNotice";
import { Shell } from "@/components/Shell";
import { NavProgress } from "@/components/NavProgress";
import { NavScreen } from "@/components/NavScreen";
import { requireUser } from "@/lib/auth";
import { menuPropertyList, openCount } from "@/lib/queries";
import { openAlertCount } from "@/lib/services/execution-alerts";
import { isLlmAdmin } from "@/lib/llm-registry/admin";
import { pendingPriceCount } from "@/lib/llm-registry/price-validation";
import { idleMsFromEnv } from "@/lib/session-policy";
import { demoReadonly, demoSignupUrl } from "@/lib/demo-mode";
import { RightsProvider } from "@/components/Rights";
import { getViewContext } from "@/lib/view-mode";
import { JobsPanel, JobsProvider } from "@/components/Jobs";
import { jobsPollMs } from "@/lib/jobs/config";
import { jobsFor } from "@/lib/services/jobs";

export const dynamic = "force-dynamic";
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const [open, alerts, properties, prices, view, jobs] = await Promise.all([openCount(user.tenantId), openAlertCount(user.tenantId), menuPropertyList(user.tenantId), pendingPriceCount(), getViewContext(), jobsFor(user.tenantId, user.id)]);
  return <RightsProvider role={user.role}><JobsProvider initial={jobs} pollMs={jobsPollMs()}><IdleGuard idleMs={idleMsFromEnv()} /><FlashNotice /><NavProgress /><Shell open={open} alerts={alerts} prices={prices} pricesDecide={isLlmAdmin(user.email)} properties={properties} demo={demoReadonly()} exitHref={demoSignupUrl() ?? "/demo"} pocket={view.mode === "poche"}><JobsPanel /><NavScreen>{children}</NavScreen></Shell></JobsProvider></RightsProvider>;
}
