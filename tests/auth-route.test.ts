import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";

import { type Banco, bancoComLogin } from "./support/banco.ts";
import { GET, POST, maxDuration } from "../src/app/api/auth/[...all]/route.ts";

/**
 * A porta de entrada do Better Auth (/api/auth/*): o Next entrega cada pedido
 * para GET ou POST, e o handler do Better Auth decide o que responder. Aqui a
 * sessao e de verdade, gravada no banco de teste.
 */

let banco: Banco;

before(async () => {
  banco = await bancoComLogin();
});

after(async () => {
  await banco.fechar();
});

function pedido(metodo: string, caminho: string, corpo?: unknown): Request {
  return new Request(`http://localhost:3000${caminho}`, {
    method: metodo,
    headers: corpo === undefined ? undefined : { "content-type": "application/json" },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });
}

describe("rota /api/auth/[...all]", () => {
  test("pede o tempo maximo maior que o padrao, por causa do envio de e-mail", () => {
    assert.equal(maxDuration, 30);
  });

  test("GET de sessao responde com a sessao do cookie, ou nada sem cookie", async () => {
    const resposta = await GET(pedido("GET", "/api/auth/get-session"));

    assert.equal(resposta.status, 200);
    assert.equal(await resposta.text(), "null");
  });

  test("POST de caminho desconhecido e recusado pelo Better Auth", async () => {
    const resposta = await POST(pedido("POST", "/api/auth/nao-existe", {}));

    assert.equal(resposta.status, 404);
  });

  test("POST de login por senha sem conta responde erro, sem derrubar a rota", async () => {
    const resposta = await POST(
      pedido("POST", "/api/auth/senha/entrar", { email: "ninguem@exemplo.test", senha: "x" }),
    );

    assert.ok(resposta.status >= 400);
  });
});
