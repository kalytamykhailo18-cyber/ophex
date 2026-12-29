import { startEncounter } from "@/lib/actions/encounters";
import { IconPlus } from "@/components/icons";
import { SubmitButton } from "@/components/ui/SubmitButton";

// Inicia um atendimento estruturado (rascunho) e leva ao editor (spec 8.2).
export default function StartEncounterButton({
  patientId,
  appointmentId,
}: {
  patientId: string;
  appointmentId?: string;
}) {
  return (
    <form action={startEncounter}>
      <input type="hidden" name="patientId" value={patientId} />
      {appointmentId ? <input type="hidden" name="appointmentId" value={appointmentId} /> : null}
      <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Iniciando...">
        <IconPlus className="h-4 w-4" /> Iniciar atendimento
      </SubmitButton>
    </form>
  );
}
