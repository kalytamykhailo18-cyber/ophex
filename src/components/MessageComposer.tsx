"use client";

import { useRef } from "react";
import { sendMessage } from "@/lib/actions/messages";

export default function MessageComposer({ conversationId }: { conversationId: string }) {
  const ref = useRef<HTMLFormElement>(null);

  return (
    <form
      ref={ref}
      action={async (fd) => {
        await sendMessage(fd);
        ref.current?.reset();
      }}
      className="flex items-center gap-2 border-t border-slate-200 p-3"
    >
      <input type="hidden" name="conversationId" value={conversationId} />
      <input
        name="body"
        required
        autoComplete="off"
        placeholder="Escreva uma mensagem"
        className="flex-1 rounded-full border border-slate-300 px-4 py-2 text-sm outline-none focus:border-slate-900"
      />
      <button
        type="submit"
        className="rounded-full bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700"
      >
        Enviar
      </button>
    </form>
  );
}
