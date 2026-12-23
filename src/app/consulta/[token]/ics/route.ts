import { loadByToken } from "@/lib/public-booking";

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

export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const appt = await loadByToken(token);
  if (!appt) return new Response("Consulta não encontrada.", { status: 404 });

  const start = appt.startsAt;
  // Sem fim registrado, assume 30 min para o evento não ficar sem duração.
  const end = appt.endsAt ?? new Date(start.getTime() + 30 * 60 * 1000);
  const summary = `${appt.serviceName ? `${appt.serviceName} - ` : ""}${appt.clinicName}`;
  const descParts = [
    appt.doctorName ? `Profissional: ${appt.doctorName}` : "",
    `Paciente: ${appt.patientName}`,
    "Gerencie sua consulta pelo link enviado pela clínica.",
  ].filter(Boolean);
  const icsStatus = appt.status === "canceled" ? "CANCELLED" : appt.status === "scheduled" ? "TENTATIVE" : "CONFIRMED";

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
    `LOCATION:${esc(appt.clinicName)}`,
    `STATUS:${icsStatus}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  const body = lines.join("\r\n") + "\r\n";

  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'attachment; filename="consulta.ics"',
      "Cache-Control": "no-store",
    },
  });
}
