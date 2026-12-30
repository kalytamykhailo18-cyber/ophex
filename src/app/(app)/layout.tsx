import { Suspense } from "react";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/guard";
import { tenantSuspended } from "@/lib/entitlements";
import { logoutAction } from "@/lib/actions/auth";
import { countUnreadNotifications } from "@/lib/notifications-server";
import Sidebar from "@/components/Sidebar";
import TopProgress from "@/components/TopProgress";
import Tour from "@/components/Tour";
import { markWelcomeTourSeen } from "@/lib/actions/tour";
import { ToastProvider } from "@/components/ui/Toast";
import { UnsavedGuardProvider } from "@/components/ui/UnsavedGuard";
import CommandPalette from "@/components/CommandPalette";
import OfflineBanner from "@/components/OfflineBanner";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  // Assinatura suspensa (Fase 7 §6): o inquilino perde o acesso ao app até o
  // operador reativar. Vale para todos os papéis e tem precedência sobre o
  // onboarding. A página /conta-suspensa fica fora deste grupo de layout (sem
  // laço de redirecionamento) e oferece apenas a saída da conta.
  if (await tenantSuspended(user.companyId)) {
    redirect("/conta-suspensa");
  }
  // Porta de entrada do onboarding (Fase 0, §4): enquanto a empresa não concluiu
  // o assistente, o dono/admin é levado a ele. O /onboarding fica fora deste
  // grupo de layout, então não há laço de redirecionamento. Os demais papéis
  // seguem normalmente (não configuram o onboarding).
  if (!user.onboardingComplete && (user.role === "owner" || user.role === "admin")) {
    redirect("/onboarding");
  }
  const allowedCaps = user.capabilities;
  const unreadNotifications = await countUnreadNotifications(user);

  return (
    <ToastProvider>
      <UnsavedGuardProvider>
      <div className="min-h-screen bg-canvas lg:flex">
        <a href="#conteudo" className="skip-link">Pular para o conteúdo</a>
        <Suspense fallback={null}>
          <TopProgress />
        </Suspense>
        <Sidebar
          user={{ name: user.name, role: user.role, roleName: user.customRoleName, companyName: user.companyName }}
          allowedCaps={allowedCaps}
          unreadNotifications={unreadNotifications}
          logoutAction={logoutAction}
        />
        <main id="conteudo" tabIndex={-1} className="min-w-0 flex-1 px-4 py-5 outline-none sm:px-6 lg:px-10 lg:py-8">
          <div className="mx-auto w-full max-w-6xl">{children}</div>
        </main>
      </div>
      <Tour initiallySeen={user.welcomeTourSeen} markSeenAction={markWelcomeTourSeen} />
      <CommandPalette allowedCaps={allowedCaps} role={user.role} />
      <OfflineBanner />
      </UnsavedGuardProvider>
    </ToastProvider>
  );
}
