"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useRouter } from "next/navigation";
import ConfirmDialog from "@/components/ui/ConfirmDialog";

// Guarda de "alterações não salvas" (spec §129-148: aviso de alterações não
// salvas). Um formulário que tem trabalho não salvo chama `useUnsavedGuard(dirty)`
// enquanto `dirty` for verdadeiro. O provedor, montado uma vez no layout do app,
// faz DUAS coisas enquanto houver algum formulário sujo:
//   (1) beforeunload — recarregar/fechar a aba pede confirmação do navegador;
//   (2) intercepta cliques em links internos do app (barra lateral, cartões,
//       etc.) ANTES de o Next navegar, e abre um diálogo acessível perguntando
//       se o usuário quer sair perdendo as alterações.
// Fica inerte (zero custo, nada interceptado) quando nenhum formulário está sujo.

type GuardCtx = { delta: (d: number) => void };

const Ctx = createContext<GuardCtx | null>(null);

export function UnsavedGuardProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [count, setCount] = useState(0);
  const [pendingHref, setPendingHref] = useState<string | null>(null);

  // Ref sincronizada p/ os ouvintes nativos lerem o estado atual sem recriar.
  const dirtyRef = useRef(false);
  dirtyRef.current = count > 0;

  const delta = useCallback((d: number) => {
    setCount((c) => Math.max(0, c + d));
  }, []);

  // (1) Recarregar / fechar a aba.
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, []);

  // (2) Cliques em links internos (navegação SPA do App Router).
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (!dirtyRef.current) return;
      // Deixa passar: clique não-primário, com modificador, ou já tratado.
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const target = e.target as Element | null;
      const a = target?.closest?.("a");
      if (!a) return;
      const href = a.getAttribute("href");
      if (!href || href.startsWith("#")) return;
      if (a.target && a.target !== "_self") return; // nova aba/janela
      if (a.hasAttribute("download")) return;
      if (a.dataset.allowUnsaved !== undefined) return; // opt-out explícito
      let url: URL;
      try {
        url = new URL(href, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin) return; // link externo
      // Mesma página (só muda hash/nada): não é saída, não guarda.
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      // Intercepta: cancela a navegação do Next e pergunta.
      e.preventDefault();
      e.stopPropagation();
      // A barra de topo já pode ter iniciado neste clique (seu listener roda antes);
      // retrai enquanto o diálogo decide, para não ficar pendurada atrás dele.
      window.dispatchEvent(new Event("ophex:nav-end"));
      setPendingHref(url.pathname + url.search + url.hash);
    };
    // Captura no documento: roda antes do manipulador de clique do <Link>.
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  const proceed = useCallback(() => {
    const href = pendingHref;
    // Limpa o estado sujo para a re-navegação não ser interceptada de novo
    // (o clamp em delta absorve os cleanups dos formulários ao desmontarem).
    setCount(0);
    dirtyRef.current = false;
    setPendingHref(null);
    if (href) {
      // Navegação confirmada: mostra a barra de topo (router.push não dispara clique).
      window.dispatchEvent(new Event("ophex:nav-start"));
      router.push(href);
    }
  }, [pendingHref, router]);

  return (
    <Ctx.Provider value={{ delta }}>
      {children}
      <ConfirmDialog
        open={pendingHref !== null}
        title="Sair sem salvar?"
        description="Você tem alterações não salvas nesta página. Se sair agora, elas serão perdidas."
        confirmLabel="Sair sem salvar"
        cancelLabel="Continuar editando"
        danger
        onConfirm={proceed}
        onClose={() => setPendingHref(null)}
      />
    </Ctx.Provider>
  );
}

// Chamado por um formulário client enquanto tiver trabalho não salvo. Incrementa
// a contagem de "sujos" quando `dirty` vira verdadeiro e decrementa ao limpar ou
// desmontar. Sem provedor (fora do grupo app), é um no-op silencioso.
export function useUnsavedGuard(dirty: boolean) {
  const ctx = useContext(Ctx);
  useEffect(() => {
    if (!ctx || !dirty) return;
    ctx.delta(1);
    return () => ctx.delta(-1);
  }, [ctx, dirty]);
}
