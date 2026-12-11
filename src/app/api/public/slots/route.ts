import { NextResponse } from "next/server";
import { loadPublicClinic, publicFreeSlots, loadByToken } from "@/lib/public-booking";

// Horários livres para as páginas públicas.
//   ?slug=<clinica>&doctorId=<uuid>&date=YYYY-MM-DD  (nova marcação)
//   ?token=<token>&date=YYYY-MM-DD                   (remarcação pelo paciente)
// Sem autenticação: só responde para clínicas com agendamento online ativo
// ou para o profissional/clínica derivados de um token válido.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const slug = url.searchParams.get("slug") ?? "";
  const token = url.searchParams.get("token") ?? "";
  const dateRaw = url.searchParams.get("date") ?? "";

  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateRaw)) return NextResponse.json({ slots: [] });
  const [y, m, d] = dateRaw.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  if (Number.isNaN(date.getTime())) return NextResponse.json({ slots: [] });

  if (token) {
    const appt = await loadByToken(token);
    if (!appt || !appt.doctorId) return NextResponse.json({ slots: [] }, { status: 404 });
    const slots = await publicFreeSlots(appt.companyId, appt.clinicId, appt.doctorId, date);
    return NextResponse.json({ slots });
  }

  const doctorId = url.searchParams.get("doctorId") ?? "";
  const clinic = await loadPublicClinic(slug);
  if (!clinic) return NextResponse.json({ slots: [] }, { status: 404 });
  if (!/^[0-9a-f-]{36}$/i.test(doctorId)) return NextResponse.json({ slots: [] });

  const slots = await publicFreeSlots(clinic.companyId, clinic.id, doctorId, date);
  return NextResponse.json({ slots });
}
