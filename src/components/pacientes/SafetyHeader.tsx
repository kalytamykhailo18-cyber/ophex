import { IconActivity, IconHeart } from "@/components/icons";

// Cabeçalho de segurança clínica fixo (spec 8.0): identidade, alertas de alergia
// (que não podem ser roladas para fora), risco, seguro e contexto de menor/LGPD.
// Reusado no prontuário (8.1) e no editor de atendimento (8.2).

function initials(name: string) {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p[p.length - 1]?.[0] ?? "")).toUpperCase();
}
function ageFrom(birth: string | null): number | null {
  if (!birth) return null;
  const b = new Date(birth);
  if (Number.isNaN(b.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - b.getFullYear();
  const m = now.getMonth() - b.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < b.getDate())) age--;
  return age >= 0 && age < 150 ? age : null;
}
function splitList(s: string | null): string[] {
  if (!s) return [];
  return s.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
}
const sexLabel: Record<string, string> = {
  female: "Feminino",
  male: "Masculino",
  other: "Outro",
  unspecified: "Sexo não informado",
};

export type SafetyPatient = {
  name: string;
  sex: string;
  birthDate: string | null;
  allergies: string | null;
  riskFlags: string | null;
  payerType: string;
  insuranceName: string | null;
  responsibleName: string | null;
  responsiblePhone: string | null;
  consentStatus: string;
  clinicName: string;
};

export default function SafetyHeader({
  patient,
  right,
}: {
  patient: SafetyPatient;
  right?: React.ReactNode;
}) {
  const age = ageFrom(patient.birthDate);
  const isMinor = (age !== null && age < 18) || Boolean(patient.responsibleName);
  const allergyList = splitList(patient.allergies);
  const riskList = splitList(patient.riskFlags);

  return (
    <div className="sticky top-0 z-20 -mx-1 mb-5 space-y-2 bg-surface/95 px-1 pt-1 pb-2 backdrop-blur">
      {allergyList.length > 0 ? (
        <div className="flex items-start gap-2 rounded-xl border border-danger-50 bg-danger-50 px-4 py-2.5 text-danger">
          <IconHeart className="mt-0.5 h-5 w-5 shrink-0" />
          <div>
            <div className="text-sm font-bold uppercase tracking-wide">Alergias</div>
            <div className="text-sm font-medium">{allergyList.join(" · ")}</div>
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-line bg-surface-2 px-4 py-2 text-xs text-muted">
          Sem alergias registradas. Confirme com o paciente e registre no cabeçalho de segurança.
        </div>
      )}

      <div className="card card-pad">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-4">
            <span className="avatar h-14 w-14 text-lg">{initials(patient.name)}</span>
            <div>
              <h1 className="page-title">{patient.name}</h1>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
                <span className="text-faint">{sexLabel[patient.sex] ?? sexLabel.unspecified}</span>
                {patient.birthDate ? (
                  <span className="text-faint">
                    {new Date(patient.birthDate).toLocaleDateString("pt-BR", { timeZone: "UTC" })}
                    {age !== null ? ` (${age} anos)` : ""}
                  </span>
                ) : (
                  <span className="text-faint">Data de nascimento não informada</span>
                )}
                <span className="inline-flex items-center gap-1">
                  <IconActivity className="h-4 w-4 text-faint" /> {patient.clinicName}
                </span>
                <span className="badge badge-muted">
                  {patient.payerType === "insurance" ? `Convênio${patient.insuranceName ? ` · ${patient.insuranceName}` : ""}` : "Particular"}
                </span>
              </div>
            </div>
          </div>
          {right}
        </div>

        {riskList.length > 0 ? (
          <div className="mt-3 flex flex-wrap gap-2 border-t border-line pt-3">
            {riskList.map((r) => (
              <span key={r} className="badge badge-warn">{r}</span>
            ))}
          </div>
        ) : null}

        {isMinor ? (
          <div className="mt-3 rounded-lg border border-line bg-surface-2 px-3 py-2 text-xs text-muted">
            Paciente menor de idade. Responsável: {patient.responsibleName ?? "não informado"}
            {patient.responsiblePhone ? ` · ${patient.responsiblePhone}` : ""}.
          </div>
        ) : null}

        {patient.consentStatus === "withdrawn" ? (
          <div className="mt-3 rounded-lg border border-warn-100 bg-warn-50 px-3 py-2 text-xs text-warn">
            Consentimento retirado (LGPD): mensagens ao paciente estão bloqueadas. O prontuário segue acessível à equipe clínica.
          </div>
        ) : null}
      </div>
    </div>
  );
}
