import { createPrescription } from "@/lib/actions/prescriptions";
import { IconPlus } from "@/components/icons";
import { SubmitButton } from "@/components/ui/SubmitButton";

// Inicia uma receita (rascunho) e leva ao editor (spec 8.3).
export default function NewPrescriptionButton({
  patientId,
  encounterId,
  size = "sm",
}: {
  patientId: string;
  encounterId?: string;
  size?: "sm" | "md";
}) {
  return (
    <form action={createPrescription}>
      <input type="hidden" name="patientId" value={patientId} />
      {encounterId ? <input type="hidden" name="encounterId" value={encounterId} /> : null}
      <SubmitButton className={`btn ${size === "sm" ? "btn-sm" : ""} btn-outline w-full`} pendingLabel="Abrindo...">
        <IconPlus className="h-4 w-4" /> Nova receita
      </SubmitButton>
    </form>
  );
}
