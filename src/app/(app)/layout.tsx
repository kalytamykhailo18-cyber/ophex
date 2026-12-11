import { redirect } from "next/navigation";
import { requireUser } from "@/lib/guard";
import { logoutAction } from "@/lib/actions/auth";
import { countUnreadNotifications } from "@/lib/notifications-server";
import Sidebar from "@/components/Sidebar";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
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
    <div className="min-h-screen bg-canvas lg:flex">
      <Sidebar
        user={{ name: user.name, role: user.role, roleName: user.customRoleName, companyName: user.companyName }}
        allowedCaps={allowedCaps}
        unreadNotifications={unreadNotifications}
        logoutAction={logoutAction}
      />
      <main className="min-w-0 flex-1 px-4 py-5 sm:px-6 lg:px-10 lg:py-8">
        <div className="mx-auto w-full max-w-6xl">{children}</div>
      </main>
    </div>
  );
}
