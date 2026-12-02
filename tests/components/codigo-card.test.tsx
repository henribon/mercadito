import "../support/dom.ts";
import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { CodigoCard } from "../../src/components/account/CodigoCard.tsx";
import { instalarApi, type Api } from "../support/api.ts";

/**
 * O cartao do codigo de 4 digitos na conta. Tres estados: sem codigo, codigo
 * que este aparelho ainda nao aceita, e codigo pronto. A tela le o status do
 * servidor depois de cada acao, entao o servidor de mentira e quem decide.
 */

let api: Api;

afterEach(() => {
  cleanup();
  api?.restaurar();
});

/** Digita nos dois campos e devolve o formulario, para enviar. */
function preencher(primeiro: string, repetido: string) {
  fireEvent.change(screen.getByLabelText(/Escolha um código|Novo código/), {
    target: { value: primeiro },
  });
  fireEvent.change(screen.getByLabelText("Repita para confirmar"), {
    target: { value: repetido },
  });
}

describe("cartao do codigo sem nenhum codigo criado", () => {
  test("pede um codigo e um repeticao, e so libera o botao com os dois completos", async () => {
    api = instalarApi();
    render(<CodigoCard />);

    const botao = await screen.findByRole("button", { name: "Criar código" });
    assert.equal((botao as HTMLButtonElement).disabled, true);

    preencher("12", "12");
    assert.equal((botao as HTMLButtonElement).disabled, true);

    preencher("1234", "12");
    assert.equal((botao as HTMLButtonElement).disabled, true);

    preencher("1234", "1234");
    assert.equal((botao as HTMLButtonElement).disabled, false);
  });

  test("codigos diferentes nao sao salvos e pedem para repetir", async () => {
    api = instalarApi();
    render(<CodigoCard />);
    await screen.findByRole("button", { name: "Criar código" });

    preencher("1234", "4321");
    fireEvent.submit(screen.getByRole("button", { name: "Criar código" }).closest("form")!);

    await screen.findByText("Os dois códigos não são iguais.");
    assert.equal(api.codigo.configurado, false);
    assert.equal((screen.getByLabelText("Repita para confirmar") as HTMLInputElement).value, "");
  });

  test("criar o codigo manda o PIN para o servidor e mostra o aparelho ativo", async () => {
    api = instalarApi();
    render(<CodigoCard />);
    await screen.findByRole("button", { name: "Criar código" });

    preencher("4321", "4321");
    fireEvent.click(screen.getByRole("button", { name: "Criar código" }));

    await screen.findByText("Ativo neste aparelho.");
    const definir = api.chamadas.find((c) => c.rota === "POST /api/auth/codigo/definir");
    assert.deepEqual(definir?.corpo, { pin: "4321" });
  });

  test("erro do servidor aparece no cartao e nada muda", async () => {
    api = instalarApi();
    render(<CodigoCard />);
    await screen.findByRole("button", { name: "Criar código" });

    api.proxima = { status: 500, message: "Banco fora do ar." };
    preencher("1234", "1234");
    fireEvent.click(screen.getByRole("button", { name: "Criar código" }));

    await screen.findByText("Banco fora do ar.");
    assert.equal(api.codigo.configurado, false);
  });

  test("se o status nao carrega, o cartao cai no cadastro de codigo", async () => {
    api = instalarApi();
    api.proxima = { status: 500, message: "falhou" };
    render(<CodigoCard />);

    await screen.findByText("Escolha um código");
    assert.ok(screen.getByRole("button", { name: "Criar código" }));
  });
});

describe("cartao do codigo ja criado", () => {
  test("neste aparelho ja ativo, so mostra o estado e as acoes de trocar e remover", async () => {
    api = instalarApi({ codigo: { configurado: true, aparelhoAtivo: true } });
    render(<CodigoCard />);

    await screen.findByText("Ativo neste aparelho.");
    assert.equal(screen.queryByRole("button", { name: "Usar neste aparelho" }), null);
    assert.ok(screen.getByRole("button", { name: "Trocar" }));
    assert.ok(screen.getByRole("button", { name: "Remover" }));
  });

  test("em outro aparelho, oferece usar o codigo aqui e ativa", async () => {
    api = instalarApi({ codigo: { configurado: true, aparelhoAtivo: false } });
    render(<CodigoCard />);

    await screen.findByText("Criado, mas este aparelho ainda pede o e-mail.");
    fireEvent.click(screen.getByRole("button", { name: "Usar neste aparelho" }));

    await screen.findByText("Ativo neste aparelho.");
    assert.ok(api.chamadas.some((c) => c.rota === "POST /api/auth/codigo/ativar"));
  });

  test("trocar abre o formulario com 'Novo código'; cancelar volta ao cartao", async () => {
    api = instalarApi({ codigo: { configurado: true, aparelhoAtivo: true } });
    render(<CodigoCard />);
    await screen.findByText("Ativo neste aparelho.");

    fireEvent.click(screen.getByRole("button", { name: "Trocar" }));
    assert.ok(screen.getByLabelText("Novo código"));

    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    await screen.findByText("Ativo neste aparelho.");
    assert.equal(screen.queryByLabelText("Novo código"), null);
  });

  test("trocar o codigo salva o novo e volta ao cartao", async () => {
    api = instalarApi({ codigo: { configurado: true, aparelhoAtivo: true } });
    render(<CodigoCard />);
    await screen.findByText("Ativo neste aparelho.");

    fireEvent.click(screen.getByRole("button", { name: "Trocar" }));
    preencher("9876", "9876");
    fireEvent.click(screen.getByRole("button", { name: "Trocar código" }));

    await screen.findByText("Ativo neste aparelho.");
    const definir = api.chamadas.filter((c) => c.rota === "POST /api/auth/codigo/definir");
    assert.deepEqual(definir.at(-1)?.corpo, { pin: "9876" });
  });

  test("remover volta ao cadastro, sem codigo", async () => {
    api = instalarApi({ codigo: { configurado: true, aparelhoAtivo: true } });
    render(<CodigoCard />);
    await screen.findByText("Ativo neste aparelho.");

    fireEvent.click(screen.getByRole("button", { name: "Remover" }));

    await screen.findByRole("button", { name: "Criar código" });
    assert.equal(api.codigo.configurado, false);
  });

  test("erro ao remover aparece no cartao e o codigo continua", async () => {
    api = instalarApi({ codigo: { configurado: true, aparelhoAtivo: true } });
    render(<CodigoCard />);
    await screen.findByText("Ativo neste aparelho.");

    api.proxima = { status: 500, message: "Não deu para remover." };
    fireEvent.click(screen.getByRole("button", { name: "Remover" }));

    await screen.findByText("Não deu para remover.");
    await waitFor(() => assert.equal(api.codigo.configurado, true));
  });
});
