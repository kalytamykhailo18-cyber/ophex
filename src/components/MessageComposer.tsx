"use client";

import { useRef, useState, useTransition } from "react";
import { sendMessage } from "@/lib/actions/messages";
import { suggestReply } from "@/lib/actions/ai";
import { IconSparkles } from "@/components/icons";

export default function MessageComposer({ conversationId }: { conversationId: string }) {
  const ref = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [pending, startTransition] = useTransition();
  const [qualification, setQualification] = useState<string | null>(null);
  const [notConfigured, setNotConfigured] = useState(false);

  function askAi() {
    setNotConfigured(false);
    setQualification(null);
    startTransition(async () => {
      const res = await suggestReply(conversationId);
      if (!res.configured) {
        setNotConfigured(true);
        return;
      }
      if (res.reply && inputRef.current) inputRef.current.value = res.reply;
      if (res.qualification) setQualification(res.qualification);
    });
  }

  return (
    <div className="border-t border-line bg-surface">
      {qualification ? (
        <div className="flex items-start gap-2 bg-accent-50 px-4 py-2 text-xs text-accent">
          <IconSparkles className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span><span className="font-semibold">IA:</span> {qualification}</span>
        </div>
      ) : null}
      {notConfigured ? (
        <div className="bg-warn-50 px-4 py-2 text-xs text-warn">
          Conecte uma chave de IA para sugestões automáticas (ver aba Inteligência).
        </div>
      ) : null}
      <form
        ref={ref}
        action={async (fd) => {
          await sendMessage(fd);
          ref.current?.reset();
          setQualification(null);
        }}
        className="flex items-center gap-2 p-3"
      >
        <input type="hidden" name="conversationId" value={conversationId} />
        <button
          type="button"
          onClick={askAi}
          disabled={pending}
          title="Sugerir resposta com IA"
          className="flex shrink-0 items-center gap-1 rounded-full border border-accent/40 px-3 py-2 text-xs font-semibold text-accent hover:bg-accent-50 disabled:opacity-60"
        >
          <IconSparkles className="h-3.5 w-3.5" /> {pending ? "..." : "IA"}
        </button>
        <input
          ref={inputRef}
          name="body"
          required
          autoComplete="off"
          placeholder="Escreva uma mensagem"
          className="flex-1 rounded-full border border-line-strong bg-surface px-4 py-2.5 text-sm outline-none transition-all focus:border-brand focus:ring-4 focus:ring-brand-50"
        />
        <button type="submit" className="btn btn-sm btn-wa shrink-0 rounded-full px-5">
          Enviar
        </button>
      </form>
    </div>
  );
}
