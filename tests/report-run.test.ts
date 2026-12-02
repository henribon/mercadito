import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";

import { createTestDatabase, routePoolTo } from "./support/db.ts";
import { failNextSend, installFakeSmtp, resetMailer, SMTP_ENV, sentMail } from "./support/mailer.ts";
import {
  ESPOSA,
  ESPOSA_EMAIL,
  HENRI,
  HENRI_EMAIL,
  HOUSE,
  OUTRA_CASA,
  seedHouseholds,
  seedUsers,
} from "./support/fixtures.ts";
import { reportPeriod } from "../src/lib/report.ts";
import {
  deliverReport,
  loadMonthlyReport,
  reportTimeZone,
  sendMonthlyReports,
} from "../src/lib/report-run.ts";
import { SCHEMA_OUTDATED_MESSAGE } from "../src/lib/db.ts";

/**
 * O envio automatico do relatorio mensal: quem recebe, quem ja recebeu, quem
 * tem reserva, e o que acontece quando o SMTP falha no meio.
 */

Object.assign(process.env, SMTP_ENV);

const SAO_PAULO = "America/Sao_Paulo";
/** Outubro de 2026: o mes do relatorio nos testes. */
const OUTUBRO = reportPeriod(2026, 9, SAO_PAULO);

let db: PGlite;
let restore: () => void;
let uninstallSmtp: () => void;

before(async () => {
  db = await createTestDatabase();
  restore = routePoolTo(db);
  uninstallSmtp = installFakeSmtp();
  await seedUsers(db);
  await seedHouseholds(db);

  // Compras de outubro na casa de Henri; a casa alheia nao tem nenhuma.
  await db.exec(`
    insert into products (id, household_id, name, norm_name, unit)
      values ('aaaaaaaa-0000-0000-0000-00000000000a', '${HOUSE}', 'Arroz', 'ARROZ', 'UN');
    insert into purchases (id, household_id, store_name, access_key, total_amount, paid_amount, purchased_at, created_by)
      values ('cccccccc-0000-0000-0000-0000000000a1', '${HOUSE}', 'Mercado Um', 'CHAVE-1', 40, 40, '2026-10-05T15:00:00Z', '${HENRI}');
    insert into purchase_items (purchase_id, household_id, product_id, raw_description, quantity, unit, unit_price, total_price, position)
      values ('cccccccc-0000-0000-0000-0000000000a1', '${HOUSE}', 'aaaaaaaa-0000-0000-0000-00000000000a', 'ARROZ 5KG', 2, 'UN', 20, 40, 0);
  `);
});

after(() => {
  uninstallSmtp();
  restore();
});

beforeEach(() => resetMailer());

describe("fuso do envio automatico", () => {
  test("sem REPORT_TIMEZONE o relatorio usa Sao Paulo", () => {
    const previous = process.env.REPORT_TIMEZONE;
    delete process.env.REPORT_TIMEZONE;
    try {
      assert.equal(reportTimeZone(), SAO_PAULO);
    } finally {
      if (previous !== undefined) process.env.REPORT_TIMEZONE = previous;
    }
  });

  test("um fuso valido na variavel vence o padrao", () => {
    process.env.REPORT_TIMEZONE = "America/New_York";
    try {
      assert.equal(reportTimeZone(), "America/New_York");
    } finally {
      delete process.env.REPORT_TIMEZONE;
    }
  });

  test("um fuso invalido na variavel cai para Sao Paulo", () => {
    process.env.REPORT_TIMEZONE = "Marte/Olympus";
    try {
      assert.equal(reportTimeZone(), SAO_PAULO);
    } finally {
      delete process.env.REPORT_TIMEZONE;
    }
  });
});

describe("dados do relatorio", () => {
  test("carrega as compras da casa no periodo, sem trazer a casa vizinha", async () => {
    const report = await loadMonthlyReport(HOUSE, OUTUBRO);

    assert.equal(report.purchaseCount, 1);
    assert.equal(report.total, 40);
  });

  test("casa sem nenhuma compra gera relatorio vazio", async () => {
    const report = await loadMonthlyReport(OUTRA_CASA, OUTUBRO);
    assert.equal(report.purchaseCount, 0);
  });
});

describe("entrega de um relatorio", () => {
  test("manda para o destino com o primeiro nome de quem recebe", async () => {
    const report = await loadMonthlyReport(HOUSE, OUTUBRO);

    const ok = await deliverReport(report, {
      householdName: "Nossa casa",
      email: HENRI_EMAIL,
      name: "Henri Bonrec",
    });

    assert.equal(ok, true);
    const message = sentMail.at(-1);
    assert.equal(message?.to, HENRI_EMAIL);
    assert.match(message?.html ?? "", /Henri/);
    assert.doesNotMatch(message?.html ?? "", /Bonrec/);
  });

  test("sem nome cadastrado o relatorio sai sem saudacao personalizada", async () => {
    const report = await loadMonthlyReport(HOUSE, OUTUBRO);

    await deliverReport(report, { householdName: "Casa", email: ESPOSA_EMAIL, name: "   " });

    assert.equal(sentMail.at(-1)?.to, ESPOSA_EMAIL);
  });
});

