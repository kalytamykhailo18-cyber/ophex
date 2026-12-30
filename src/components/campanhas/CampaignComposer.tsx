"use client";

// Fase 5 §5.2 — Compositor de campanha. Escolhe o público, o canal e a mensagem.
// WhatsApp exige um modelo aprovado (regra da Meta); e-mail pede assunto e corpo.
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createAndSendCampaign } from "@/lib/actions/campaigns";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";
import { useUnsavedGuard } from "@/components/ui/UnsavedGuard";

export default function CampaignComposer({
  segments,
  templates,
  preselectSegmentId,
}: {
  segments: { id: string; name: string; count: number }[];
  templates: { id: string; name: string; bodyText: string }[];
  preselectSegmentId?: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [channel, setChannel] = useState<"whatsapp" | "email">("whatsapp");
  const [templateId, setTemplateId] = useState<string>(templates[0]?.id ?? "");
  const [segmentId, setSegmentId] = useState<string>(preselectSegmentId ?? "");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [dirty, setDirty] = useState(false);
  // Enviar agora vs. agendar para depois (§5.2): o motor dispara no horário.
  const [sendMode, setSendMode] = useState<"now" | "schedule">("now");
  const [scheduleAt, setScheduleAt] = useState("");
  const formRef = useRef<HTMLFormElement>(null);
  // Guarda contra sair com uma campanha meio-montada; inerte durante o envio
  // (o próprio disparo navega para a campanha criada).
  useUnsavedGuard(dirty && !sending);
  const noTemplates = templates.length === 0;
  const tplBody = templates.find((t) => t.id === templateId)?.bodyText ?? "";
  const selectedSegment = segments.find((s) => s.id === segmentId);
  const segmentName = selectedSegment?.name;
  const recipientCount = selectedSegment?.count;
  const recipients = (n: number) => `${n} ${n === 1 ? "paciente" : "pacientes"}`;

  // Piso do seletor de horário: agora (não dá para agendar no passado). Recalcula
  // a cada render — serve só de validação nativa (min) para o campo.
  const pad = (n: number) => String(n).padStart(2, "0");
  const toLocalInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const minLocal = toLocalInput(new Date());
  // Teto de 60 dias, igual ao MAX_SCHEDULE_DAYS do servidor: sem este `max`, agendar
  // além disso passava na validação nativa mas o servidor retornava sem redirecionar,
  // e o diálogo ficava preso em "enviando" para sempre. O max espelha a regra do
  // servidor para o reportValidity barrar antes de abrir o diálogo.
  const maxLocal = toLocalInput(new Date(Date.now() + 60 * 24 * 3600 * 1000));
  const scheduleLabel = sendMode === "schedule" && scheduleAt ? new Date(scheduleAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : null;

  // Disparar uma campanha é irreversível e alcança muitos pacientes de uma vez,
  // então pedimos confirmação (§137) em vez de enviar num clique. As validações
  // nativas (campos obrigatórios, horário futuro) rodam antes de abrir o diálogo.
  function askToSend() {
    const form = formRef.current;
    if (!form) return;
    if (!form.reportValidity()) return;
    setConfirmOpen(true);
  }

  return (
    <form ref={formRef} onSubmit={(e) => e.preventDefault()} onChange={() => { if (!dirty) setDirty(true); }} className="card card-pad space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label">Nome da campanha</label>
          <input name="name" required className="input" placeholder="Ex.: Convite de retorno — convênio" />
        </div>
        <div>
          <label className="label">Público</label>
          <select name="segmentId" required value={segmentId} onChange={(e) => setSegmentId(e.target.value)} className="select">
            <option value="">Escolha um público</option>
            {segments.map((s) => <option key={s.id} value={s.id}>{s.name} ({recipients(s.count)})</option>)}
          </select>
          {selectedSegment ? (
            recipientCount === 0 ? (
              <p className="mt-1 text-xs text-warn" data-recipient-count>Este público não tem nenhum contato elegível agora. Nada seria enviado.</p>
            ) : (
              <p className="mt-1 text-xs text-muted" data-recipient-count>Alcança <strong className="text-ink">{recipients(recipientCount ?? 0)}</strong> elegíveis agora (descadastrados já excluídos).</p>
            )
          ) : null}
        </div>
      </div>

      <div>
        <span className="label">Canal</span>
        <input type="hidden" name="channel" value={channel} />
        <div className="seg" role="group" aria-label="Canal" data-channel>
          <button
            type="button"
            onClick={() => { setChannel("whatsapp"); if (!dirty) setDirty(true); }}
            aria-pressed={channel === "whatsapp"}
            data-active={channel === "whatsapp"}
            data-channel-opt="whatsapp"
            className="seg-item"
          >
            WhatsApp
          </button>
          <button
            type="button"
            onClick={() => { setChannel("email"); if (!dirty) setDirty(true); }}
            aria-pressed={channel === "email"}
            data-active={channel === "email"}
            data-channel-opt="email"
            className="seg-item"
          >
            E-mail
          </button>
        </div>
      </div>

      {channel === "whatsapp" ? (
        <div className="space-y-3">
          {noTemplates ? (
            <p className="rounded-xl border border-warn/30 bg-warn-50 p-3 text-sm text-warn">
              Para enviar por WhatsApp fora da janela de 24h, a Meta exige um modelo aprovado. Cadastre e aprove um modelo de marketing antes de disparar.
            </p>
          ) : (
            <>
              <div>
                <label className="label">Modelo aprovado (WhatsApp)</label>
                <select name="templateId" value={templateId} onChange={(e) => setTemplateId(e.target.value)} className="select">
                  {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </div>
              <div>
                <label className="label">Mensagem</label>
                <textarea name="body" required rows={4} className="input" defaultValue={tplBody} key={templateId} placeholder="Use {nome} para o primeiro nome do paciente" />
                <p className="mt-1 text-xs text-faint">Dica: use {"{nome}"} para o primeiro nome do contato e {"{agendamento}"} para inserir o link de agendamento online da unidade (quando ativo).</p>
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <div>
            <label className="label">Assunto</label>
            {/* required: o servidor recusa e-mail sem assunto/corpo (retorna sem
                redirecionar). Sem estes required, o envio ficava preso em "enviando". */}
            <input name="subject" required className="input" placeholder="Assunto do e-mail" />
          </div>
          <div>
            <label className="label">Mensagem</label>
            <textarea name="body" required rows={4} className="input" placeholder="Use {nome} para o primeiro nome do paciente" />
          </div>
          <p className="rounded-xl border border-line bg-surface-2 p-3 text-xs text-muted">
            O envio por e-mail depende de um provedor de disparo contratado. A campanha é registrada e os destinatários calculados; a entrega efetiva fica em espera até a contratação.
          </p>
        </div>
      )}

      <div className="space-y-3 border-t border-line pt-4">
        <div>
          <span className="label">Quando enviar</span>
          <div className="seg" role="group" aria-label="Quando enviar" data-send-mode>
            <button
              type="button"
              onClick={() => setSendMode("now")}
              aria-pressed={sendMode === "now"}
              data-active={sendMode === "now"}
              data-mode="now"
              className="seg-item"
            >
              Enviar agora
            </button>
            <button
              type="button"
              onClick={() => { setSendMode("schedule"); if (!dirty) setDirty(true); }}
              aria-pressed={sendMode === "schedule"}
              data-active={sendMode === "schedule"}
              data-mode="schedule"
              className="seg-item"
            >
              Agendar
            </button>
          </div>
        </div>

        {sendMode === "schedule" ? (
          <div className="anim-field max-w-xs">
            <label className="label" htmlFor="campaign-schedule-at">Data e hora do disparo</label>
            <input
              id="campaign-schedule-at"
              type="datetime-local"
              name="scheduledAt"
              required
              min={minLocal}
              max={maxLocal}
              value={scheduleAt}
              onChange={(e) => setScheduleAt(e.target.value)}
              className="input"
              data-schedule-at
            />
            <p className="mt-1 text-xs text-faint">A campanha fica agendada e dispara sozinha nesse horário. Você pode cancelá-la antes.</p>
          </div>
        ) : null}

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={askToSend}
            aria-haspopup="dialog"
            className="btn btn-primary"
            disabled={(channel === "whatsapp" && noTemplates) || sending || recipientCount === 0}
            title={recipientCount === 0 ? "O público selecionado não tem contatos elegíveis" : undefined}
            data-send-campaign
          >
            {sendMode === "schedule" ? "Agendar envio" : "Enviar agora"}
          </button>
          <span className="text-xs text-faint">Contatos descadastrados são sempre excluídos do envio.</span>
        </div>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        pending={sending}
        title={sendMode === "schedule" ? "Agendar esta campanha?" : "Enviar a campanha agora?"}
        description={
          sendMode === "schedule" ? (
            <>
              A campanha será agendada {segmentName ? <>para o público <strong>{segmentName}</strong></> : "para o público selecionado"}
              {recipientCount != null ? <> (<strong>{recipients(recipientCount)}</strong> elegíveis agora, recalculados no disparo)</> : null} por{" "}
              {channel === "whatsapp" ? "WhatsApp" : "e-mail"} e dispara sozinha {scheduleLabel ? <>em <strong>{scheduleLabel}</strong></> : "no horário escolhido"}.
              Você pode cancelá-la até lá. Contatos descadastrados são sempre excluídos.
            </>
          ) : (
            <>
              A campanha será disparada {segmentName ? <>para o público <strong>{segmentName}</strong></> : "para o público selecionado"}
              {recipientCount != null ? <> (<strong>{recipients(recipientCount)}</strong> elegíveis agora)</> : null} por{" "}
              {channel === "whatsapp" ? "WhatsApp" : "e-mail"} assim que você confirmar. O envio não pode ser cancelado depois de iniciado.
              Contatos descadastrados são sempre excluídos.
            </>
          )
        }
        confirmLabel={sendMode === "schedule" ? "Agendar" : "Enviar agora"}
        cancelLabel="Revisar"
        onConfirm={async () => {
          const form = formRef.current;
          if (!form) return;
          setSending(true);
          // Chama a ação diretamente para LER o resultado (o cliente não usa o
          // binding <form action> justamente para poder ramificar: sucesso navega,
          // recusa mostra o motivo e reabre o formulário — sem pendurar a tela, e
          // sem o reset automático do React 19 apagar o que foi preenchido).
          let res: Awaited<ReturnType<typeof createAndSendCampaign>>;
          try {
            res = await createAndSendCampaign(new FormData(form));
          } catch {
            setSending(false);
            setConfirmOpen(false);
            toast.error("Não foi possível concluir o envio agora. Tente novamente.");
            return;
          }
          if (res.ok) {
            setDirty(false); // envio concluído: libera o guarda de "não salvo"
            if (typeof window !== "undefined") window.dispatchEvent(new Event("ophex:nav-start"));
            router.push(`/campanhas/${res.id}`);
            // mantém `sending` até a navegação desmontar o formulário
          } else {
            setSending(false);
            setConfirmOpen(false);
            toast.error(res.error);
          }
        }}
        onClose={() => {
          if (!sending) setConfirmOpen(false);
        }}
      />
    </form>
  );
}
