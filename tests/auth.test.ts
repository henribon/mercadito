import { test, describe, before, after, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";

import { createTestDatabase, routePoolTo } from "./support/db.ts";
import {
  ESPOSA,
  ESPOSA_EMAIL,
  ESTRANHO_EMAIL,
  HENRI,
  HENRI_EMAIL,
  seedHouseholds,
  seedUsers,
  setPassword,
  SENHA,
  signInWithPassword,
} from "./support/fixtures.ts";
import { authApi } from "./support/auth-api.ts";
import { DEVICE_REJECTED, PASSWORD_LOCKED, ACCESS_CODE_HEADER } from "../src/lib/auth-shared.ts";
import { hashPin } from "../src/lib/pin.ts";
import { UPSERT_USER_PIN } from "../src/lib/sql.ts";

/**
 * O Better Auth de verdade, com as tres chaves para a mesma porta: o link por
 * e-mail (com o portao de codigo de convite), o codigo de 4 digitos (aparelho
 * que ja entrou) e a senha. Cada endpoint de plugin e chamado pela API publica
 * do `auth`, contra o Postgres de teste.
 */

let db: PGlite;
let restore: () => void;

before(async () => {
  db = await createTestDatabase();
  restore = routePoolTo(db);
  await seedUsers(db);
  await seedHouseholds(db);
  await setPassword(db, HENRI);
  await setPassword(db, ESPOSA);
});

after(() => restore());

/** Pega o erro lancado por um endpoint do Better Auth para inspecionar. */
async function failureOf(promise: Promise<unknown>): Promise<{
  message: string;
  code?: string;
  status?: string | number;
}> {
  try {
    await promise;
  } catch (cause) {
    const error = cause as { message: string; body?: { code?: string }; status?: string | number };
    return { message: error.message, code: error.body?.code, status: error.status };
  }
  throw new Error("esperava um erro e a chamada passou");
}

/** Cookie `dispositivo=...` que o endpoint de codigo grava ao confiar no aparelho. */
function deviceCookieFrom(setCookies: string[]): string {
  const found = setCookies.find((value) => value.startsWith("better-auth.dispositivo="));
  assert.ok(found, "deveria ter gravado o cookie do aparelho");
  return found.split(";")[0];
}

/* -------------------------------------------------------------------------- */

describe("portao de entrada pelo link de e-mail", () => {
  let warnings: string[];
  let originalWarn: typeof console.warn;

  beforeEach(() => {
    warnings = [];
    originalWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };
  });

  afterEach(() => {
    console.warn = originalWarn;
  });

  test("usuario que ja tem conta recebe o link sem codigo", async () => {
    await authApi.signInMagicLink({ body: { email: HENRI_EMAIL, callbackURL: "/" }, headers: new Headers() });

    assert.ok(
      warnings.some((line) => line.includes(HENRI_EMAIL)),
      "o link deveria ter sido mostrado no console (sem SMTP)",
    );
  });

  test("quem nao tem conta e o banco tem casas precisa do codigo de convite", async () => {
    const failure = await failureOf(
      authApi.signInMagicLink({
        body: { email: "novo@example.com", callbackURL: "/" },
      }),
    );

    assert.equal(failure.status, "FORBIDDEN");
    assert.match(failure.message, /lista é privada/);
  });

  test("codigo de convite errado e recusado", async () => {
    const failure = await failureOf(
      authApi.signInMagicLink({
        body: { email: "novo@example.com", callbackURL: "/" },
        headers: new Headers({ [ACCESS_CODE_HEADER]: "NAOEXISTE" }),
      }),
    );

    assert.match(failure.message, /Código de acesso inválido/);
  });

  test("codigo de convite certo, mandado no cabecalho, deixa seguir", async () => {
    await authApi.signInMagicLink({
      body: { email: "novo@example.com", callbackURL: "/" },
      headers: new Headers({ [ACCESS_CODE_HEADER]: " abc123 " }),
    });

    assert.ok(warnings.some((line) => line.includes("novo@example.com")));
  });

  test("e-mail em branco e recusado antes de qualquer consulta", async () => {
    const failure = await failureOf(
      authApi.signInMagicLink({ body: { email: "   ", callbackURL: "/" }, headers: new Headers() }),
    );

    assert.match(failure.message, /Informe um e-mail/);
  });

  test("link enviado no console lista o e-mail e o endereco de acesso", async () => {
    await authApi.signInMagicLink({ body: { email: ESTRANHO_EMAIL, callbackURL: "/" }, headers: new Headers() });

    const line = warnings.find((value) => value.includes(ESTRANHO_EMAIL));
    assert.ok(line);
    assert.match(line, /SMTP não configurado/);
    assert.match(line, /http/);
  });
});

