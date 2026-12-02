import "../support/dom.ts";
import { test, describe, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { type Api, instalarApi } from "../support/api.ts";
import LoginPage from "../../src/app/login/page.tsx";
import { DEVICE_REJECTED, PENDING_CODE_KEY } from "../../src/lib/auth-shared.ts";

/**
 * A tela de entrar: o codigo de 4 digitos para aparelho conhecido, e-mail +
 * senha, e o link por e-mail (com codigo de convite na primeira vez). Quem
 * fala com o servidor e o servidor de mentira de tests/support/api.ts.
 *
 * O destino depois do login (`?next=`) nao pode ser observado no jsdom, que
 * nao navega de verdade; por isso ele e checado no `callbackURL` do link, que
 * usa o mesmo valor.
 */

let api: Api;

function instalar(inicial?: Parameters<typeof instalarApi>[0]) {
  api.restaurar();
  api = instalarApi(inicial);
}

beforeEach(() => {
  api = instalarApi();
});

afterEach(() => {
  cleanup();
  api.restaurar();
  window.history.replaceState(null, "", "/login");
  sessionStorage.clear();
});

function montar() {
  return render(<LoginPage />);
}

function campo(rotulo: string): HTMLInputElement {
  return screen.getByLabelText(rotulo) as HTMLInputElement;
}

function formulario(): HTMLFormElement {
  return campo("Seu e-mail").closest("form") as HTMLFormElement;
}

/** Digita o codigo de 4 digitos; o quarto digito ja dispara o login. */
function digitarCodigo(pin: string) {
  fireEvent.change(campo("Seu código"), { target: { value: pin } });
}

/** Abre o link por e-mail, preenche o e-mail e envia; devolve o corpo do pedido. */
async function pedirLinkEm(search: string): Promise<Record<string, unknown>> {
  window.history.replaceState(null, "", `/login${search}`);
  montar();
  await screen.findByLabelText("Seu e-mail");
  fireEvent.click(screen.getByRole("button", { name: "Receber link por e-mail" }));
  fireEvent.change(campo("Seu e-mail"), { target: { value: "henri@exemplo.test" } });
  fireEvent.click(screen.getByRole("button", { name: "Receber link de acesso" }));
  await screen.findByRole("heading", { name: "Link enviado" });

  const pedido = api.chamadas.find((c) => c.rota === "POST /api/auth/sign-in/magic-link");
  return pedido?.corpo as Record<string, unknown>;
}

describe("tela de entrar", () => {
  test("enquanto checa o aparelho, nao mostra nenhum formulario", async () => {
    montar();

    assert.equal(screen.queryByLabelText("Seu e-mail"), null);
    assert.equal(screen.queryByLabelText("Seu código"), null);
    await screen.findByLabelText("Seu e-mail");
  });

  test("aparelho sem codigo cadastrado mostra e-mail, senha e o link", async () => {
    montar();

    await screen.findByLabelText("Seu e-mail");
    assert.ok(screen.getByLabelText("Senha"));
    assert.ok(screen.getByRole("button", { name: "Entrar" }));
    assert.ok(screen.getByRole("button", { name: "Receber link por e-mail" }));
    assert.equal(screen.queryByLabelText("Seu código"), null);
    assert.ok(api.chamadas.some((c) => c.rota === "GET /api/auth/codigo/aparelho"));
  });

  test("aparelho conhecido pede o codigo e cumprimenta pelo nome", async () => {
    instalar({ aparelho: { reconhecido: true, nome: "Henri" } });
    montar();

    await screen.findByText("Oi, Henri");
    assert.ok(screen.getByLabelText("Seu código"));
    assert.equal(screen.queryByLabelText("Seu e-mail"), null);
  });

  test("aparelho conhecido sem nome diz 'Bem-vindo de volta'", async () => {
    instalar({ aparelho: { reconhecido: true, nome: null } });
    montar();

    await screen.findByText("Bem-vindo de volta");
  });

  test("se nao der para checar o aparelho, cai no e-mail", async () => {
    api.proxima = { status: 500, message: "falhou" };
    montar();

    await screen.findByLabelText("Seu e-mail");
    assert.equal(screen.queryByLabelText("Seu código"), null);
  });

  test("codigo certo chama o servidor com o codigo digitado", async () => {
    instalar({ aparelho: { reconhecido: true, nome: "Henri" }, pinAceito: "1234" });
    montar();
    await screen.findByLabelText("Seu código");

    digitarCodigo("1234");

    await waitFor(() =>
      assert.deepEqual(
        api.chamadas.find((c) => c.rota === "POST /api/auth/codigo/entrar")?.corpo,
        { pin: "1234" },
      ),
    );
    assert.equal(screen.queryByRole("alert"), null);
  });

  test("codigo errado mostra o erro e limpa os digitos", async () => {
    instalar({ aparelho: { reconhecido: true, nome: "Henri" }, pinAceito: "9999" });
    montar();
    await screen.findByLabelText("Seu código");

    digitarCodigo("1234");

    await screen.findByText("Código errado.");
    assert.equal(campo("Seu código").value, "");
  });

  test("aparelho recusado volta para o e-mail e mostra o motivo", async () => {
    instalar({ aparelho: { reconhecido: true, nome: "Henri" }, pinAceito: null });
    montar();
    await screen.findByLabelText("Seu código");

    // Depois da checagem inicial: a proxima resposta e a do login.
    api.proxima = {
      status: 401,
      message: "Este aparelho saiu da lista. Entre com o e-mail.",
      code: DEVICE_REJECTED,
    };
    digitarCodigo("1234");

    const alerta = await screen.findByRole("alert");
    assert.equal(alerta.textContent, "Este aparelho saiu da lista. Entre com o e-mail.");
    assert.ok(campo("Seu e-mail"));
    assert.equal(screen.queryByLabelText("Seu código"), null);
  });

  test("'Esqueci o codigo' leva ao formulario de e-mail", async () => {
    instalar({ aparelho: { reconhecido: true, nome: "Henri" } });
    montar();

    fireEvent.click(
      await screen.findByRole("button", { name: "Esqueci o código — entrar com e-mail" }),
    );

    await screen.findByLabelText("Seu e-mail");
  });
});

describe("entrar com e-mail e senha", () => {
  test("manda o e-mail sem espacos e a senha", async () => {
    instalar({ credenciais: { email: "henri@exemplo.test", senha: "segredo-123" } });
    montar();
    await screen.findByLabelText("Seu e-mail");

    fireEvent.change(campo("Seu e-mail"), { target: { value: "  henri@exemplo.test " } });
    fireEvent.change(campo("Senha"), { target: { value: "segredo-123" } });
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));

    await waitFor(() =>
      assert.deepEqual(
        api.chamadas.find((c) => c.rota === "POST /api/auth/senha/entrar")?.corpo,
        { email: "henri@exemplo.test", senha: "segredo-123" },
      ),
    );
    assert.equal(screen.queryByRole("alert"), null);
  });

  test("senha errada mostra o erro, limpa a senha e mantem o e-mail", async () => {
    instalar({ credenciais: { email: "henri@exemplo.test", senha: "segredo-123" } });
    montar();
    await screen.findByLabelText("Seu e-mail");

    fireEvent.change(campo("Seu e-mail"), { target: { value: "henri@exemplo.test" } });
    fireEvent.change(campo("Senha"), { target: { value: "errada" } });
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));

    const alerta = await screen.findByRole("alert");
    assert.equal(alerta.textContent, "E-mail ou senha não conferem.");
    assert.equal(campo("Senha").value, "");
    assert.equal(campo("Seu e-mail").value, "henri@exemplo.test");
  });

  test("formulario vazio nao chama o servidor", async () => {
    montar();
    await screen.findByLabelText("Seu e-mail");

    fireEvent.submit(formulario());

    assert.equal(api.chamadas.filter((c) => c.rota === "POST /api/auth/senha/entrar").length, 0);
  });

  test("muitas tentativas (429) pedem para esperar", async () => {
    montar();
    await screen.findByLabelText("Seu e-mail");
    fireEvent.change(campo("Seu e-mail"), { target: { value: "henri@exemplo.test" } });
    fireEvent.change(campo("Senha"), { target: { value: "x" } });

    api.proxima = { status: 429, message: "muitas" };
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));

    assert.equal(
      (await screen.findByRole("alert")).textContent,
      "Muitas tentativas seguidas. Espere um minuto e tente de novo.",
    );
  });

  test("conexao caida diz para conferir a conexao", async () => {
    montar();
    await screen.findByLabelText("Seu e-mail");
    fireEvent.change(campo("Seu e-mail"), { target: { value: "henri@exemplo.test" } });
    fireEvent.change(campo("Senha"), { target: { value: "x" } });

    api.offline = true;
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));

    assert.equal(
      (await screen.findByRole("alert")).textContent,
      "Não consegui falar com o servidor. Confira a conexão.",
    );
  });

  test("erro do servidor sem mensagem usa o texto padrao com o codigo", async () => {
    montar();
    await screen.findByLabelText("Seu e-mail");
    fireEvent.change(campo("Seu e-mail"), { target: { value: "henri@exemplo.test" } });
    fireEvent.change(campo("Senha"), { target: { value: "x" } });

    api.proxima = { status: 500, message: undefined as unknown as string };
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));

    assert.equal(
      (await screen.findByRole("alert")).textContent,
      "O servidor falhou ao atender o pedido (erro 500). Tente de novo em instantes.",
    );
  });

  test("trocar de modo limpa o erro e guarda o e-mail digitado", async () => {
    instalar({ credenciais: { email: "henri@exemplo.test", senha: "segredo-123" } });
    montar();
    await screen.findByLabelText("Seu e-mail");
    fireEvent.change(campo("Seu e-mail"), { target: { value: "henri@exemplo.test" } });
    fireEvent.change(campo("Senha"), { target: { value: "errada" } });
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
    await screen.findByRole("alert");

    fireEvent.click(screen.getByRole("button", { name: "Receber link por e-mail" }));

    assert.equal(screen.queryByRole("alert"), null);
    assert.equal(campo("Seu e-mail").value, "henri@exemplo.test");
  });
});

