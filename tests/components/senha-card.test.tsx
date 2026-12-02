// A ordem importa: o PGlite fixa o endereco das extensoes quando e carregado.
// Se o `document` do jsdom ja existir nessa hora, ele procura as extensoes em
// https://mercadito.test/. Por isso o banco entra antes do navegador falso.
import { aguardarConsultas, createTestDatabase, routePoolTo } from "../support/db.ts";
import "../support/dom.ts";
import { test, describe, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { setRequestHeaders } from "../support/stubs/next-headers.ts";
import type { PGlite } from "@electric-sql/pglite";

import {
  HENRI,
  HENRI_EMAIL,
  seedHouseholds,
  seedUsers,
  setPassword,
  signInWithPassword,
} from "../support/fixtures.ts";
import { instalarApi, type Api } from "../support/api.ts";
import { AppProvider } from "../../src/components/AppProvider.tsx";
import { SenhaCard } from "../../src/components/account/SenhaCard.tsx";
import { PASSWORD_MIN_LENGTH } from "../../src/lib/auth-shared.ts";

/**
 * O cartao da senha na conta. Usa o AppProvider de verdade (ele le o e-mail da
 * pessoa do banco de teste) e o servidor de mentira para as rotas de senha.
 */

let db: PGlite;
let restore: () => void;
let api: Api;

before(async () => {
  db = await createTestDatabase();
  restore = routePoolTo(db);
  await seedUsers(db);
  await seedHouseholds(db);
  await setPassword(db, HENRI);
  setRequestHeaders({ cookie: await signInWithPassword(HENRI_EMAIL) });
});

after(async () => {
  await aguardarConsultas();
  restore();
  await db.close();
});

afterEach(() => {
  cleanup();
  api?.restaurar();
});

function montar() {
  return render(
    <AppProvider>
      <SenhaCard />
    </AppProvider>,
  );
}

function preencher(nova: string, repetida: string) {
  fireEvent.change(screen.getByLabelText(/Escolha uma senha|Nova senha/), {
    target: { value: nova },
  });
  fireEvent.change(screen.getByLabelText("Repita para confirmar"), {
    target: { value: repetida },
  });
}

describe("cartao da senha sem senha criada", () => {
  test("pede a senha e so libera o botao quando as duas estao preenchidas", async () => {
    api = instalarApi();
    montar();

    const botao = (await screen.findByRole("button", { name: "Criar senha" })) as HTMLButtonElement;
    assert.equal(botao.disabled, true);

    fireEvent.change(screen.getByLabelText("Escolha uma senha"), { target: { value: "abcdef" } });
    assert.equal(botao.disabled, true);

    fireEvent.change(screen.getByLabelText("Repita para confirmar"), { target: { value: "abcdef" } });
    assert.equal(botao.disabled, false);
  });

  test("senha curta demais nao e enviada", async () => {
    api = instalarApi();
    montar();
    await screen.findByRole("button", { name: "Criar senha" });

    preencher("abc", "abc");
    fireEvent.submit(screen.getByRole("button", { name: "Criar senha" }).closest("form")!);

    await screen.findByText(`A senha precisa ter pelo menos ${PASSWORD_MIN_LENGTH} caracteres.`);
    assert.equal(api.chamadas.length, 1, "so o status foi consultado");
  });

  test("senhas diferentes pedem para repetir", async () => {
    api = instalarApi();
    montar();
    await screen.findByRole("button", { name: "Criar senha" });

    preencher("segredo-novo", "segredo-outro");
    fireEvent.submit(screen.getByRole("button", { name: "Criar senha" }).closest("form")!);

    await screen.findByText("As duas senhas não são iguais.");
    assert.equal((screen.getByLabelText("Repita para confirmar") as HTMLInputElement).value, "");
  });

  test("criar a senha grava no servidor e mostra com qual e-mail entrar", async () => {
    api = instalarApi();
    montar();
    await screen.findByRole("button", { name: "Criar senha" });

    preencher("segredo-novo", "segredo-novo");
    fireEvent.click(screen.getByRole("button", { name: "Criar senha" }));

    await screen.findByText(/Senha salva\./);
    await screen.findByText(`Entre com ${HENRI_EMAIL} e ela.`);
    const definir = api.chamadas.find((c) => c.rota === "POST /api/auth/senha/definir");
    assert.equal(api.senha.configurada, true);
    assert.ok(definir);
  });

  test("o campo mostra ou esconde a senha", async () => {
    api = instalarApi();
    montar();
    await screen.findByRole("button", { name: "Criar senha" });

    const campo = screen.getByLabelText("Escolha uma senha") as HTMLInputElement;
    assert.equal(campo.type, "password");

    fireEvent.click(screen.getByRole("checkbox", { name: "Mostrar a senha" }));
    assert.equal(campo.type, "text");
  });

  test("erro do servidor aparece no alerta do cartao", async () => {
    api = instalarApi();
    montar();
    await screen.findByRole("button", { name: "Criar senha" });

    api.proxima = { status: 400, message: "Senha recusada." };
    preencher("segredo-novo", "segredo-novo");
    fireEvent.click(screen.getByRole("button", { name: "Criar senha" }));

    assert.equal((await screen.findByRole("alert")).textContent, "Senha recusada.");
    assert.equal(api.senha.configurada, false);
  });

  test("se o status nao carrega, o cartao cai no cadastro de senha", async () => {
    api = instalarApi();
    api.proxima = { status: 500, message: "falhou" };
    montar();

    await screen.findByRole("button", { name: "Criar senha" });
  });
});

describe("cartao da senha ja criada", () => {
  test("mostra que a senha existe, com trocar e remover", async () => {
    api = instalarApi({ senha: { configurada: true } });
    montar();

    await screen.findByText(/Senha criada\./);
    assert.ok(screen.getByRole("button", { name: "Trocar" }));
    assert.ok(screen.getByRole("button", { name: "Remover" }));
  });

  test("trocar abre o formulario; cancelar volta sem gravar", async () => {
    api = instalarApi({ senha: { configurada: true } });
    montar();
    await screen.findByText(/Senha criada\./);

    fireEvent.click(screen.getByRole("button", { name: "Trocar" }));
    assert.ok(screen.getByLabelText("Nova senha"));

    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    await screen.findByText(/Senha criada\./);
    assert.equal(api.chamadas.some((c) => c.rota === "POST /api/auth/senha/definir"), false);
  });

  test("trocar a senha grava a nova e confirma com 'Senha salva'", async () => {
    api = instalarApi({ senha: { configurada: true } });
    montar();
    await screen.findByText(/Senha criada\./);

    fireEvent.click(screen.getByRole("button", { name: "Trocar" }));
    preencher("outra-senha", "outra-senha");
    fireEvent.click(screen.getByRole("button", { name: "Trocar senha" }));

    await screen.findByText(/Senha salva\./);
    assert.ok(api.chamadas.some((c) => c.rota === "POST /api/auth/senha/definir"));
  });

  test("remover volta ao cadastro, sem senha", async () => {
    api = instalarApi({ senha: { configurada: true } });
    montar();
    await screen.findByText(/Senha criada\./);

    fireEvent.click(screen.getByRole("button", { name: "Remover" }));

    await screen.findByRole("button", { name: "Criar senha" });
    assert.equal(api.senha.configurada, false);
  });

  test("erro ao remover aparece no cartao e a senha continua", async () => {
    api = instalarApi({ senha: { configurada: true } });
    montar();
    await screen.findByText(/Senha criada\./);

    api.proxima = { status: 500, message: "Não deu para remover." };
    fireEvent.click(screen.getByRole("button", { name: "Remover" }));

    assert.equal((await screen.findByRole("alert")).textContent, "Não deu para remover.");
    assert.equal(api.senha.configurada, true);
  });
});
