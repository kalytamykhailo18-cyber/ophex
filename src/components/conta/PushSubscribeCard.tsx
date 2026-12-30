"use client";

// §13 (cross-cutting): inscrição de Web Push por aparelho, na tela de preferências.
// Só é renderizado pelo servidor quando há par VAPID provisionado (pushDeliveryEnabled),
// então nunca é um toggle morto. Cobre os estados reais do usuário: navegador sem
// suporte, permissão negada, carregando, não inscrito, inscrito — e o resultado de
// cada ação é mostrado (toast + status), sem falso ok (ramifica no resultado do
// servidor e desfaz a inscrição do navegador se o servidor recusar).

import { useCallback, useEffect, useState } from "react";
import { Spinner } from "@/components/ui/SubmitButton";
import { useToast } from "@/components/ui/Toast";
import { savePushSubscription, deletePushSubscription } from "@/lib/actions/push";

type Support = "unknown" | "unsupported" | "ok";

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const b64 = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export default function PushSubscribeCard({ vapidPublicKey }: { vapidPublicKey: string }) {
  const toast = useToast();
  const [support, setSupport] = useState<Support>("unknown");
  const [perm, setPerm] = useState<NotificationPermission>("default");
  const [subscribed, setSubscribed] = useState<boolean | null>(null); // null = carregando
  const [pending, setPending] = useState(false);

  // Estado inicial: suporte do navegador + se este aparelho já está inscrito.
  useEffect(() => {
    let alive = true;
    const supported =
      typeof window !== "undefined" &&
      "serviceWorker" in navigator &&
      "PushManager" in window &&
      "Notification" in window;
    if (!supported) {
      setSupport("unsupported");
      setSubscribed(false);
      return;
    }
    setSupport("ok");
    setPerm(Notification.permission);
    (async () => {
      try {
        const reg = await navigator.serviceWorker.register("/sw.js");
        const existing = await reg.pushManager.getSubscription();
        if (alive) setSubscribed(!!existing);
      } catch {
        if (alive) setSubscribed(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const enable = useCallback(async () => {
    setPending(true);
    try {
      const permission = await Notification.requestPermission();
      setPerm(permission);
      if (permission !== "granted") {
        toast.error(
          permission === "denied"
            ? "Permissão de notificações bloqueada neste navegador. Reative nas configurações do site."
            : "É preciso permitir as notificações para ativar o push.",
        );
        return;
      }
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
      });
      const json = sub.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
      const res = await savePushSubscription(
        { endpoint: json.endpoint, keys: json.keys ?? null },
        typeof navigator !== "undefined" ? navigator.userAgent : undefined,
      );
      if (res.ok) {
        setSubscribed(true);
        toast.success("Notificações ativadas neste aparelho.");
      } else {
        // Sem falso ok: o servidor recusou, então não deixamos a inscrição do
        // navegador pendurada prometendo um aviso que não vai chegar.
        await sub.unsubscribe().catch(() => {});
        setSubscribed(false);
        toast.error(
          res.reason === "disabled"
            ? "O push ainda não está ativo nesta instalação."
            : "Não foi possível ativar as notificações. Tente novamente.",
        );
      }
    } catch {
      toast.error("Não foi possível ativar as notificações neste aparelho.");
    } finally {
      setPending(false);
    }
  }, [toast, vapidPublicKey]);

  const disable = useCallback(async () => {
    setPending(true);
    try {
      const reg = await navigator.serviceWorker.getRegistration("/sw.js");
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) {
        await deletePushSubscription(sub.endpoint);
        await sub.unsubscribe().catch(() => {});
      }
      setSubscribed(false);
      toast.success("Notificações desativadas neste aparelho.");
    } catch {
      toast.error("Não foi possível desativar as notificações.");
    } finally {
      setPending(false);
    }
  }, [toast]);

  return (
    <section className="card card-pad anim-field" aria-labelledby="push-h">
      <h2 id="push-h" className="mb-1 text-sm font-semibold">Push neste aparelho</h2>
      <p className="mb-3 text-xs text-muted">
        Receba os mesmos avisos no celular ou no computador, mesmo com o Ophex fechado.
        A ativação é por aparelho e navegador — repita em cada um que você usa.
      </p>

      <div aria-live="polite">
        {support === "unknown" || subscribed === null ? (
          <div className="flex items-center gap-2 text-sm text-muted" aria-busy="true">
            <Spinner className="h-4 w-4" /> Verificando este aparelho...
          </div>
        ) : support === "unsupported" ? (
          <p className="rounded-lg border border-line bg-surface-2 p-3 text-sm text-muted">
            Este navegador não oferece notificações push. No iPhone, adicione o Ophex à tela de início primeiro.
          </p>
        ) : perm === "denied" && !subscribed ? (
          <p className="rounded-lg border border-warn/30 bg-warn-50 p-3 text-sm text-warn">
            As notificações estão bloqueadas para este site no navegador. Libere nas configurações do site e tente de novo.
          </p>
        ) : subscribed ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="inline-flex items-center gap-2 text-sm text-success">
              <span className="inline-block h-2 w-2 rounded-full bg-success" aria-hidden="true" />
              Ativado neste aparelho
            </span>
            <button
              type="button"
              onClick={disable}
              disabled={pending}
              aria-busy={pending}
              data-pending={pending ? "" : undefined}
              className="btn btn-sm btn-outline min-w-[11rem]"
            >
              {pending ? <><Spinner className="h-4 w-4" /> Desativando...</> : "Desativar neste aparelho"}
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-sm text-muted">Push desativado neste aparelho.</span>
            <button
              type="button"
              onClick={enable}
              disabled={pending}
              aria-busy={pending}
              data-pending={pending ? "" : undefined}
              className="btn btn-sm btn-primary min-w-[11rem]"
            >
              {pending ? <><Spinner className="h-4 w-4" /> Ativando...</> : "Ativar neste aparelho"}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
