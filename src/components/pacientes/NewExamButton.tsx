import { createExamRequest } from "@/lib/actions/exams";
import { IconPlus } from "@/components/icons";
import { SubmitButton } from "@/components/ui/SubmitButton";

// Inicia um pedido de exame e leva ao editor (spec 8.4).
export default function NewExamButton({ patientId, encounterId }: { patientId: string; encounterId?: string }) {
  return (
    <form action={createExamRequest}>
      <input type="hidden" name="patientId" value={patientId} />
      {encounterId ? <input type="hidden" name="encounterId" value={encounterId} /> : null}
      <SubmitButton className="btn btn-sm btn-outline w-full" pendingLabel="Abrindo...">
        <IconPlus className="h-4 w-4" /> Novo pedido de exame
      </SubmitButton>
    </form>
  );
}
