import { requireUser } from "@/lib/guard";
import { logoutAction } from "@/lib/actions/auth";
import Sidebar from "@/components/Sidebar";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const allowedCaps = user.capabilities;

  return (
    <div className="min-h-screen bg-canvas lg:flex">
      <Sidebar
        user={{ name: user.name, role: user.role, roleName: user.customRoleName, companyName: user.companyName }}
        allowedCaps={allowedCaps}
        logoutAction={logoutAction}
      />
      <main className="min-w-0 flex-1 px-4 py-5 sm:px-6 lg:px-10 lg:py-8">
        <div className="mx-auto w-full max-w-6xl">{children}</div>
      </main>
    </div>
  );
}