describe("entrar pelo link por e-mail", () => {
  test("manda o link para o e-mail digitado e confirma o envio", async () => {
    const corpo = await pedirLinkEm("");

    assert.equal(corpo.email, "henri@exemplo.test");
    assert.equal(corpo.callbackURL, "/");
    assert.equal(corpo.errorCallbackURL, "/login");
    assert.ok(screen.getByText("henri@exemplo.test", { selector: "strong" }));
  });

  test("o codigo de convite vai no cabecalho e fica guardado para a proxima tela", async () => {
    window.history.replaceState(null, "", "/login");
    montar();
    await screen.findByLabelText("Seu e-mail");
    fireEvent.click(screen.getByRole("button", { name: "Receber link por e-mail" }));
    fireEvent.change(campo("Seu e-mail"), { target: { value: "henri@exemplo.test" } });
    fireEvent.change(campo("Código de convite"), { target: { value: "ab c12" } });
    fireEvent.click(screen.getByRole("button", { name: "Receber link de acesso" }));

    await screen.findByRole("heading", { name: "Link enviado" });
    const pedido = api.chamadas.find((c) => c.rota.endsWith("/magic-link"));
    assert.equal(pedido?.cabecalhos["x-codigo-acesso"], "ABC12");
    assert.equal(sessionStorage.getItem(PENDING_CODE_KEY), "ABC12");
  });

  test("sem codigo de convite, nao manda cabecalho nem guarda nada", async () => {
    await pedirLinkEm("");

    const pedido = api.chamadas.find((c) => c.rota.endsWith("/magic-link"));
    assert.equal(pedido?.cabecalhos["x-codigo-acesso"], undefined);
    assert.equal(sessionStorage.getItem(PENDING_CODE_KEY), null);
  });

  test("se o navegador nao deixar guardar o codigo, o link sai mesmo assim", async () => {
    const storage = window.Storage.prototype;
    const original = storage.setItem;
    storage.setItem = () => {
      throw new Error("sem sessionStorage");
    };
    try {
      window.history.replaceState(null, "", "/login");
      montar();
      await screen.findByLabelText("Seu e-mail");
      fireEvent.click(screen.getByRole("button", { name: "Receber link por e-mail" }));
      fireEvent.change(campo("Seu e-mail"), { target: { value: "henri@exemplo.test" } });
      fireEvent.change(campo("Código de convite"), { target: { value: "ABC12" } });
      fireEvent.click(screen.getByRole("button", { name: "Receber link de acesso" }));

      await screen.findByRole("heading", { name: "Link enviado" });
    } finally {
      storage.setItem = original;
    }
  });

  test("erro do servidor ao enviar aparece no formulario", async () => {
    api.magicLink.erro = { status: 400, message: "Este e-mail não é válido." };
    window.history.replaceState(null, "", "/login");
    montar();
    await screen.findByLabelText("Seu e-mail");
    fireEvent.click(screen.getByRole("button", { name: "Receber link por e-mail" }));
    fireEvent.change(campo("Seu e-mail"), { target: { value: "henri@exemplo.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Receber link de acesso" }));

    assert.equal((await screen.findByRole("alert")).textContent, "Este e-mail não é válido.");
  });

  test("sem e-mail, o envio nao faz nada", async () => {
    window.history.replaceState(null, "", "/login");
    montar();
    await screen.findByLabelText("Seu e-mail");
    fireEvent.click(screen.getByRole("button", { name: "Receber link por e-mail" }));

    fireEvent.submit(formulario());

    assert.equal(api.chamadas.filter((c) => c.rota.endsWith("/magic-link")).length, 0);
  });

  test("'Usar outro e-mail' volta ao formulario", async () => {
    await pedirLinkEm("");

    fireEvent.click(screen.getByRole("button", { name: "Usar outro e-mail" }));

    await screen.findByLabelText("Seu e-mail");
    assert.equal(screen.queryByRole("heading", { name: "Link enviado" }), null);
  });

  test("o destino depois do login so vale se for caminho interno", async () => {
    const casos: [string, string][] = [
      ["", "/"],
      ["?next=/resumo", "/resumo"],
      ["?next=https://fora.test/x", "/"],
      ["?next=//fora.test", "/"],
    ];

    for (const [search, esperado] of casos) {
      api = instalarApi();
      const corpo = await pedirLinkEm(search);
      assert.equal(corpo.callbackURL, esperado, `next em "${search}"`);
      cleanup();
    }
  });

  test("link de acesso expirado na URL mostra o aviso e abre o modo de link", async () => {
    window.history.replaceState(null, "", "/login?error=INVALID_TOKEN");
    montar();

    const alerta = await screen.findByRole("alert");
    assert.equal(alerta.textContent, "Esse link já foi usado ou expirou. Peça um novo.");
    assert.ok(campo("Código de convite"));
  });

  test("outro erro na URL aparece como esta", async () => {
    window.history.replaceState(null, "", "/login?erro=Sessao%20cancelada");
    montar();

    assert.equal((await screen.findByRole("alert")).textContent, "Sessao cancelada");
  });
});
