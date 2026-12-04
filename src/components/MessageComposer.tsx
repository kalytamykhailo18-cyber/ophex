"use client";

import { useRef, useState, useTransition } from "react";
import { sendMessage } from "@/lib/actions/messages";
import { suggestReply } from "@/lib/actions/ai";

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
    <div className="border-t border-slate-200">
      {qualification ? (
        <div className="bg-sky-50 px-4 py-2 text-xs text-sky-800">
          <span className="font-medium">IA:</span> {qualification}
        </div>
      ) : null}
      {notConfigured ? (
        <div className="bg-amber-50 px-4 py-2 text-xs text-amber-800">
          Conecte uma chave de IA para sugestões automáticas (ver aba IA).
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
          className="shrink-0 rounded-full border border-sky-300 px-3 py-2 text-xs font-medium text-sky-700 hover:bg-sky-50 disabled:opacity-60"
        >
          {pending ? "..." : "IA"}
        </button>
        <input
          ref={inputRef}
          name="body"
          required
          autoComplete="off"
          placeholder="Escreva uma mensagem"
          className="flex-1 rounded-full border border-slate-300 px-4 py-2 text-sm outline-none focus:border-slate-900"
        />
        <button
          type="submit"
          className="shrink-0 rounded-full bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700"
        >
          Enviar
        </button>
      </form>
    </div>
  );
}
