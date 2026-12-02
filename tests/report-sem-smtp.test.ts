import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { setRequestHeaders } from "./support/stubs/next-headers.ts";

import { createTestDatabase, routePoolTo } from "./support/db.ts";
import {
  HENRI,
  HENRI_EMAIL,
  seedHouseholds,
  seedUsers,
  setPassword,
  signInWithPassword,
} from "./support/fixtures.ts";
import { reportPeriod } from "../src/lib/report.ts";
import { sendReportNow } from "../src/lib/actions.ts";
import { deliverReport, loadMonthlyReport, sendMonthlyReports } from "../src/lib/report-run.ts";

/**
 * Sem SMTP configurado no servidor: nenhum relatorio pode sair, e cada caminho
 * deve dizer isso de um jeito que a tela (ou o agendador) consiga mostrar.
 *
 * Arquivo proprio porque o transporte de e-mail e resolvido uma vez por
 * processo: aqui o ambiente fica sem SMTP de proposito.
 */

for (const key of ["SMTP_HOST", "SMTP_USER", "SMTP_PASS", "SMTP_FROM"]) {
  delete process.env[key];
}

let db: PGlite;
let restore: () => void;

before(async () => {
  db = await createTestDatabase();
  restore = routePoolTo(db);
  await seedUsers(db);
  await seedHouseholds(db);
  await setPassword(db, HENRI);
  setRequestHeaders({ cookie: await signInWithPassword(HENRI_EMAIL) });
});

after(() => restore());

describe("sem SMTP", () => {
  test("pedido na mao avisa que o servidor nao tem como mandar", async () => {
    const result = await sendReportNow({ year: 2026, month: 9, timeZone: "America/Sao_Paulo" });

    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.message, /SMTP.*não está configurado/);
  });

  test("o envio automatico nao roda: explode com a mensagem de configuracao", async () => {
    await assert.rejects(
      sendMonthlyReports({ period: reportPeriod(2026, 9, "America/Sao_Paulo") }),
      { message: /SMTP não configurado/ },
    );
  });

  test("entregar um relatorio sem SMTP devolve false, sem excecao", async () => {
    const report = await loadMonthlyReport(
      "11111111-1111-1111-1111-111111111111",
      reportPeriod(2026, 9, "America/Sao_Paulo"),
    );

    const sent = await deliverReport(report, {
      householdName: "Casa",
      email: HENRI_EMAIL,
      name: null,
    });

    assert.equal(sent, false);
  });
});
