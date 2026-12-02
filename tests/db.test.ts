import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { types as pgTypes } from "pg";

import {
  isSchemaOutdated,
  pgErrorCode,
  pool,
  query,
  queryOne,
  SCHEMA_OUTDATED_MESSAGE,
  sslOptionsFor,
  stripSslParams,
  transaction,
} from "../src/lib/db.ts";
import { createTestDatabase, routePoolTo } from "./support/db.ts";

/**
 * A camada de acesso: SSL por host, limpeza da connection string, conversao de
 * tipos e as formas de consulta (query, queryOne, transaction).
 */

describe("SSL", () => {
  test("sem URL nao ha SSL a configurar", () => {
    assert.equal(sslOptionsFor(undefined), undefined);
  });

  test("banco local nao usa SSL", () => {
    assert.equal(sslOptionsFor("postgresql://u:p@localhost:5432/db"), undefined);
    assert.equal(sslOptionsFor("postgresql://u:p@127.0.0.1:5432/db"), undefined);
    assert.equal(sslOptionsFor("postgresql://u:p@[::1]:5432/db"), undefined);
  });

  test("Neon usa SSL com verificacao do certificado", () => {
    assert.deepEqual(
      sslOptionsFor("postgresql://u:p@ep-x-pooler.neon.tech/db?sslmode=require"),
      { rejectUnauthorized: true },
    );
  });

  test("texto que nao e URL cai para sem SSL, sem explodir", () => {
    assert.equal(sslOptionsFor("nao e uma url"), undefined);
  });
});

describe("connection string", () => {
  test("tira sslmode e channel_binding, que o SSL ja define acima", () => {
    assert.equal(
      stripSslParams(
        "postgresql://u:p@host.neon.tech/db?sslmode=require&channel_binding=require&application_name=x",
      ),
      "postgresql://u:p@host.neon.tech/db?application_name=x",
    );
  });

  test("sem URL devolve o que veio (undefined ou vazio)", () => {
    assert.equal(stripSslParams(undefined), undefined);
    assert.equal(stripSslParams(""), "");
  });

  test("texto que nao e URL volta sem mudanca", () => {
    assert.equal(stripSslParams("nao e uma url"), "nao e uma url");
  });
});

describe("erros do Postgres", () => {
  test("codigo de erro sai de erros do driver", () => {
    assert.equal(pgErrorCode({ code: "23505" }), "23505");
    assert.equal(pgErrorCode(new Error("sem codigo")), null);
    assert.equal(pgErrorCode({ code: 42 }), null);
    assert.equal(pgErrorCode(null), null);
    assert.equal(pgErrorCode("texto"), null);
  });

  test("tabela ou coluna ausente = schema desatualizado", () => {
    assert.equal(isSchemaOutdated({ code: "42P01" }), true);
    assert.equal(isSchemaOutdated({ code: "42703" }), true);
    assert.equal(isSchemaOutdated({ code: "23505" }), false);
    assert.equal(isSchemaOutdated(new Error("x")), false);
  });

  test("a mensagem manda rodar o db:setup", () => {
    assert.match(SCHEMA_OUTDATED_MESSAGE, /db:setup/);
  });
});

describe("conversao de tipos do driver", () => {
  test("numeric chega como numero, nao como string", () => {
    const parse = pgTypes.getTypeParser(pgTypes.builtins.NUMERIC);
    assert.equal(parse("12.50"), 12.5);
  });

  test("timestamptz chega como ISO", () => {
    const parse = pgTypes.getTypeParser(pgTypes.builtins.TIMESTAMPTZ);
    assert.equal(parse("2026-10-03 12:00:00+00"), "2026-10-03T12:00:00.000Z");
  });
});

describe("consultas no banco", () => {
  let db: PGlite;
  let restore: () => void;

  before(async () => {
    db = await createTestDatabase();
    restore = routePoolTo(db);
    await db.exec(`insert into "user" (id, name, email) values ('u1', 'Um', 'um@example.com')`);
  });

  after(() => restore());

  test("query devolve todas as linhas", async () => {
    const rows = await query<{ id: string }>(`select id from "user" order by id`);
    assert.deepEqual(rows, [{ id: "u1" }]);
  });

  test("queryOne devolve a primeira linha, ou null quando nao ha", async () => {
    assert.deepEqual(await queryOne(`select id from "user" where id = $1`, ["u1"]), {
      id: "u1",
    });
    assert.equal(await queryOne(`select id from "user" where id = $1`, ["nao"]), null);
  });

  test("numeric volta como numero e contagem como string (como o pg)", async () => {
    const row = await queryOne<{ n: number; c: string }>(
      `select 2.5::numeric as n, count(*) as c from "user"`,
    );
    assert.equal(row?.n, 2.5);
    assert.equal(row?.c, "1");
  });

  test("transaction confirma o que foi feito", async () => {
    await transaction(async (client) => {
      await client.query(
        `insert into "user" (id, name, email) values ('u2', 'Dois', 'dois@example.com')`,
      );
    });
    assert.deepEqual(await queryOne(`select id from "user" where id = 'u2'`), { id: "u2" });
  });

  test("transaction desfaz tudo quando o bloco explode", async () => {
    await assert.rejects(
      transaction(async (client) => {
        await client.query(
          `insert into "user" (id, name, email) values ('u3', 'Tres', 'tres@example.com')`,
        );
        throw new Error("falhou no meio");
      }),
      { message: "falhou no meio" },
    );

    assert.equal(await queryOne(`select id from "user" where id = 'u3'`), null);
  });

  test("o pool exportado e o que o resto do app usa", () => {
    assert.equal(typeof pool.query, "function");
  });
});
