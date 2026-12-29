import { loadByToken } from "@/lib/public-booking";
import { spOffsetMinutes } from "@/lib/tz";
import { patientSelfServiceUrl } from "@/lib/app-url";

// Arquivo .ics (iCalendar) da consulta, para o paciente adicionar à própria
// agenda (Google/Apple/Outlook) em um toque — um lembrete que reduz faltas.
// Gerado à mão (sem dependência externa): é texto simples no formato RFC 5545.

const pad = (n: number) => String(n).padStart(2, "0");
// Data/hora em UTC no formato YYYYMMDDTHHMMSSZ.
function toICS(d: Date): string {
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  );
}
// Escapa texto de campos conforme RFC 5545 (vírgula, ponto e vírgula, barra, quebra).
function esc(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}
// Dobra de linha (RFC 5545 §3.1): nenhuma linha de conteúdo pode passar de 75
// octetos; o excedente segue em linhas que começam com um espaço. Conta OCTETOS
// (UTF-8), não caracteres, e nunca parte um caractere multibyte no meio -- sem
// isto a DESCRIPTION (sempre > 75 octetos) quebra ou some em leitores estritos
// como o Outlook, e o paciente não consegue adicionar a consulta à agenda.
function fold(line: string): string {
  const LIMIT = 75;
  const out: string[] = [];
  let cur = "";
  let bytes = 0;
  for (const ch of line) {
    const b = Buffer.byteLength(ch, "utf8");
    if (bytes + b > LIMIT) {
      out.push(cur);
      cur = " "; // espaço inicial da linha de continuação (conta no limite)
      bytes = 1;
    }
    cur += ch;
    bytes += b;
  }
  out.push(cur);
  return out.join("\r\n");
}

export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const appt = await loadByToken(token);
  if (!appt) return new Response("Consulta não encontrada.", { status: 404 });

  // startsAt/endsAt são "flutuantes": os campos UTC guardados representam o
  // horário de PAREDE da clínica (Brasília), não um instante UTC real. Um .ics
  // com sufixo Z é lido como UTC ABSOLUTO pelo app de agenda e convertido para o
  // fuso do paciente, então stampar o valor flutuante direto mostraria a consulta
  // ~3h adiantada no celular dele. Desfaz a flutuação para o instante UTC real
  // (robusto a horário de verão via spOffsetMinutes) antes de formatar.
  const toRealUtc = (d: Date) => new Date(d.getTime() - spOffsetMinutes(d) * 60000);
  const floatStart = appt.startsAt;
  // Sem fim registrado, assume 30 min para o evento não ficar sem duração.
  const floatEnd = appt.endsAt ?? new Date(floatStart.getTime() + 30 * 60 * 1000);
  const start = toRealUtc(floatStart);
  const end = toRealUtc(floatEnd);
  const summary = `${appt.serviceName ? `${appt.serviceName} - ` : ""}${appt.clinicName}`;
  // Link absoluto de autoatendimento (confirmar/remarcar/cancelar). Sem APP_BASE_URL
  // vem "" e simplesmente não entra no arquivo — nunca um link quebrado. Com ele, o
  // paciente chega à gestão da consulta direto pelo lembrete na própria agenda, em
  // vez de depender de reencontrar a mensagem da clínica (reduz faltas).
  const manageUrl = patientSelfServiceUrl(token);
  const descParts = [
    appt.doctorName ? `Profissional: ${appt.doctorName}` : "",
    `Paciente: ${appt.patientName}`,
    manageUrl ? `Gerencie sua consulta: ${manageUrl}` : "Gerencie sua consulta pelo link enviado pela clínica.",
  ].filter(Boolean);
  // "scheduled" (aguardando confirmação do balcão) e "pending_payment" (reservado,
  // aguardando pré-pagamento) ainda não são compromissos firmes: viram TENTATIVE
  // no calendário do paciente, não CONFIRMED — honesto com a situação real da
  // consulta (um horário retido por pré-pagamento não pago não é uma confirmação).
  const icsStatus = appt.status === "canceled" ? "CANCELLED" : appt.status === "scheduled" || appt.status === "pending_payment" ? "TENTATIVE" : "CONFIRMED";

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Ophex//Agendamento//PT-BR",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${appt.id}@ophex`,
    `DTSTAMP:${toICS(new Date())}`,
    `DTSTART:${toICS(start)}`,
    `DTEND:${toICS(end)}`,
    `SUMMARY:${esc(summary)}`,
    `DESCRIPTION:${esc(descParts.join("\n"))}`,
    ...(manageUrl ? [`URL:${esc(manageUrl)}`] : []),
    `LOCATION:${esc(appt.clinicName)}`,
    `STATUS:${icsStatus}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  const body = lines.map(fold).join("\r\n") + "\r\n";

  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'attachment; filename="consulta.ics"',
      "Cache-Control": "no-store",
    },
  });
}
