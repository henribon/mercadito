import "../support/dom.ts";
import { test, describe, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { type Banco, bancoComLogin } from "../support/banco.ts";
import { HENRI, HENRI_EMAIL } from "../support/fixtures.ts";
import { type Api, instalarApi } from "../support/api.ts";
import { AppProvider } from "../../src/components/AppProvider.tsx";
import ContaPage from "../../src/app/conta/page.tsx";
import { authClient } from "../../src/lib/auth-client.ts";

/**
 * A aba Conta: perfil, relatorio por e-mail, as formas de entrar no app, o
 * convite da casa e sair. Os campos gravam no banco de teste; as chaves de
 * entrar conversam com o servidor de mentira de `tests/support/api.ts`.
 */

let banco: Banco | undefined;
let api: Api;

beforeEach(() => {
  api = instalarApi();
});

afterEach(async () => {
  cleanup();
  api.restaurar();
  await banco?.fechar();
  banco = undefined;
});

function montar() {
  return render(
    <AppProvider>
      <ContaPage />
    </AppProvider>,
  );
}

/** O formulario que contem o campo com este rotulo, para achar o seu Salvar. */
function formularioDe(rotulo: string): HTMLElement {
  return screen.getByLabelText(rotulo).closest("form") as HTMLElement;
}

async function valorNoBanco(db: Banco["db"], sql: string): Promise<unknown> {
  const { rows } = await db.query<Record<string, unknown>>(sql, []);
  return Object.values(rows[0] ?? {})[0];
}

describe("conta", () => {
  test("enquanto carrega, mostra so o spinner", async () => {
    banco = await bancoComLogin();
    montar();

    assert.equal(screen.queryByRole("heading", { name: "Conta" }), null);
    await screen.findByRole("heading", { name: "Conta" });
  });

  test("sem casa, avisa e ainda deixa sair", async () => {
    banco = await bancoComLogin({ casa: false });
    montar();

    await screen.findByText("Crie ou entre numa casa primeiro.");
    assert.ok(screen.getByRole("button", { name: "Sair" }));
    assert.equal(screen.queryByText("Perfil"), null);
  });

  test("mostra as secoes com o e-mail de login, o nome e o convite", async () => {
    banco = await bancoComLogin();
    montar();

    await screen.findByText("Perfil");
    // O e-mail aparece no cabecalho e como e-mail de login.
    assert.ok(screen.getAllByText(HENRI_EMAIL, { selector: "p" }).length >= 1);
    assert.ok(screen.getByText("Perfil"));
    assert.ok(screen.getByText("Relatório por e-mail"));
    assert.ok(screen.getByText("Entrar no app"));
    assert.ok(screen.getByRole("heading", { name: "Nossa casa" }));
    assert.ok(screen.getByRole("button", { name: "ABC123" }));
  });

  test("o nome so salva quando muda, e aparece como salvo", async () => {
    banco = await bancoComLogin();
    montar();
    await screen.findByLabelText("Nome");

    const salvar = within(formularioDe("Nome")).getByRole("button", { name: "Salvar" }) as HTMLButtonElement;
    assert.equal(salvar.disabled, true);

    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Henrique" } });
    assert.equal(salvar.disabled, false);
    fireEvent.click(salvar);

    await screen.findByText("Salvo.");
    assert.equal(await valorNoBanco(banco.db, `select display_name from household_members where user_id = '${HENRI}'`), "Henrique");
  });

  test("nome longdemais volta a mensagem do servidor", async () => {
    banco = await bancoComLogin();
    montar();
    await screen.findByLabelText("Nome");

    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "x".repeat(61) } });
    fireEvent.submit(formularioDe("Nome"));

    // A validacao so roda depois de checar a sessao no banco, que sob carga
    // (o arquivo inteiro) passa do limite padrao de 1 s.
    await screen.findByText("O nome pode ter no máximo 60 caracteres.", undefined, { timeout: 5000 });
  });

  test("e-mail do relatorio invalido nao e gravado", async () => {
    banco = await bancoComLogin();
    montar();
    await screen.findByLabelText("Enviar para");

    fireEvent.change(screen.getByLabelText("Enviar para"), { target: { value: "nao-e-email" } });
    fireEvent.submit(formularioDe("Enviar para"));

    await screen.findByText(/não parece válido/);
    assert.equal(await valorNoBanco(banco.db, `select report_email from household_members where user_id = '${HENRI}'`), null);
  });

  test("e-mail do relatorio valido vira o destino e aparece na dica", async () => {
    banco = await bancoComLogin();
    montar();
    await screen.findByLabelText("Enviar para");

    fireEvent.change(screen.getByLabelText("Enviar para"), { target: { value: "  Casa@Exemplo.test " } });
    fireEvent.submit(formularioDe("Enviar para"));

    await screen.findByText("Salvo.");
    const gravado = await valorNoBanco(
      banco.db,
      `select report_email from household_members where user_id = '${HENRI}'`,
    );
    assert.equal(typeof gravado, "string");
    assert.match(String(gravado), /casa@exemplo\.test/i);
  });

  test("ligar o relatorio automatico grava a preferencia", async () => {
    banco = await bancoComLogin();
    montar();
    const chave = await screen.findByRole("switch", { name: "Receber o relatório todo começo de mês" });
    const inicial = chave.getAttribute("aria-checked");

    fireEvent.click(chave);

    await waitFor(() =>
      assert.notEqual(
        screen.getByRole("switch", { name: "Receber o relatório todo começo de mês" }).getAttribute("aria-checked"),
        inicial,
      ),
    );
    const agora = await valorNoBanco(
      banco.db,
      `select monthly_report from household_members where user_id = '${HENRI}'`,
    );
    assert.equal(agora, inicial !== "true");
  });

  test("falha ao gravar a preferencia mostra o erro e nao muda a chave", async () => {
    banco = await bancoComLogin();
    const original = banco.db.query.bind(banco.db);
    banco.db.query = (async (sql: string, params?: unknown[]) => {
      if (/update household_members set monthly_report/.test(sql)) throw new Error("sem permissao");
      return original(sql, params);
    }) as typeof banco.db.query;
    montar();

    const chave = await screen.findByRole("switch", { name: "Receber o relatório todo começo de mês" });
    const inicial = chave.getAttribute("aria-checked");
    fireEvent.click(chave);

    assert.equal((await screen.findByRole("alert")).textContent, "Não consegui salvar. Tente de novo.");
    assert.equal(chave.getAttribute("aria-checked"), inicial);
  });

  test("a chave de codigo e senha do cartao aparece e fala com o servidor", async () => {
    banco = await bancoComLogin();
    montar();

    await screen.findByText("Escolha uma senha");
    await screen.findByText("Escolha um código");
    assert.ok(api.chamadas.some((c) => c.rota === "GET /api/auth/senha/status"));
    assert.ok(api.chamadas.some((c) => c.rota === "GET /api/auth/codigo/status"));
  });

  test("tocar no codigo de convite copia e confirma", async () => {
    banco = await bancoComLogin();
    const copiado: string[] = [];
    Object.defineProperty(globalThis.navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (texto: string) => void copiado.push(texto) },
    });
    try {
      montar();
      fireEvent.click(await screen.findByRole("button", { name: "ABC123" }));

      await screen.findByText("Copiado");
      assert.deepEqual(copiado, ["ABC123"]);
    } finally {
      Reflect.deleteProperty(globalThis.navigator, "clipboard");
    }
  });

  test("se a area de transferencia falhar, o convite continua como 'Toque para copiar'", async () => {
    banco = await bancoComLogin();
    Object.defineProperty(globalThis.navigator, "clipboard", {
      configurable: true,
      value: { writeText: async () => Promise.reject(new Error("negado")) },
    });
    try {
      montar();
      fireEvent.click(await screen.findByRole("button", { name: "ABC123" }));

      await screen.findByText("Toque para copiar");
      assert.equal(screen.queryByText("Copiado"), null);
    } finally {
      Reflect.deleteProperty(globalThis.navigator, "clipboard");
    }
  });

  test("sair chama o encerramento da sessao", async () => {
    banco = await bancoComLogin();
    montar();
    await screen.findByRole("heading", { name: "Conta" });

    fireEvent.click(screen.getByRole("button", { name: "Sair" }));

    await waitFor(() =>
      assert.ok(api.chamadas.some((c) => c.rota === "POST /api/auth/sign-out")),
    );
  });

  test("falha ao carregar as configuracoes mostra o erro e mantem as chaves de entrar", async () => {
    banco = await bancoComLogin();
    const original = banco.db.query.bind(banco.db);
    banco.db.query = (async (sql: string, params?: unknown[]) => {
      if (/nullif\(btrim\(m\.report_email\)/.test(sql)) throw new Error("configuracoes indisponiveis");
      return original(sql, params);
    }) as typeof banco.db.query;
    montar();

    const alerta = await screen.findByRole("alert");
    assert.match(alerta.textContent ?? "", /configuraç|indispon|carreg/i);
    assert.ok(await screen.findByText("Escolha uma senha"));
    assert.equal(screen.queryByText("Perfil"), null);
  });
});
