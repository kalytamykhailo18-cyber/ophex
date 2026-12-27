// Link wa.me para confirmação/lembrete. Primeiro passo barato antes da
// WhatsApp Business Cloud API oficial (que entra depois, sem mudar a interface).
export function waLink(phone: string | null | undefined, text: string): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 10) return null;
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

export function confirmationMessage(opts: {
  patientName: string;
  clinicName: string;
  startsAt: Date;
}): string {
  // startsAt é um horário FLUTUANTE (parede-como-UTC): fixamos timeZone "UTC" para
  // imprimir os dígitos de parede corretos em QUALQUER fuso de servidor (padrão
  // INC400). Sem o pino, num servidor fora de UTC a mensagem ao paciente sairia com
  // a hora errada (ex.: ~3h adiantada). Esta é a mensagem que o paciente lê.
  const data = opts.startsAt.toLocaleDateString("pt-BR", { timeZone: "UTC" });
  const hora = opts.startsAt.toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  });
  const primeiro = opts.patientName.split(" ")[0];
  return (
    `Olá ${primeiro}, aqui é da ${opts.clinicName}. ` +
    `Confirmando sua consulta no dia ${data} às ${hora}. ` +
    `Por favor responda SIM para confirmar. Obrigado.`
  );
}

// Mensagem para avisar um contato da lista de espera que abriu uma vaga mais
// cedo. O nome da clínica e o serviço entram quando disponíveis.
export function waitlistOfferMessage(opts: {
  patientName: string;
  clinicName: string | null;
  serviceName: string | null;
}): string {
  const primeiro = opts.patientName.split(" ")[0];
  const origem = opts.clinicName ? `, aqui é da ${opts.clinicName}` : "";
  const servico = opts.serviceName ? ` para ${opts.serviceName}` : "";
  return (
    `Olá ${primeiro}${origem}. ` +
    `Abriu uma vaga mais cedo${servico} e você está na nossa lista de espera. ` +
    `Quer aproveitar? Me responda por aqui que eu já reservo o horário para você.`
  );
}

// Mensagem para retomar contato quando o paciente faltou ou a consulta foi
// cancelada, oferecendo reagendamento.
export function reactivationMessage(opts: {
  patientName: string;
  clinicName: string;
  missed: boolean;
}): string {
  const primeiro = opts.patientName.split(" ")[0];
  const abertura = opts.missed
    ? `sentimos sua falta na última consulta`
    : `vimos que sua consulta foi cancelada`;
  return (
    `Olá ${primeiro}, aqui é da ${opts.clinicName}. ` +
    `${abertura.charAt(0).toUpperCase()}${abertura.slice(1)}. ` +
    `Quer que eu reserve um novo horário para você? É só me responder por aqui.`
  );
}
