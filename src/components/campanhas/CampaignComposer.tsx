"use client";

// Fase 5 §5.2 — Compositor de campanha. Escolhe o público, o canal e a mensagem.
// WhatsApp exige um modelo aprovado (regra da Meta); e-mail pede assunto e corpo.
import { useRef, useState } from "react";
import { createAndSendCampaign } from "@/lib/actions/campaigns";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { useUnsavedGuard } from "@/components/ui/UnsavedGuard";

export default function CampaignComposer({
  segments,
  templates,
  preselectSegmentId,
}: {
  segments: { id: string; name: string }[];
  templates: { id: string; name: string; bodyText: string }[];
  preselectSegmentId?: string;
}) {
  const [channel, setChannel] = useState<"whatsapp" | "email">("whatsapp");
  const [templateId, setTemplateId] = useState<string>(templates[0]?.id ?? "");
  const [segmentId, setSegmentId] = useState<string>(preselectSegmentId ?? "");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [dirty, setDirty] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  // Guarda contra sair com uma campanha meio-montada; inerte durante o envio
  // (o próprio disparo navega para a campanha criada).
  useUnsavedGuard(dirty && !sending);
  const noTemplates = templates.length === 0;
  const tplBody = templates.find((t) => t.id === templateId)?.bodyText ?? "";
  const segmentName = segments.find((s) => s.id === segmentId)?.name;

  // Disparar uma campanha é irreversível e alcança muitos pacientes de uma vez,
  // então pedimos confirmação (§137) em vez de enviar num clique. As validações
  // nativas (campos obrigatórios) rodam antes de abrir o diálogo.
  function askToSend() {
    const form = formRef.current;
    if (!form) return;
    if (!form.reportValidity()) return;
    setConfirmOpen(true);
  }

  return (
    <form ref={formRef} action={createAndSendCampaign} onChange={() => { if (!dirty) setDirty(true); }} className="card card-pad space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label">Nome da campanha</label>
          <input name="name" required className="input" placeholder="Ex.: Convite de retorno — convênio" />
        </div>
        <div>
          <label className="label">Público</label>
          <select name="segmentId" required value={segmentId} onChange={(e) => setSegmentId(e.target.value)} className="select">
            <option value="">Escolha um público</option>
            {segments.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
      </div>

      <div>
        <span className="label">Canal</span>
        <div className="flex gap-4">
          <label className="inline-flex items-center gap-1.5 text-sm">
            <input type="radio" name="channel" value="whatsapp" checked={channel === "whatsapp"} onChange={() => setChannel("whatsapp")} /> WhatsApp
          </label>
          <label className="inline-flex items-center gap-1.5 text-sm">
            <input type="radio" name="channel" value="email" checked={channel === "email"} onChange={() => setChannel("email")} /> E-mail
          </label>
        </div>
      </div>

      {channel === "whatsapp" ? (
        <div className="space-y-3">
          {noTemplates ? (
            <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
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
                <textarea name="body" rows={4} className="input" defaultValue={tplBody} key={templateId} placeholder="Use {nome} para o primeiro nome do paciente" />
                <p className="mt-1 text-xs text-faint">Dica: use {"{nome}"} para o primeiro nome do contato e {"{agendamento}"} para inserir o link de agendamento online da unidade (quando ativo).</p>
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <div>
            <label className="label">Assunto</label>
            <input name="subject" className="input" placeholder="Assunto do e-mail" />
          </div>
          <div>
            <label className="label">Mensagem</label>
            <textarea name="body" rows={4} className="input" placeholder="Use {nome} para o primeiro nome do paciente" />
          </div>
          <p className="rounded-xl border border-line bg-surface-2 p-3 text-xs text-muted">
            O envio por e-mail depende de um provedor de disparo contratado. A campanha é registrada e os destinatários calculados; a entrega efetiva fica em espera até a contratação.
          </p>
        </div>
      )}

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={askToSend}
          aria-haspopup="dialog"
          className="btn btn-primary"
          disabled={(channel === "whatsapp" && noTemplates) || sending}
        >
          Enviar agora
        </button>
        <span className="text-xs text-faint">Contatos descadastrados são sempre excluídos do envio.</span>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        pending={sending}
        title="Enviar a campanha agora?"
        description={
          <>
            A campanha será disparada {segmentName ? <>para o público <strong>{segmentName}</strong></> : "para o público selecionado"} por{" "}
            {channel === "whatsapp" ? "WhatsApp" : "e-mail"} assim que você confirmar. O envio não pode ser cancelado depois de iniciado.
            Contatos descadastrados são sempre excluídos.
          </>
        }
        confirmLabel="Enviar agora"
        cancelLabel="Revisar"
        onConfirm={() => {
          setSending(true);
          formRef.current?.requestSubmit();
        }}
        onClose={() => {
          if (!sending) setConfirmOpen(false);
        }}
      />
    </form>
  );
}
