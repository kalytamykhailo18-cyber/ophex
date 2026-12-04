import { requireUser } from "@/lib/guard";
import { logoutAction } from "@/lib/actions/auth";
import Sidebar from "@/components/Sidebar";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();

  return (
    <div className="flex min-h-screen bg-canvas">
      <Sidebar
        user={{ name: user.name, role: user.role, companyName: user.companyName }}
        logoutAction={logoutAction}
      />
      <main className="min-w-0 flex-1 px-6 py-8 lg:px-10">
        <div className="mx-auto w-full max-w-6xl">{children}</div>
      </main>
    </div>
  );
}
