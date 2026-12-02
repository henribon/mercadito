import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import {
  aparelhoDoCodigo,
  ativarCodigoAqui,
  definirCodigo,
  entrarComCodigo,
  PinError,
  removerCodigo,
  statusDoCodigo,
} from "../src/lib/pin-client.ts";
import {
  definirSenha,
  entrarComSenha,
  removerSenha,
  statusDaSenha,
} from "../src/lib/password-client.ts";
import { authClient, signIn, signOut, useSession } from "../src/lib/auth-client.ts";

/**
 * As chamadas do navegador para os endpoints de login. Como sao fetch cru, o
 * teste troca o fetch global por um roteiro e confere o metodo, o corpo e o
 * tratamento de erro — que e o que a tela de login mostra para a pessoa.
 */

type Chamada = { url: string; method: string; body: unknown; headers: Record<string, string> };

let chamadas: Chamada[];
let resposta: () => Response | Promise<Response>;
const originalFetch = globalThis.fetch;

function json(status: number, corpo: unknown): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  chamadas = [];
  resposta = () => json(200, { status: true });
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    chamadas.push({
      url: String(url),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      headers: (init?.headers as Record<string, string>) ?? {},
    });
    return resposta();
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

/** Roda a chamada e devolve o erro, para inspecionar a mensagem. */
async function erroDe(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (cause) {
    return cause as Error;
  }
  throw new Error("esperava erro");
}

describe("senha no navegador", () => {
  test("entrar manda e-mail e senha em JSON para /senha/entrar", async () => {
    const result = await entrarComSenha("a@b.test", "segredo");

    assert.deepEqual(result, { status: true });
    assert.deepEqual(chamadas[0], {
      url: "/api/auth/senha/entrar",
      method: "POST",
      body: { email: "a@b.test", senha: "segredo" },
      headers: { "content-type": "application/json" },
    });
  });

  test("status usa GET e nao manda corpo nem cabecalho de JSON", async () => {
    resposta = () => json(200, { configurada: true });
    assert.deepEqual(await statusDaSenha(), { configurada: true });
    assert.equal(chamadas[0].method, "GET");
    assert.equal(chamadas[0].body, undefined);
    assert.deepEqual(chamadas[0].headers, {});
  });

  test("definir e remover falam com as rotas certas", async () => {
    await definirSenha("nova-senha");
    await removerSenha();

    assert.equal(chamadas[0].url, "/api/auth/senha/definir");
    assert.deepEqual(chamadas[0].body, { senha: "nova-senha" });
    assert.equal(chamadas[1].url, "/api/auth/senha/remover");
    assert.deepEqual(chamadas[1].body, {});
  });

  test("falha de conexao vira a mensagem de conferir a internet", async () => {
    resposta = () => {
      throw new TypeError("fetch failed");
    };
    const erro = await erroDe(entrarComSenha("a@b.test", "x"));
    assert.match(erro.message, /Confira a conexão/);
  });

  test("429 pede para esperar um minuto", async () => {
    resposta = () => json(429, { message: "lento" });
    const erro = await erroDe(entrarComSenha("a@b.test", "x"));
    assert.match(erro.message, /Espere um minuto/);
  });

  test("erro do servidor usa a mensagem que ele mandou", async () => {
    resposta = () => json(401, { message: "Senha errada." });
    const erro = await erroDe(entrarComSenha("a@b.test", "x"));
    assert.equal(erro.message, "Senha errada.");
  });

  test("erro sem mensagem nem corpo JSON diz o status", async () => {
    resposta = () => new Response("<html>ops</html>", { status: 500 });
    const erro = await erroDe(definirSenha("abcdef"));
    assert.match(erro.message, /erro 500/);
  });
});

describe("codigo no navegador", () => {
  test("entrar com codigo manda so o PIN para /codigo/entrar", async () => {
    await entrarComCodigo("1234");
    assert.equal(chamadas[0].url, "/api/auth/codigo/entrar");
    assert.deepEqual(chamadas[0].body, { pin: "1234" });
  });

  test("erro do codigo preserva o code para a tela decidir o que mostrar", async () => {
    resposta = () => json(401, { message: "Este aparelho nao entra.", code: "APARELHO_RECUSADO" });

    const erro = await erroDe(entrarComCodigo("1234"));
    assert.ok(erro instanceof PinError);
    assert.equal((erro as PinError).code, "APARELHO_RECUSADO");
    assert.equal(erro.message, "Este aparelho nao entra.");
    assert.equal(erro.name, "PinError");
  });

  test("erro sem mensagem cai na frase padrao, com code nulo", async () => {
    resposta = () => new Response("", { status: 500 });

    const erro = (await erroDe(entrarComCodigo("1234"))) as PinError;
    assert.equal(erro.message, "Não consegui falar com o servidor.");
    assert.equal(erro.code, null);
  });

  test("aparelho publico usa GET e devolve o primeiro nome", async () => {
    resposta = () => json(200, { reconhecido: true, nome: "Henri" });

    assert.deepEqual(await aparelhoDoCodigo(), { reconhecido: true, nome: "Henri" });
    assert.equal(chamadas[0].method, "GET");
    assert.equal(chamadas[0].url, "/api/auth/codigo/aparelho");
  });

  test("status, definir, ativar e remover apontam para as rotas do codigo", async () => {
    resposta = () => json(200, { configurado: true, aparelhoAtivo: false });
    await statusDoCodigo();
    await definirCodigo("4321");
    await ativarCodigoAqui();
    await removerCodigo();

    assert.deepEqual(
      chamadas.map((c) => `${c.method} ${c.url}`),
      [
        "GET /api/auth/codigo/status",
        "POST /api/auth/codigo/definir",
        "POST /api/auth/codigo/ativar",
        "POST /api/auth/codigo/remover",
      ],
    );
    assert.deepEqual(chamadas[1].body, { pin: "4321" });
  });
});

describe("cliente do Better Auth", () => {
  test("expoe o login, o logout e a sessao reativa", () => {
    assert.equal(typeof signIn, "function");
    assert.equal(typeof signOut, "function");
    assert.equal(typeof useSession, "function");
    assert.equal(typeof authClient.signIn, "function");
  });
});
