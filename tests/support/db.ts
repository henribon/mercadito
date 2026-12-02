import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

import { pool } from "../../src/lib/db.ts";

/**
 * Banco de testes: o Postgres de verdade (PGlite, compilado para WASM) com o
 * schema de producao. Serve tanto para as consultas diretas quanto para o
 * pool que o app usa — routePoolTo() redireciona as chamadas do pool para ele,
 * entao o codigo de producao roda sem nenhum Postgres remoto.
 */

const here = dirname(fileURLToPath(import.meta.url));

export const SCHEMA = readFileSync(join(here, "..", "..", "neon", "schema.sql"), "utf8");

/**
 * Tabelas que o `npx auth@latest migrate` cria (o README explica). O schema da
 * aplicacao referencia "user", e o Better Auth precisa de session, account e
 * verification para o login funcionar.
 */
export const AUTH_STUB = `
  create table "user" (
    id             text primary key,
    name           text,
    email          text not null unique,
    "emailVerified" boolean not null default false,
    image          text,
    "createdAt"    timestamptz not null default now(),
    "updatedAt"    timestamptz not null default now()
  );

  create table session (
    id          text primary key,
    "expiresAt" timestamptz not null,
    token       text not null unique,
    "createdAt" timestamptz not null default now(),
    "updatedAt" timestamptz not null default now(),
    "ipAddress" text,
    "userAgent" text,
    "userId"    text not null references "user"(id) on delete cascade
  );

  create table account (
    id                       text primary key,
    "accountId"              text not null,
    "providerId"             text not null,
    "userId"                 text not null references "user"(id) on delete cascade,
    "accessToken"            text,
    "refreshToken"           text,
    "idToken"                text,
    "accessTokenExpiresAt"   timestamptz,
    "refreshTokenExpiresAt"  timestamptz,
    scope                    text,
    password                 text,
    "createdAt"              timestamptz not null default now(),
    "updatedAt"              timestamptz not null default now()
  );

  create table verification (
    id           text primary key,
    identifier   text not null,
    value        text not null,
    "expiresAt"  timestamptz not null,
    "createdAt"  timestamptz not null default now(),
    "updatedAt"  timestamptz not null default now()
  );
`;

/** Banco novo, vazio, com o schema da aplicacao e as tabelas de auth. */
export async function createTestDatabase(): Promise<PGlite> {
  const db = await PGlite.create({ extensions: { pg_trgm } });
  await db.exec(AUTH_STUB);
  await db.exec(SCHEMA);
  return db;
}

const OID_INT8 = 20;
const OID_NUMERIC = 1700;
const OID_TIMESTAMPTZ = 1184;

/**
 * Mesmas conversoes do pg (ver src/lib/db.ts): numeric vira numero, timestamptz
 * vira ISO e bigint continua string. Sem isto o teste veria tipos que a
 * producao nunca entrega.
 */
function toPgShape(result: {
  rows: unknown[];
  fields: { name: string; dataTypeID: number }[];
  affectedRows?: number;
}) {
  const rows = (result.rows as Record<string, unknown>[]).map((row) => {
    const shaped: Record<string, unknown> = { ...row };
    for (const field of result.fields) {
      const value = shaped[field.name];
      if (value === null || value === undefined) continue;
      if (field.dataTypeID === OID_NUMERIC) shaped[field.name] = Number(value);
      else if (field.dataTypeID === OID_INT8) shaped[field.name] = String(value);
      else if (field.dataTypeID === OID_TIMESTAMPTZ && value instanceof Date) {
        shaped[field.name] = value.toISOString();
      }
    }
    return shaped;
  });

  return { rows, rowCount: result.affectedRows ?? rows.length, command: "", fields: result.fields };
}

/** Consultas ao PGlite que ainda nao terminaram. */
const emVoo = new Set<Promise<unknown>>();

/**
 * Espera as consultas em andamento, inclusive as que outras consultas disparam
 * em seguida. Um componente que continua buscando dados depois do fim do teste
 * faria essas consultas cair no Postgres de verdade se nao esperassemos.
 */
export async function aguardarConsultas(): Promise<void> {
  // Uma rodada pode disparar outra consulta logo depois (ex.: a sessao e
  // lida antes do pedido de dados), entao damos uma volta de tarefa extra.
  for (let rodada = 0; rodada < 3; rodada += 1) {
    while (emVoo.size > 0) await Promise.allSettled([...emVoo]);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Depois de `restore()`, qualquer consulta ao pool e um erro, nunca um banco real. */
const FORA_DO_TESTE = async (): Promise<never> => {
  throw new Error(
    "Consulta ao banco depois do fim do teste. Espere com aguardarConsultas() antes de restaurar.",
  );
};

/**
 * Faz o pool de producao (src/lib/db.ts) falar com o PGlite ate a funcao
 * devolvida ser chamada. Os testes que usam isto nao podem rodar em paralelo.
 *
 * Antes de restaurar, chame `aguardarConsultas()`: sem isso, a restauracao
 * deixaria consultas pendentes sem banco.
 */
export function routePoolTo(db: PGlite): () => void {
  const target = pool as unknown as Record<string, unknown>;

  const run = (text: string, params: unknown[] = []) => {
    const consulta = db.query(text, params).then(toPgShape);
    emVoo.add(consulta);
    const terminou = () => {
      emVoo.delete(consulta);
    };
    consulta.then(terminou, terminou);
    return consulta;
  };

  target.query = run;
  target.connect = async () => ({ query: run, release: () => undefined });

  return () => {
    target.query = FORA_DO_TESTE;
    target.connect = FORA_DO_TESTE;
  };
}
