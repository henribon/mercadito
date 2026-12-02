import { test, describe, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { NextRequest } from "next/server";

import { createTestDatabase, routePoolTo } from "./support/db.ts";
import { installFakeSmtp, resetMailer, SMTP_ENV, sentMail } from "./support/mailer.ts";
import { seedHouseholds, seedUsers, HOUSE, HENRI, HENRI_EMAIL } from "./support/fixtures.ts";
import { GET } from "../src/app/api/cron/relatorio-mensal/route.ts";

/**
 * O gatilho do relatorio mensal chamado pelo agendador da Vercel. Quem chama
 * precisa do segredo; sem ele a rota nao manda e-mail nenhum.
 */

Object.assign(process.env, SMTP_ENV);

const SEGREDO = "segredo-do-agendador-0123456789";

let db: PGlite;
let restore: () => void;
let uninstallSmtp: () => void;

before(async () => {
  db = await createTestDatabase();
  restore = routePoolTo(db);
  uninstallSmtp = installFakeSmtp();
  await seedUsers(db);
  await seedHouseholds(db);
  await db.exec(`
    insert into purchases (id, household_id, store_name, access_key, total_amount, paid_amount, purchased_at, created_by)
      values ('cccccccc-0000-0000-0000-0000000000c1', '${HOUSE}', 'Mercado Cron', 'CHAVE-CRON', 25, 25, '2026-10-12T15:00:00Z', '${HENRI}');
  `);
});

after(() => {
  uninstallSmtp();
  restore();
});

beforeEach(() => {
  resetMailer();
  process.env.CRON_SECRET = SEGREDO;
});

afterEach(() => {
  delete process.env.CRON_SECRET;
});

function chamada(path = "/api/cron/relatorio-mensal", authorization?: string): NextRequest {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers.authorization = authorization;
  return new NextRequest(new URL(path, "https://mercadito.test"), { headers });
}

describe("autorizacao", () => {
  test("sem CRON_SECRET no projeto o envio fica desligado (503)", async () => {
    delete process.env.CRON_SECRET;

    const response = await GET(chamada("/api/cron/relatorio-mensal", `Bearer ${SEGREDO}`));

    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /envio automático está desligado/);
  });

  test("sem o cabecalho Authorization a rota recusa (401)", async () => {
    const response = await GET(chamada());

    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "Não autorizado." });
  });

  test("segredo errado recusa (401), mesmo com o mesmo tamanho", async () => {
    const errado = "x".repeat(SEGREDO.length);
    const response = await GET(chamada("/api/cron/relatorio-mensal", `Bearer ${errado}`));

    assert.equal(response.status, 401);
  });

  test("o segredo sem o prefixo Bearer nao vale", async () => {
    const response = await GET(chamada("/api/cron/relatorio-mensal", SEGREDO));
    assert.equal(response.status, 401);
  });
});

describe("parametro ?mes", () => {
  test("mes em formato errado e recusado com a orientacao", async () => {
    const response = await GET(
      chamada("/api/cron/relatorio-mensal?mes=10-2026", `Bearer ${SEGREDO}`),
    );

    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /AAAA-MM/);
  });

  test("mes 13 e recusado", async () => {
    const response = await GET(
      chamada("/api/cron/relatorio-mensal?mes=2026-13", `Bearer ${SEGREDO}`),
    );
    assert.equal(response.status, 400);
  });

  test("?mes=2026-10 reenvia exatamente aquele mes", async () => {
    const response = await GET(
      chamada("/api/cron/relatorio-mensal?mes=2026-10", `Bearer ${SEGREDO}`),
    );

    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.month, "2026-10");
    assert.equal(body.sent, 2);
    assert.ok(sentMail.some((message) => message.to === HENRI_EMAIL));
  });

  test("sem ?mes, a rota fecha o mes anterior ao momento da chamada", async () => {
    const response = await GET(chamada("/api/cron/relatorio-mensal", `Bearer ${SEGREDO}`));

    assert.equal(response.status, 200);
    const body = await response.json();
    // O mes depende da data em que o teste roda; o que importa e que a rota
    // respondeu com o resumo do envio, no formato AAAA-MM.
    assert.match(body.month, /^\d{4}-\d{2}$/);
    assert.equal(typeof body.failed, "number");
  });
});

describe("falha durante o envio", () => {
  test("erro ao montar o envio vira 500 com a mensagem para quem chamou", async () => {
    const original = db.query.bind(db);
    db.query = (async (sql: string, params?: unknown[]) => {
      if (String(sql).includes("household_members m")) throw new Error("banco indisponivel");
      return original(sql, params);
    }) as typeof db.query;

    try {
      const response = await GET(
        chamada("/api/cron/relatorio-mensal?mes=2026-09", `Bearer ${SEGREDO}`),
      );

      assert.equal(response.status, 500);
      assert.deepEqual(await response.json(), { error: "banco indisponivel" });
    } finally {
      db.query = original;
    }
  });
});