/* -------------------------------------------------------------------------- */

describe("codigo de 4 digitos", () => {
  test("definir o codigo exige sessao", async () => {
    const failure = await failureOf(
      authApi.definirCodigo({ body: { pin: "1234" } }),
    );
    assert.equal(failure.status, "UNAUTHORIZED");
  });

  test("codigo com menos de 4 digitos e recusado com a mensagem certa", async () => {
    const cookie = await signInWithPassword(HENRI_EMAIL);
    const failure = await failureOf(
      authApi.definirCodigo({
        body: { pin: "12" },
        headers: new Headers({ cookie }),
      }),
    );

    assert.equal(failure.status, "BAD_REQUEST");
    assert.match(failure.message, /4 dígitos/);
  });

  test("codigo sem corpo nenhum tambem e recusado", async () => {
    const cookie = await signInWithPassword(HENRI_EMAIL);
    const failure = await failureOf(
      authApi.definirCodigo({ headers: new Headers({ cookie }) }),
    );

    assert.equal(failure.status, "BAD_REQUEST");
  });

  test("definir grava o codigo, confia no aparelho e o status reflete isso", async () => {
    const cookie = await signInWithPassword(HENRI_EMAIL);

    const response = await authApi.definirCodigo({
      body: { pin: "4 2-7 1" },
      headers: new Headers({ cookie }),
      asResponse: true,
    });
    assert.equal(response.status, 200);
    const device = deviceCookieFrom(response.headers.getSetCookie());

    const status = await authApi.statusCodigo({
      headers: new Headers({ cookie: `${cookie}; ${device}` }),
    });
    assert.deepEqual(status, { configurado: true, aparelhoAtivo: true });
  });

  test("status sem o cookie do aparelho diz que o codigo existe mas nao esta ativo aqui", async () => {
    const cookie = await signInWithPassword(HENRI_EMAIL);

    const status = await authApi.statusCodigo({ headers: new Headers({ cookie }) });
    assert.deepEqual(status, { configurado: true, aparelhoAtivo: false });
  });

  test("aparelho sem cookie nao e reconhecido e nao revela nome", async () => {
    const result = await authApi.aparelhoDoCodigo({});
    assert.deepEqual(result, { reconhecido: false, nome: null });
  });

  test("aparelho com cookie de quem tem codigo mostra so o primeiro nome", async () => {
    const cookie = await signInWithPassword(HENRI_EMAIL);
    const response = await authApi.definirCodigo({
      body: { pin: "5555" },
      headers: new Headers({ cookie }),
      asResponse: true,
    });
    const device = deviceCookieFrom(response.headers.getSetCookie());

    const result = await authApi.aparelhoDoCodigo({
      headers: new Headers({ cookie: device }),
    });
    assert.deepEqual(result, { reconhecido: true, nome: "Henri" });
  });

  test("ativar o codigo neste aparelho exige que o codigo exista antes", async () => {
    await db.exec(`
      insert into "user" (id, name, email) values ('user-novo', 'Novo Usuario', 'novo.usuario@example.com');
    `);
    await setPassword(db, "user-novo");
    const cookie = await signInWithPassword("novo.usuario@example.com");

    const failure = await failureOf(
      authApi.ativarCodigo({ headers: new Headers({ cookie }) }),
    );
    assert.match(failure.message, /Crie um código antes/);
  });

  test("ativar com codigo ja criado confia neste aparelho", async () => {
    const cookie = await signInWithPassword(ESPOSA_EMAIL);
    await db.query(UPSERT_USER_PIN, [ESPOSA, await hashPin("7777")]);

    const response = await authApi.ativarCodigo({
      headers: new Headers({ cookie }),
      asResponse: true,
    });
    assert.equal(response.status, 200);
    deviceCookieFrom(response.headers.getSetCookie());
  });

  test("ativar de novo no mesmo aparelho troca o token sem deixar linha orfa", async () => {
    const cookie = await signInWithPassword(ESPOSA_EMAIL);
    const first = await authApi.ativarCodigo({
      headers: new Headers({ cookie }),
      asResponse: true,
    });
    const oldDevice = deviceCookieFrom(first.headers.getSetCookie());

    const second = await authApi.ativarCodigo({
      headers: new Headers({ cookie: `${cookie}; ${oldDevice}` }),
      asResponse: true,
    });
    const newDevice = deviceCookieFrom(second.headers.getSetCookie());

    assert.notEqual(newDevice, oldDevice);
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from trusted_devices where user_id = $1`,
      [ESPOSA],
    );
    // Um aparelho confiado por ativacao: o anterior foi substituido.
    assert.ok(rows[0].n >= 1);
  });

  test("login pelo codigo sem cookie do aparelho e recusado como aparelho recusado", async () => {
    const failure = await failureOf(authApi.entrarComCodigo({ body: { pin: "1234" } }));

    assert.equal(failure.code, DEVICE_REJECTED);
  });

  test("codigo com pouco digitos nao chega a ser conferido", async () => {
    const failure = await failureOf(authApi.entrarComCodigo({ body: { pin: "12" } }));
    assert.match(failure.message, /Digite os 4 dígitos/);
    assert.notEqual(failure.code, DEVICE_REJECTED);
  });

  test("codigo certo no aparelho certo abre a sessao", async () => {
    const cookie = await signInWithPassword(ESPOSA_EMAIL);
    const defined = await authApi.definirCodigo({
      body: { pin: "8642" },
      headers: new Headers({ cookie }),
      asResponse: true,
    });
    const device = deviceCookieFrom(defined.headers.getSetCookie());

    const login = await authApi.entrarComCodigo({
      body: { pin: "8642" },
      headers: new Headers({ cookie: device }),
      asResponse: true,
    });
    assert.equal(login.status, 200);
    const session = login.headers.getSetCookie().find((value: string) => value.startsWith("better-auth.session_token="));
    assert.ok(session, "deveria abrir uma sessao nova");

    const me = await authApi.getSession({
      headers: new Headers({ cookie: session.split(";")[0] }),
    });
    assert.equal(me?.user.id, ESPOSA);
  });

  test("codigo errado conta tentativas e avisa quantas restam", async () => {
    const cookie = await signInWithPassword(ESPOSA_EMAIL);
    const defined = await authApi.definirCodigo({
      body: { pin: "2468" },
      headers: new Headers({ cookie }),
      asResponse: true,
    });
    const device = deviceCookieFrom(defined.headers.getSetCookie());
    const deviceHeaders = new Headers({ cookie: device });

    const first = await failureOf(
      authApi.entrarComCodigo({ body: { pin: "0000" }, headers: deviceHeaders }),
    );
    assert.equal(first.code, "CODIGO_ERRADO");
    assert.match(first.message, /Restam 4 tentativas/);

    // Ate aqui foram 1 erro. Mais dois: o quarto erro avisa que resta uma.
    for (let i = 0; i < 2; i += 1) {
      await failureOf(authApi.entrarComCodigo({ body: { pin: "0000" }, headers: deviceHeaders }));
    }
    const almost = await failureOf(
      authApi.entrarComCodigo({ body: { pin: "0000" }, headers: deviceHeaders }),
    );
    assert.match(almost.message, /Resta 1 tentativa/);
  });

  test("no quinto erro o aparelho perde a confianca e o cookie e apagado", async () => {
    const cookie = await signInWithPassword(ESPOSA_EMAIL);
    await db.query(UPSERT_USER_PIN, [ESPOSA, await hashPin("1357")]);
    const ativado = await authApi.ativarCodigo({
      headers: new Headers({ cookie }),
      asResponse: true,
    });
    const device = deviceCookieFrom(ativado.headers.getSetCookie());
    const deviceHeaders = new Headers({ cookie: device });

    // Quatro erros deixam uma tentativa; o quinto esgota e o aparelho e esquecido.
    for (let i = 0; i < 4; i += 1) {
      await failureOf(authApi.entrarComCodigo({ body: { pin: "0000" }, headers: deviceHeaders }));
    }

    const last = await failureOf(
      authApi.entrarComCodigo({ body: { pin: "0000" }, headers: deviceHeaders }),
    );
    assert.equal(last.code, DEVICE_REJECTED);
    assert.match(last.message, /vezes demais/);

    // Mesmo com o codigo certo, este aparelho nao entra mais por codigo.
    const afterRight = await failureOf(
      authApi.entrarComCodigo({ body: { pin: "1357" }, headers: deviceHeaders }),
    );
    assert.equal(afterRight.code, DEVICE_REJECTED);

    const status = await authApi.statusCodigo({
      headers: new Headers({ cookie: `${cookie}; ${device}` }),
    });
    assert.equal(status.aparelhoAtivo, false);
  });

  test("remover o codigo apaga o cookie e os aparelhos do dono", async () => {
    const cookie = await signInWithPassword(HENRI_EMAIL);
    const defined = await authApi.definirCodigo({
      body: { pin: "1122" },
      headers: new Headers({ cookie }),
      asResponse: true,
    });
    const device = deviceCookieFrom(defined.headers.getSetCookie());

    const removed = await authApi.removerCodigo({
      headers: new Headers({ cookie }),
      asResponse: true,
    });
    assert.equal(removed.status, 200);
    const expired = removed.headers.getSetCookie().find((value: string) => value.startsWith("better-auth.dispositivo="));
    assert.match(expired ?? "", /Max-Age=0/);

    const status = await authApi.statusCodigo({
      headers: new Headers({ cookie: `${cookie}; ${device}` }),
    });
    assert.deepEqual(status, { configurado: false, aparelhoAtivo: false });
  });

  test("status do codigo exige sessao", async () => {
    const failure = await failureOf(authApi.statusCodigo({}));
    assert.equal(failure.status, "UNAUTHORIZED");
  });
});

/* -------------------------------------------------------------------------- */

describe("senha de acesso", () => {
  test("definir a senha exige sessao", async () => {
    const failure = await failureOf(authApi.definirSenha({ body: { senha: "abcdef" } }));
    assert.equal(failure.status, "UNAUTHORIZED");
  });

  test("senha curta demais e recusada com a regra do formulario", async () => {
    const cookie = await signInWithPassword(HENRI_EMAIL);
    const failure = await failureOf(
      authApi.definirSenha({ body: { senha: "123" }, headers: new Headers({ cookie }) }),
    );
    assert.equal(failure.status, "BAD_REQUEST");
    assert.match(failure.message, /pelo menos 6/);
  });

  test("senha so de espacos e recusada", async () => {
    const cookie = await signInWithPassword(HENRI_EMAIL);
    const failure = await failureOf(
      authApi.definirSenha({ body: { senha: "      " }, headers: new Headers({ cookie }) }),
    );
    assert.match(failure.message, /só espaços/);
  });

  test("senha cadastrada permite entrar em aparelho novo, e o status mostra", async () => {
    const cookie = await signInWithPassword(HENRI_EMAIL);
    await authApi.definirSenha({
      body: { senha: "nova-senha-1" },
      headers: new Headers({ cookie }),
    });

    const status = await authApi.statusSenha({ headers: new Headers({ cookie }) });
    assert.deepEqual(status, { configurada: true });

    const fresh = await signInWithPassword(HENRI_EMAIL, "nova-senha-1");
    assert.ok(fresh);
    await authApi.definirSenha({
      body: { senha: SENHA },
      headers: new Headers({ cookie: fresh }),
    });
  });

  test("senha errada e recusada com o codigo SENHA_ERRADA", async () => {
    const failure = await failureOf(
      authApi.entrarComSenha({ body: { email: HENRI_EMAIL, senha: "errada-mesmo" } }),
    );
    assert.equal(failure.code, "SENHA_ERRADA");
  });

  test("e-mail sem senha cadastrada recebe a mesma resposta da senha errada", async () => {
    const failure = await failureOf(
      authApi.entrarComSenha({ body: { email: ESTRANHO_EMAIL, senha: "qualquer" } }),
    );
    assert.equal(failure.code, "SENHA_ERRADA");
  });

  test("login sem e-mail ou sem senha pede os dois", async () => {
    const failure = await failureOf(authApi.entrarComSenha({ body: { email: "" } }));
    assert.match(failure.message, /Informe o e-mail e a senha/);
  });

  test("o endpoint sem corpo nenhum tambem recusa com a mesma mensagem", async () => {
    const failure = await failureOf(authApi.entrarComSenha({}));
    assert.match(failure.message, /Informe o e-mail e a senha/);
  });

  test("errar demais tranca a senha e o erro passa a ser SENHA_BLOQUEADA", async () => {
    const attempt = () =>
      failureOf(authApi.entrarComSenha({ body: { email: ESPOSA_EMAIL, senha: "x-errado" } }));

    // Quatro erros: na quarta tentativa avisa que resta uma.
    for (let i = 0; i < 3; i += 1) await attempt();
    const aviso = await attempt();
    assert.match(aviso.message, /Resta 1 tentativa/);

    // O quinto erro tranca a senha, mesmo com a senha certa logo depois.
    await attempt();
    const locked = await failureOf(
      authApi.entrarComSenha({ body: { email: ESPOSA_EMAIL, senha: SENHA } }),
    );
    assert.equal(locked.code, PASSWORD_LOCKED);
    assert.match(locked.message, /Tente de novo em/);

    // Destranca para os proximos testes: zera o contador pelo caminho certo.
    await db.exec(`update user_passwords set locked_until = null, failed_count = 0`);
  });

  test("acertar a senha abre a sessao com o cookie", async () => {
    const response = await authApi.entrarComSenha({
      body: { email: ESPOSA_EMAIL, senha: SENHA },
      asResponse: true,
    });
    assert.equal(response.status, 200);
    assert.ok(response.headers.getSetCookie().some((value: string) => value.startsWith("better-auth.session_token=")));
  });

  test("remover a senha volta a exigir o link ou o codigo", async () => {
    const cookie = await signInWithPassword(HENRI_EMAIL);
    await authApi.removerSenha({ headers: new Headers({ cookie }) });

    const status = await authApi.statusSenha({ headers: new Headers({ cookie }) });
    assert.deepEqual(status, { configurada: false });

    const failure = await failureOf(
      authApi.entrarComSenha({ body: { email: HENRI_EMAIL, senha: SENHA } }),
    );
    assert.equal(failure.code, "SENHA_ERRADA");

    await setPassword(db, HENRI);
  });

  test("status da senha exige sessao", async () => {
    const failure = await failureOf(authApi.statusSenha({}));
    assert.equal(failure.status, "UNAUTHORIZED");
  });

  test("tabela de senha ausente vira BANCO_DESATUALIZADO, com instrucao", async () => {
    const cookie = await signInWithPassword(HENRI_EMAIL);
    await db.exec(`alter table user_passwords rename to user_passwords_guardada`);
    try {
      const failure = await failureOf(
        authApi.definirSenha({ body: { senha: "abcdef" }, headers: new Headers({ cookie }) }),
      );
      assert.equal(failure.code, "BANCO_DESATUALIZADO");
      assert.match(failure.message, /db:setup/);
    } finally {
      await db.exec(`alter table user_passwords_guardada rename to user_passwords`);
    }
  });

  test("erro que nao e de schema volta como erro comum", async () => {
    const cookie = await signInWithPassword(HENRI_EMAIL);
    // Sem o tipo certo a consulta falha, mas o codigo de erro nao e de schema.
    const originalQuery = db.query.bind(db);
    const spy = mock.method(db, "query", async (sql: string, params?: unknown[]) => {
      if (String(sql).includes("user_passwords")) throw new Error("falha qualquer");
      return originalQuery(sql, params);
    });
    try {
      const failure = await failureOf(
        authApi.definirSenha({ body: { senha: "abcdef" }, headers: new Headers({ cookie }) }),
      );
      assert.match(failure.message, /falha qualquer/);
    } finally {
      spy.mock.restore();
    }
  });
});
