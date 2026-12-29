"use server";

import { z } from "zod";
import { redirect } from "next/navigation";
import { db } from "@/db";
import {
  companies,
  clinics,
  users,
  pipelines,
  pipelineStages,
  subscriptions,
  assignmentSettings,
} from "@/db/schema";
import { hashPassword, createSession } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { DEFAULT_SYSTEM_STAGES } from "@/lib/pipelines";
import { PLANS } from "@/lib/billing";
import { rateLimit, clientIp } from "@/lib/rate-limit";
import { headers } from "next/headers";

// Em erro devolvemos também o que a pessoa digitou (menos a senha) para repovoar o
// formulário: no React 19 o <form action> reseta os campos não controlados ao fim
// da ação (requestFormReset) — sem devolver os valores, um erro como "e-mail já em
// uso" apagaria tudo o que foi preenchido. defaultValue passa a refletir o enviado,
// então o reset restaura em vez de limpar.
export type SignupValues = { clinicName: string; ownerName: string; email: string };
export type SignupState = { error?: string; values?: SignupValues } | undefined;

const signupSchema = z.object({
  clinicName: z.string().trim().min(2, "Informe o nome da clínica.").max(80, "Nome muito longo."),
  ownerName: z.string().trim().min(2, "Informe o seu nome.").max(80, "Nome muito longo."),
  email: z.string().trim().toLowerCase().email("E-mail inválido."),
  password: z.string().min(8, "A senha deve ter ao menos 8 caracteres.").max(200, "Senha muito longa."),
});

export async function signupAction(_prev: SignupState, formData: FormData): Promise<SignupState> {
  // Cadastro é público e sem login: cada chamada aceita cria uma empresa, uma
  // clínica, um usuário dono e uma assinatura em teste. Sem teto por IP, um
  // script criaria contas em massa (lixo no banco, abuso do trial). Limite baixo
  // (criar conta é raro e intencional): 5 tentativas por 10 min por IP, antes de
  // qualquer trabalho. O índice único de e-mail já barra duplicidade de conta.
  // O que foi digitado (menos a senha), para repovoar o formulário em qualquer erro.
  const typed: SignupValues = {
    clinicName: String(formData.get("clinicName") ?? ""),
    ownerName: String(formData.get("ownerName") ?? ""),
    email: String(formData.get("email") ?? ""),
  };

  const ip = clientIp(await headers());
  const rl = rateLimit(`signup:${ip}`, 5, 10 * 60_000);
  if (!rl.ok) return { error: "Muitas tentativas de cadastro. Aguarde alguns minutos e tente novamente.", values: typed };

  const parsed = signupSchema.safeParse({
    clinicName: formData.get("clinicName"),
    ownerName: formData.get("ownerName"),
    email: formData.get("email"),
    password: formData.get("password"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos.", values: typed };

  const { clinicName, ownerName, email, password } = parsed.data;
  const passwordHash = await hashPassword(password);

  let ownerId: string;
  let companyId: string;
  try {
    const result = await db.transaction(async (tx) => {
      const [company] = await tx
        .insert(companies)
        .values({ name: clinicName, onboardingStep: 0 })
        .returning({ id: companies.id });

      await tx.insert(clinics).values({ companyId: company.id, name: clinicName });

      const [owner] = await tx
        .insert(users)
        .values({
          companyId: company.id,
          clinicId: null,
          name: ownerName,
          email,
          passwordHash,
          role: "owner",
        })
        .returning({ id: users.id });

      // Funil padrão + etapas de sistema, como toda empresa nasce no seed.
      const [pipe] = await tx
        .insert(pipelines)
        .values({ companyId: company.id, name: "Funil padrão", isDefault: true, sortOrder: 0 })
        .returning({ id: pipelines.id });
      await tx.insert(pipelineStages).values(
        DEFAULT_SYSTEM_STAGES.map((s, i) => ({
          companyId: company.id,
          pipelineId: pipe.id,
          key: s.key,
          label: s.label,
          color: s.color,
          kind: s.kind,
          sortOrder: i + 1,
          isSystem: true,
        })),
      );

      // Assinatura em teste no plano inicial (Essencial) e distribuição manual.
      await tx.insert(subscriptions).values({
        companyId: company.id,
        plan: "essencial",
        status: "trialing",
        priceCents: PLANS.essencial.priceCents,
        trialEndsAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
      });
      await tx.insert(assignmentSettings).values({ companyId: company.id, mode: "manual" });

      return { ownerId: owner.id, companyId: company.id };
    });
    ownerId = result.ownerId;
    companyId = result.companyId;
  } catch {
    // O índice único global de e-mail é o caso esperado; qualquer outra falha
    // também não deixa nada pela metade (a transação desfaz tudo).
    return { error: "Não foi possível criar a conta. Verifique se este e-mail já está em uso.", values: typed };
  }

  await createSession(ownerId, 0);
  await logAudit(
    { id: ownerId, name: ownerName, companyId },
    {
      action: "company.create",
      targetType: "company",
      targetId: companyId,
      targetLabel: clinicName,
      detail: `Criou a conta da clínica "${clinicName}" e o usuário dono.`,
    },
  );
  redirect("/onboarding");
}
