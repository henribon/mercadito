import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";

import { type Banco, bancoComLogin } from "./support/banco.ts";
import { HENRI, HENRI_EMAIL, SENHA, setPassword } from "./support/fixtures.ts";
import { authApi } from "./support/auth-api.ts";
import { auth } from "../src/lib/auth.ts";

/**
 * Os dois fins de caminho do login por senha que so acontecem quando o banco
 * falha no meio: a conta some entre a checagem da senha e a sessao, ou a sessao
 * nao e criada. O Better Auth expoe o contexto interno; trocamos so a chamada
 * que falha, por uma vez, e restauramos.
 */

let banco: Banco;

before(async () => {
  banco = await bancoComLogin();
  await setPassword(banco.db, HENRI);
});

after(async () => {
  await banco.fechar();
});

/** Troca um metodo do adaptador interno do Better Auth enquanto `fazer` roda. */
async function comAdaptador<T>(
  nome: "createSession" | "findUserById",
  substituto: () => Promise<unknown>,
  fazer: () => Promise<T>,
): Promise<T> {
  const ctx = await auth.$context;
  const adaptador = ctx.internalAdapter as unknown as Record<string, unknown>;
  const original = adaptador[nome];
  adaptador[nome] = substituto;
  try {
    return await fazer();
  } finally {
    adaptador[nome] = original;
  }
}

describe("login por senha quando o banco falha no meio", () => {
  test("senha certa, mas a sessao nao abre: erro do servidor com aviso", async () => {
    await comAdaptador(
      "createSession",
      async () => null,
      () =>
        assert.rejects(
          authApi.entrarComSenha({ body: { email: HENRI_EMAIL, senha: SENHA } }),
          (erro: unknown) => {
            assert.equal((erro as { message?: string }).message, "Não consegui abrir a sessão. Tente de novo.");
            return true;
          },
        ),
    );
  });

  test("senha certa, mas a conta sumiu antes da sessao: manda entrar pelo link", async () => {
    await comAdaptador(
      "findUserById",
      async () => null,
      () =>
        assert.rejects(
          authApi.entrarComSenha({ body: { email: HENRI_EMAIL, senha: SENHA } }),
          (erro: unknown) => {
            assert.equal(
              (erro as { message?: string }).message,
              "Não encontrei essa conta. Entre pelo link por e-mail.",
            );
            return true;
          },
        ),
    );
  });

  test("depois que o banco volta, a mesma senha entra normalmente", async () => {
    const resposta = await authApi.entrarComSenha({
      body: { email: HENRI_EMAIL, senha: SENHA },
      asResponse: true,
    });

    assert.equal(resposta.status, 200);
  });
});
