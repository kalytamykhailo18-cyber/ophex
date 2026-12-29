import { logoutAction } from "@/lib/actions/auth";
import { IconActivity } from "@/components/icons";
import { SubmitButton } from "@/components/ui/SubmitButton";

export default function OnboardingLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-canvas">
      <header className="flex items-center justify-between border-b border-line bg-surface px-6 py-4">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand text-white">
            <IconActivity className="h-4 w-4" />
          </span>
          <span className="font-display text-base font-extrabold tracking-tight text-ink">Ophex</span>
        </div>
        <form action={logoutAction}>
          <SubmitButton className="btn btn-ghost btn-sm" pendingLabel="Saindo...">Sair</SubmitButton>
        </form>
      </header>
      <main className="mx-auto w-full max-w-2xl px-4 py-8 sm:px-6 sm:py-12">{children}</main>
    </div>
  );
}