describe("envio mensal", () => {
  test("envia uma vez para quem recebe e pula a casa sem compras", async () => {
    const result = await sendMonthlyReports({ period: OUTUBRO });

    assert.equal(result.month, "2026-10");
    // Henri e a esposa recebem o relatorio da casa com compra.
    assert.equal(result.sent, 2);
    assert.equal(result.alreadySent, 0);
    // A casa alheia nao tem compra: conta como vazia, e nao manda nada.
    assert.equal(result.emptyHouseholds, 1);
    assert.equal(result.failed, 0);

    const destinations = sentMail.map((message) => message.to).sort();
    assert.deepEqual(destinations, [ESPOSA_EMAIL, HENRI_EMAIL].sort());
  });

  test("rodar de novo no mesmo mes nao manda de novo para ninguem", async () => {
    const result = await sendMonthlyReports({ period: OUTUBRO });

    assert.equal(result.sent, 0);
    assert.equal(result.alreadySent, 2);
    assert.equal(sentMail.length, 0);
  });

  test("sem periodo explicito, o envio fecha o mes anterior ao 'agora'", async () => {
    // 1 de novembro de 2026, 08h de Sao Paulo: fecha outubro.
    const result = await sendMonthlyReports({
      now: new Date("2026-11-01T11:00:00Z"),
    });

    assert.equal(result.month, "2026-10");
    assert.equal(result.alreadySent, 2);
  });

  test("quem desligou o relatorio nao entra na lista", async () => {
    await db.exec(`update household_members set monthly_report = false where user_id = '${ESPOSA}'`);
    try {
      resetMailer();
      // Mes novo, sem reservas: so Henri deveria receber.
      const novembro = reportPeriod(2026, 10, SAO_PAULO);
      await db.exec(`
        insert into purchases (id, household_id, store_name, access_key, total_amount, paid_amount, purchased_at, created_by)
          values ('cccccccc-0000-0000-0000-0000000000a2', '${HOUSE}', 'Mercado Dois', 'CHAVE-2', 10, 10, '2026-11-03T15:00:00Z', '${HENRI}');
      `);

      const result = await sendMonthlyReports({ period: novembro });

      assert.equal(result.sent, 1);
      assert.deepEqual(sentMail.map((message) => message.to), [HENRI_EMAIL]);
    } finally {
      await db.exec(`update household_members set monthly_report = true where user_id = '${ESPOSA}'`);
    }
  });

  test("falha no SMTP solta a reserva: a proxima rodada tenta de novo so quem faltou", async () => {
    // Dezembro: mes limpo, sem reservas.
    const dezembro = reportPeriod(2026, 11, SAO_PAULO);
    await db.exec(`
      insert into purchases (id, household_id, store_name, access_key, total_amount, paid_amount, purchased_at, created_by)
        values ('cccccccc-0000-0000-0000-0000000000a3', '${HOUSE}', 'Mercado Tres', 'CHAVE-3', 15, 15, '2026-12-02T15:00:00Z', '${HENRI}');
    `);

    // A primeira mensagem (quem vem primeiro na lista) falha; a outra sai.
    failNextSend(new Error("caixa cheia"));
    const primeira = await sendMonthlyReports({ period: dezembro });

    assert.equal(primeira.failed, 1);
    assert.equal(primeira.sent, 1);

    const segunda = await sendMonthlyReports({ period: dezembro });
    assert.equal(segunda.sent, 1, "quem falhou tenta de novo");
    assert.equal(segunda.alreadySent, 1, "quem ja recebeu nao recebe duas vezes");
  });

  test("erro que nao e de schema na consulta de destinatarios e relancado", async () => {
    const original = db.query.bind(db);
    db.query = (async (sql: string, params?: unknown[]) => {
      if (String(sql).includes("household_members m")) throw new Error("banco fora do ar");
      return original(sql, params);
    }) as typeof db.query;

    try {
      await assert.rejects(sendMonthlyReports({ period: OUTUBRO }), {
        message: "banco fora do ar",
      });
    } finally {
      db.query = original;
    }
  });

  test("schema sem a coluna do destino vira mensagem para rodar o db:setup", async () => {
    await db.exec(`alter table household_members rename column report_email to report_email_guardada`);
    try {
      await assert.rejects(sendMonthlyReports({ period: OUTUBRO }), {
        message: SCHEMA_OUTDATED_MESSAGE,
      });
    } finally {
      await db.exec(`alter table household_members rename column report_email_guardada to report_email`);
    }
  });

  test("o destino escolhido na aba Conta vence o e-mail de login", async () => {
    // Janeiro de 2027 e um mes limpo: sem reservas e com uma compra propria.
    const janeiro = reportPeriod(2027, 0, SAO_PAULO);
    await db.exec(`
      insert into purchases (id, household_id, store_name, access_key, total_amount, paid_amount, purchased_at, created_by)
        values ('cccccccc-0000-0000-0000-0000000000a4', '${HOUSE}', 'Mercado Quatro', 'CHAVE-4', 12, 12, '2027-01-07T15:00:00Z', '${HENRI}');
      update household_members set report_email = 'casa.nova@exemplo.test' where user_id = '${HENRI}';
    `);
    try {
      resetMailer();
      const result = await sendMonthlyReports({ period: janeiro });

      assert.equal(result.sent, 2);
      assert.ok(sentMail.some((message) => message.to === "casa.nova@exemplo.test"));
      assert.ok(!sentMail.some((message) => message.to === HENRI_EMAIL));
    } finally {
      await db.exec(`update household_members set report_email = null where user_id = '${HENRI}'`);
    }
  });
});
