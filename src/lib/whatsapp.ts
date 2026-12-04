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
  const data = opts.startsAt.toLocaleDateString("pt-BR");
  const hora = opts.startsAt.toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  });
  const primeiro = opts.patientName.split(" ")[0];
  return (
    `Olá ${primeiro}, aqui é da ${opts.clinicName}. ` +
    `Confirmando sua consulta no dia ${data} às ${hora}. ` +
    `Por favor responda SIM para confirmar. Obrigado.`
  );
}
