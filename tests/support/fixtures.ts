import type { PGlite } from "@electric-sql/pglite";

import { authApi } from "./auth-api.ts";
import { hashPassword } from "../../src/lib/password.ts";
import { UPSERT_USER_PASSWORD } from "../../src/lib/sql.ts";

/** Ids fixos: os testes ficam legiveis e as asserções nao dependem de sorteio. */
export const HOUSE = "11111111-1111-1111-1111-111111111111";
export const OUTRA_CASA = "22222222-2222-2222-2222-222222222222";
export const HENRI = "user-henri";
export const ESPOSA = "user-esposa";
export const ESTRANHO = "user-estranho";

export const HENRI_EMAIL = "henri.bonrec@example.com";
export const ESPOSA_EMAIL = "esposa@example.com";
export const ESTRANHO_EMAIL = "estranho@example.com";
export const SENHA = "segredo-123";

/** Cria usuarios (sem casa). */
export async function seedUsers(db: PGlite): Promise<void> {
  await db.exec(`
    insert into "user" (id, name, email) values
      ('${HENRI}', 'Henri Bonrec', '${HENRI_EMAIL}'),
      ('${ESPOSA}', 'Esposa', '${ESPOSA_EMAIL}'),
      ('${ESTRANHO}', null, '${ESTRANHO_EMAIL}');
  `);
}

/** Uma casa com Henri e a esposa dentro, e outra casa alheia com um estranho. */
export async function seedHouseholds(db: PGlite): Promise<void> {
  await db.exec(`
    insert into households (id, name, invite_code) values
      ('${HOUSE}', 'Nossa casa', 'ABC123'),
      ('${OUTRA_CASA}', 'Casa alheia', 'XYZ789');

    insert into household_members (household_id, user_id, display_name) values
      ('${HOUSE}', '${HENRI}', 'Henri'),
      ('${HOUSE}', '${ESPOSA}', null),
      ('${OUTRA_CASA}', '${ESTRANHO}', 'Estranho');
  `);
}

/** Define a senha de um usuario direto no banco (o fluxo real esta em auth.test.ts). */
export async function setPassword(db: PGlite, userId: string, senha = SENHA): Promise<void> {
  await db.query(UPSERT_USER_PASSWORD, [userId, await hashPassword(senha)]);
}

/**
 * Entra com e-mail e senha pelo endpoint real do Better Auth e devolve o
 * cookie de sessao, pronto para ir no cabecalho de uma proxima chamada.
 */
export async function signInWithPassword(email: string, senha = SENHA): Promise<string> {
  const response = await authApi.entrarComSenha({
    body: { email, senha },
    asResponse: true,
  });
  if (!response.ok) throw new Error(`login falhou: ${response.status}`);

  const cookie = response.headers
    .getSetCookie()
    .find((value: string) => value.startsWith("better-auth.session_token="));
  if (!cookie) throw new Error("login sem cookie de sessao");

  return cookie.split(";")[0];
}
