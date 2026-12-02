import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";

import { setRequestHeaders } from "./support/stubs/next-headers.ts";

import { createTestDatabase, routePoolTo } from "./support/db.ts";
import {
  ESPOSA,
  ESPOSA_EMAIL,
  HENRI,
  HENRI_EMAIL,
  HOUSE,
  OUTRA_CASA,
  seedHouseholds,
  seedUsers,
  setPassword,
  signInWithPassword,
} from "./support/fixtures.ts";
import {
  currentUser,
  getMembership,
  requireMembership,
  requireUser,
} from "../src/lib/session.ts";

/**
 * A fronteira de seguranca: quem esta logado e de qual casa. Toda Server
 * Action passa por aqui, entao um erro nesta camada vaza dados entre casas.
 */

let db: PGlite;
let restore: () => void;
let cookieHenri: string;

before(async () => {
  db = await createTestDatabase();
  restore = routePoolTo(db);
  await seedUsers(db);
  await seedHouseholds(db);
  await setPassword(db, HENRI);
  await setPassword(db, ESPOSA);
  cookieHenri = await signInWithPassword(HENRI_EMAIL);
});

after(() => restore());

beforeEach(() => setRequestHeaders({}));

describe("usuario atual", () => {
  test("sem cookie de sessao nao ha usuario", async () => {
    assert.equal(await currentUser(), null);
  });

  test("com um cookie que nao e sessao valida, tambem nao ha usuario", async () => {
    setRequestHeaders({ cookie: "better-auth.session_token=invalido.invalido" });
    assert.equal(await currentUser(), null);
  });

  test("com sessao valida devolve id, e-mail e nome", async () => {
    setRequestHeaders({ cookie: cookieHenri });

    assert.deepEqual(await currentUser(), {
      id: HENRI,
      email: HENRI_EMAIL,
      name: "Henri Bonrec",
    });
  });

  test("usuario sem nome cadastrado devolve o nome que existe", async () => {
    setRequestHeaders({ cookie: await signInWithPassword(ESPOSA_EMAIL) });

    const user = await currentUser();
    assert.equal(user?.id, ESPOSA);
    assert.equal(user?.name, "Esposa");
  });

  test("requireUser explode sem sessao, com mensagem para o usuario", async () => {
    await assert.rejects(requireUser(), { message: "Não autenticado." });
  });

  test("requireUser devolve o usuario quando ha sessao", async () => {
    setRequestHeaders({ cookie: cookieHenri });
    assert.equal((await requireUser()).id, HENRI);
  });
});

describe("casa do usuario", () => {
  test("sem sessao nao ha casa", async () => {
    assert.equal(await getMembership(), null);
  });

  test("usuario logado sem casa: getMembership devolve null", async () => {
    await db.exec(`
      insert into "user" (id, name, email) values ('user-sem-casa', 'Sem casa', 'semcasa@example.com');
    `);
    await setPassword(db, "user-sem-casa");
    setRequestHeaders({ cookie: await signInWithPassword("semcasa@example.com") });

    assert.equal(await getMembership(), null);
    await assert.rejects(requireMembership(), {
      message: "Você ainda não faz parte de uma casa.",
    });
  });

  test("usuario de uma casa recebe o usuario e a casa", async () => {
    setRequestHeaders({ cookie: cookieHenri });

    const membership = await getMembership();
    assert.equal(membership?.user.id, HENRI);
    assert.equal(membership?.household.id, HOUSE);
    assert.equal(membership?.household.name, "Nossa casa");
  });

  test("requireMembership devolve a casa de quem pediu", async () => {
    setRequestHeaders({ cookie: cookieHenri });

    const membership = await requireMembership();
    assert.equal(membership.household.id, HOUSE);
    assert.notEqual(membership.household.id, OUTRA_CASA);
  });
});
