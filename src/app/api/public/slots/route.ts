import { NextResponse } from "next/server";
import { loadPublicClinic, publicFreeSlots, publicBookingDuration, loadByToken } from "@/lib/public-booking";
import { rateLimit, clientIp } from "@/lib/rate-limit";

// Horários livres para as páginas públicas.
//   ?slug=<clinica>&doctorId=<uuid>&date=YYYY-MM-DD  (nova marcação)
//   ?token=<token>&date=YYYY-MM-DD                   (remarcação pelo paciente)
// Sem autenticação: só responde para clínicas com agendamento online ativo
// ou para o profissional/clínica derivados de um token válido.
export async function GET(req: Request) {
  // Endpoint público e sem login que consulta o banco (regras de agenda +
  // consultas) a cada chamada. A UI de agendamento chama isto várias vezes
  // enquanto o paciente navega datas/profissionais, então o teto é alto o
  // bastante para não atrapalhar (60/5 min por IP), mas corta enumeração/DoS
  // por script. Reusa clientIp (x-real-ip do nginx). 429 com Retry-After.
  const rl = rateLimit(`publicSlots:${clientIp(req.headers)}`, 60, 5 * 60_000);
  if (!rl.ok) {
    return NextResponse.json({ slots: [], error: "rate_limited" }, { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } });
  }

  const url = new URL(req.url);
  const slug = url.searchParams.get("slug") ?? "";
  const token = url.searchParams.get("token") ?? "";
  const dateRaw = url.searchParams.get("date") ?? "";

  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateRaw)) return NextResponse.json({ slots: [] });
  const [y, m, d] = dateRaw.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  // A regex valida só o FORMATO; new Date(y, m-1, d) normaliza componentes fora da
  // faixa em vez de falhar (2026-02-30 vira 02/03; 2026-13-01 vira 01/01/2027). Sem
  // esta checagem, a página devolveria horários de um DIA DIFERENTE do pedido.
  // Exige que os componentes voltem idênticos (getters e construtor usam o mesmo
  // fuso local, então a volta é consistente independente do fuso do servidor).
  if (Number.isNaN(date.getTime()) || date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) {
    return NextResponse.json({ slots: [] });
  }

  if (token) {
    const appt = await loadByToken(token);
    if (!appt || !appt.doctorId) return NextResponse.json({ slots: [] }, { status: 404 });
    const durationMin = appt.endsAt ? Math.round((appt.endsAt.getTime() - appt.startsAt.getTime()) / 60000) : undefined;
    const slots = await publicFreeSlots(appt.companyId, appt.clinicId, appt.doctorId, date, durationMin);
    return NextResponse.json({ slots });
  }

  const doctorId = url.searchParams.get("doctorId") ?? "";
  const serviceId = url.searchParams.get("serviceId") ?? "";
  const clinic = await loadPublicClinic(slug);
  if (!clinic) return NextResponse.json({ slots: [] }, { status: 404 });
  if (!/^[0-9a-f-]{36}$/i.test(doctorId)) return NextResponse.json({ slots: [] });

  // Duração efetiva do serviço escolhido (ou padrão): os horários oferecidos
  // precisam casar com o que o envio (publicBook/checkBooking) aceita — senão a
  // página mostra horários que o servidor recusa. Id inválido cai no padrão.
  const duration = await publicBookingDuration(clinic.companyId, /^[0-9a-f-]{36}$/i.test(serviceId) ? serviceId : null);
  const slots = await publicFreeSlots(clinic.companyId, clinic.id, doctorId, date, duration);
  return NextResponse.json({ slots });
}
