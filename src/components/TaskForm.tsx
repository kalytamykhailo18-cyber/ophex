"use client";

import { SubmitButton } from "@/components/ui/SubmitButton";
import { FieldError } from "@/components/ui/FieldError";
import { useInlineValidation } from "@/components/ui/useInlineValidation";
import AutofocusHashTarget from "@/components/ui/AutofocusHashTarget";
import { taskPriorityLabel, taskTypeLabel } from "@/lib/tasks";

type Person = { id: string; name: string };

// Formulário de criação de tarefa (fluxo diário da secretária/equipe). Extraído
// para cliente para ganhar validação inline (§136) — antes dependia só do
// `required` nativo (balão do navegador, inconsistente). Espelha createTask:
// título obrigatório; clínica obrigatória quando há mais de uma.
export default function TaskForm({
  action,
  manage,
  teammates,
  teamList,
  userId,
  showClinic,
  clinicList,
}: {
  action: (formData: FormData) => void | Promise<void>;
  manage: boolean;
  teammates: Person[];
  teamList: Person[];
  userId: string;
  showClinic: boolean;
  clinicList: Person[];
}) {
  const v = useInlineValidation({
    title: (val) => (val.trim().length < 2 ? "Dê um título à tarefa (ao menos 2 caracteres)." : null),
    ...(showClinic ? { clinicId: (val: string) => (val ? null : "Escolha a clínica.") } : {}),
  });

  return (
    <form
      ref={v.formRef}
      action={action}
      id="novo"
      noValidate
      onSubmit={(e) => { if (!v.validateAll()) e.preventDefault(); }}
      className="card card-pad mb-5 scroll-mt-24"
    >
      <AutofocusHashTarget id="novo" />
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-[14rem] flex-1">
          <label className="label" htmlFor="task-title">Nova tarefa</label>
          <input id="task-title" name="title" {...v.fieldProps("title")} className="input" placeholder="Ex.: Retornar ligação para a paciente sobre o resultado" />
          <FieldError id={v.errorId("title")} message={v.errorFor("title")} />
        </div>
        <div>
          <label className="label">Prazo</label>
          <input name="dueAt" type="datetime-local" className="input" />
        </div>
        <div>
          <label className="label">Prioridade</label>
          <select name="priority" defaultValue="normal" className="select">
            {Object.entries(taskPriorityLabel).map(([k, val]) => <option key={k} value={k}>{val}</option>)}
          </select>
        </div>
        <div>
          <label className="label">Tipo</label>
          <select name="type" defaultValue="internal" className="select">
            {Object.entries(taskTypeLabel).map(([k, val]) => <option key={k} value={k}>{val}</option>)}
          </select>
        </div>
        {manage ? (
          <div>
            <label className="label">Responsável</label>
            <select name="assigneeId" defaultValue={userId} className="select">
              <option value="">Sem responsável</option>
              {teammates.map((m) => <option key={m.id} value={m.id}>{m.id === userId ? `${m.name} (eu)` : m.name}</option>)}
              {teamList.length > 0 ? (
                <optgroup label="Equipes">
                  {teamList.map((t) => <option key={t.id} value={`team:${t.id}`}>{t.name}</option>)}
                </optgroup>
              ) : null}
            </select>
          </div>
        ) : null}
        {showClinic ? (
          <div>
            <label className="label" htmlFor="task-clinic">Clínica</label>
            <select id="task-clinic" name="clinicId" {...v.fieldProps("clinicId")} defaultValue="" className="select">
              <option value="">— Clínica —</option>
              {clinicList.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <FieldError id={v.errorId("clinicId")} message={v.errorFor("clinicId")} />
          </div>
        ) : null}
        <SubmitButton className="btn btn-primary" pendingLabel="Adicionando...">Adicionar</SubmitButton>
      </div>
    </form>
  );
}
