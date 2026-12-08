import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { hasCap } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { transcribe, aiConfigured, AiNotConfigured } from "@/lib/ai";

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
  if (!aiConfigured()) return NextResponse.json({ configured: false }, { status: 200 });

  const form = await req.formData().catch(() => null);
  const file = form?.get("audio");
  if (!(file instanceof Blob)) {
    return NextResponse.json({ error: "Áudio ausente." }, { status: 400 });
  }
  const buf = Buffer.from(await file.arrayBuffer());
  try {
    const text = await transcribe(buf, "consulta.webm");
    return NextResponse.json({ configured: true, text });
  } catch (e) {
    if (e instanceof AiNotConfigured) return NextResponse.json({ configured: false });
    return NextResponse.json({ error: "Falha na transcrição." }, { status: 502 });
  }
}
