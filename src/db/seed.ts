import "dotenv/config";
import bcrypt from "bcryptjs";
import { db } from "./index";
import { companies, clinics, users, patients, appointments } from "./schema";

async function main() {
  console.log("Limpando dados antigos...");
  await db.delete(appointments);
  await db.delete(patients);
  await db.delete(users);
  await db.delete(clinics);
  await db.delete(companies);

  const pass = await bcrypt.hash("demo1234", 10);

  // Empresa principal com duas clínicas.
  const [demo] = await db
    .insert(companies)
    .values({ name: "Clínica Demo" })
    .returning();

  const [centro, shopping] = await db
    .insert(clinics)
    .values([
      { companyId: demo.id, name: "Unidade Centro" },
      { companyId: demo.id, name: "Unidade Shopping" },
    ])
    .returning();

  const [, , drCentro] = await db
    .insert(users)
    .values([
      {
        companyId: demo.id,
        clinicId: null,
        name: "Dono Demo",
        email: "dono@demo.test",
        passwordHash: pass,
        role: "owner",
      },
      {
        companyId: demo.id,
        clinicId: centro.id,
        name: "Admin Centro",
        email: "admin.centro@demo.test",
        passwordHash: pass,
        role: "admin",
      },
      {
        companyId: demo.id,
        clinicId: centro.id,
        name: "Dr. Ricardo",
        email: "medico@demo.test",
        passwordHash: pass,
        role: "doctor",
      },
      {
        companyId: demo.id,
        clinicId: centro.id,
        name: "Secretária Centro",
        email: "secretaria@demo.test",
        passwordHash: pass,
        role: "secretary",
      },
    ])
    .returning();

  // Segunda empresa, para provar o isolamento entre inquilinos.
  const [outra] = await db
    .insert(companies)
    .values({ name: "Outra Empresa" })
    .returning();
  const [outraClinica] = await db
    .insert(clinics)
    .values({ companyId: outra.id, name: "Unidade Única" })
    .returning();
  await db.insert(users).values({
    companyId: outra.id,
    clinicId: null,
    name: "Dono Outra",
    email: "dono@outra.test",
    passwordHash: pass,
    role: "owner",
  });

  // Pacientes.
  const [p1, p2] = await db
    .insert(patients)
    .values([
      {
        companyId: demo.id,
        clinicId: centro.id,
        name: "Maria Silva",
        phone: "5562999990001",
        notes: "Retorno de rotina.",
      },
      {
        companyId: demo.id,
        clinicId: centro.id,
        name: "João Pereira",
        phone: "5562999990002",
      },
      {
        companyId: demo.id,
        clinicId: shopping.id,
        name: "Ana Costa",
        phone: "5562999990003",
      },
      {
        companyId: outra.id,
        clinicId: outraClinica.id,
        name: "Paciente Da Outra Empresa",
        phone: "5562999990009",
      },
    ])
    .returning();

  // Agendamentos de hoje.
  const now = new Date();
  const at = (h: number, m = 0) => {
    const d = new Date(now);
    d.setHours(h, m, 0, 0);
    return d;
  };
  await db.insert(appointments).values([
    {
      companyId: demo.id,
      clinicId: centro.id,
      patientId: p1.id,
      doctorId: drCentro.id,
      startsAt: at(9, 0),
      endsAt: at(9, 30),
      status: "confirmed",
      reason: "Consulta de retorno",
    },
    {
      companyId: demo.id,
      clinicId: centro.id,
      patientId: p2.id,
      doctorId: drCentro.id,
      startsAt: at(10, 0),
      endsAt: at(10, 30),
      status: "scheduled",
      reason: "Primeira consulta",
    },
  ]);

  console.log("Seed concluído.");
  console.log("Login: dono@demo.test / demo1234 (e admin.centro@, medico@, secretaria@).");
  console.log("Isolamento: dono@outra.test / demo1234 (não deve ver dados da Clínica Demo).");
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
