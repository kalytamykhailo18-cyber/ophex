import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { patients } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { hasCap } from "@/lib/rbac";
import { tenantFilter } from "@/lib/guard";
import { tenantSuspended } from "@/lib/entitlements";
import { logAudit } from "@/lib/audit";
import { transcribe, aiConfigured, AiNotConfigured } from "@/lib/ai";
import { rateLimit } from "@/lib/rate-limit";

// Teto de tamanho do áudio enviado para transcrição. Sem isto, o arquivo é lido
// inteiro em memória (file.arrayBuffer) e repassado para a API paga de IA: um
// usuário autenticado poderia subir um arquivo enorme e pressionar a memória do
// servidor e/ou gerar custo de IA sem limite. 25 MB é o teto típico de serviços
// de transcrição (ex. Whisper) e cobre com folga uma consulta gravada.
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

// Nome de arquivo com extensão de áudio válida para a STT (aceita flac/m4a/mp3/mp4/
// mpeg/ogg/wav/webm). Usa a extensão do arquivo enviado quando conhecida; senão a
// deriva do content-type; por fim cai em webm.
function transcribeFilename(name: string | null, type: string): string {
  const fromName = name && /\.(webm|ogg|oga|mp3|mpeg|mpga|mp4|m4a|wav|flac)$/i.exec(name)?.[1];
  const t = type.toLowerCase();
  const ext = (fromName && fromName.toLowerCase())
    || (t.includes("mp4") || t.includes("m4a") || t.includes("aac") ? "mp4"
      : t.includes("ogg") ? "ogg"
      : t.includes("mpeg") || t.includes("mp3") ? "mp3"
      : t.includes("wav") ? "wav"
      : t.includes("flac") ? "flac"
      : "webm");
  return `consulta.${ext}`;
}

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  if (!hasCap(user.capabilities, "patients.view")) {
    await logAudit(user, {
      action: "access.denied",
      targetType: "capability",
      targetLabel: "patients.view",
      detail: 'Tentou usar a transcrição de consulta sem permissão.',
    });
    return NextResponse.json({ error: "Acesso negado." }, { status: 403 });
  }
  // Inquilino suspenso (Fase 7 §6): esta rota é uma POST de API — NÃO passa pelo
  // layout de (app) (que desvia a navegação) nem por assertCap (usa hasCap direto),
  // então ficava fora do gate de suspensão de INC 1697. Diferente do resíduo benigno
  // (notificação/tour/preferência), aqui cada chamada GASTA uma API de STT PAGA: um
  // inquilino suspenso, por uma aba aberta antes do corte, geraria custo externo
  // depois de cortado. Bloqueia antes de consumir rate-limit, bufferizar o áudio ou
  // chamar a STT. Conta normal nunca entra neste ramo. Reativação é do operador.
  if (await tenantSuspended(user.companyId)) {
    await logAudit(user, {
      action: "tenant.suspended_blocked",
      targetType: "company",
      targetLabel: user.companyId,
      detail: "Transcrição de consulta bloqueada: assinatura suspensa.",
    });
    return NextResponse.json({ error: "Conta suspensa. Procure o suporte para reativar a assinatura." }, { status: 403 });
  }
  if (!aiConfigured()) return NextResponse.json({ configured: false }, { status: 200 });

  // Teto por usuário: cada transcrição bufferiza até 25 MB e chama uma API de IA
  // PAGA. O limite de tamanho barra um arquivo gigante, mas não o volume de
  // chamadas — um laço de retry no cliente ou uma conta abusiva geraria custo de
  // IA sem teto. 20 por 5 min por usuário é folgado para uma consulta real (o
  // médico grava uns poucos trechos) e corta disparada de custo. Keyed por user.id
  // (autenticado), depois do auth/cap para só contar usuários legítimos.
  const rl = rateLimit(`transcribe:${user.id}`, 20, 5 * 60_000);
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Muitas transcrições em pouco tempo. Aguarde um instante e tente novamente." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  // Rejeição barata antes de bufferizar o corpo, quando o cliente informa o tamanho.
  const declaredLen = Number(req.headers.get("content-length") ?? 0);
  if (declaredLen > MAX_AUDIO_BYTES) {
    return NextResponse.json({ error: "Áudio muito grande (máx. 25 MB)." }, { status: 413 });
  }

  const form = await req.formData().catch(() => null);
  const file = form?.get("audio");
  if (!(file instanceof Blob)) {
    return NextResponse.json({ error: "Áudio ausente." }, { status: 400 });
  }

  // Gravar/transcrever a consulta envia o áudio do paciente a um provedor externo de
  // STT: é "recording / AI clinical use", ação dependente de consentimento (regras §39;
  // plano §63 scribe). A trava de consentimento NÃO pode viver só no cliente (regras §23
  // "a UI é conveniência, nunca a barreira"); o passo irmão summarizeTranscript já exige
  // patientId + consentStatus="granted" no servidor. Aqui era o único passo de IA clínica
  // sem checagem no servidor — um request autenticado com patients.view transcrevia sem
  // consentimento. Agora exige o patientId, confirma o escopo do tenant e o consentimento
  // ANTES de gastar a chamada paga de STT, e audita o bloqueio.
  const patientId = String(form?.get("patientId") ?? "");
  if (!patientId) {
    return NextResponse.json({ error: "Paciente não informado." }, { status: 400 });
  }
  const pt = await db
    .select({ consentStatus: patients.consentStatus })
    .from(patients)
    .where(and(eq(patients.id, patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  // Fora do escopo do tenant => inexistente (regras §20), nunca confirma a existência.
  if (!pt[0]) {
    return NextResponse.json({ error: "Paciente fora do seu acesso." }, { status: 404 });
  }
  if (pt[0].consentStatus !== "granted") {
    await logAudit(user, {
      action: "ai.transcribe.blocked",
      targetType: "patient",
      targetId: patientId,
      detail: "Transcrição de consulta bloqueada: sem consentimento do paciente (LGPD).",
    });
    return NextResponse.json(
      { error: "Sem consentimento do paciente para uso de IA clínica. Registre o consentimento no cadastro (LGPD) antes de gravar a consulta." },
      { status: 409 },
    );
  }
  // Checagem confiável (o content-length pode faltar ou mentir): o tamanho real
  // do arquivo recebido manda, inclusive para rejeitar áudio vazio.
  if (file.size === 0) {
    return NextResponse.json({ error: "Áudio ausente." }, { status: 400 });
  }
  if (file.size > MAX_AUDIO_BYTES) {
    return NextResponse.json({ error: "Áudio muito grande (máx. 25 MB)." }, { status: 413 });
  }
  const buf = Buffer.from(await file.arrayBuffer());
  // A API de transcrição detecta o formato pela extensão/conteúdo. Honra o nome e o
  // tipo REAIS do arquivo enviado (o cliente agora manda o container certo, mp4 no
  // Safari) em vez de fixar .webm — rotular bytes mp4 como webm faz a STT falhar.
  const filename = transcribeFilename(
    file instanceof File ? file.name : null,
    file.type || "",
  );
  try {
    const text = await transcribe(buf, filename);
    return NextResponse.json({ configured: true, text });
  } catch (e) {
    if (e instanceof AiNotConfigured) return NextResponse.json({ configured: false });
    return NextResponse.json({ error: "Falha na transcrição." }, { status: 502 });
  }
}
