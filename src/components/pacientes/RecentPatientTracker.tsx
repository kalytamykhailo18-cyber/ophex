"use client";

import { useEffect } from "react";

// Registra o paciente aberto numa lista local (sem backend) para a paleta de
// comandos oferecer "Recentes" — a secretária/médico reabre os mesmos poucos
// pacientes o dia todo. Apenas id+nome, no máximo 6, mais recente primeiro.
export const RECENT_PATIENTS_KEY = "ophex:recent:patients";

export default function RecentPatientTracker({ id, name }: { id: string; name: string }) {
  useEffect(() => {
    try {
      const raw = localStorage.getItem(RECENT_PATIENTS_KEY);
      const list: { id: string; name: string }[] = raw ? JSON.parse(raw) : [];
      const next = [{ id, name }, ...list.filter((p) => p && p.id !== id)].slice(0, 6);
      localStorage.setItem(RECENT_PATIENTS_KEY, JSON.stringify(next));
    } catch {
      /* localStorage indisponível (modo privado) — ignora */
    }
  }, [id, name]);
  return null;
}
