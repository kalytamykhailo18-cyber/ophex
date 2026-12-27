"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { markAllNotificationsRead, markNotificationsUnread } from "@/lib/actions/notification-feed";
import { useToast } from "@/components/ui/Toast";
import { Spinner } from "@/components/ui/SubmitButton";
import { IconCheck } from "@/components/icons";

// "Marcar tudo como lido" com Desfazer (§146): marcar tudo é em lote e, sem o
// desfazer, um clique acidental apaga a fila de triagem sem recuperação. A ação
// devolve só os ids que acabou de virar; o Desfazer reverte exatamente esses.
export default function MarkAllReadButton() {
  const [pending, start] = useTransition();
  const router = useRouter();
  const toast = useToast();

  const run = () =>
    start(async () => {
      const ids = await markAllNotificationsRead();
      router.refresh();
      if (ids.length === 0) return;
      toast.toast({
        message: ids.length === 1 ? "1 aviso marcado como lido." : `${ids.length} avisos marcados como lidos.`,
        kind: "success",
        action: {
          label: "Desfazer",
          onClick: () =>
            start(async () => {
              const fd = new FormData();
              fd.set("ids", JSON.stringify(ids));
              await markNotificationsUnread(fd);
              router.refresh();
            }),
        },
      });
    });

  return (
    <button
      type="button"
      onClick={run}
      disabled={pending}
      aria-busy={pending || undefined}
      data-pending={pending ? "" : undefined}
      data-mark-all-read
      className="btn btn-outline disabled:opacity-60"
    >
      {pending ? <Spinner className="mr-2" /> : <IconCheck className="h-4 w-4" />}
      Marcar tudo como lido
    </button>
  );
}
