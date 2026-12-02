import "../support/dom.ts";
import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { type Banco, bancoComLogin } from "../support/banco.ts";
import { HENRI, HOUSE } from "../support/fixtures.ts";
import { AppProvider } from "../../src/components/AppProvider.tsx";
import ListaPage from "../../src/app/page.tsx";

/**
 * A tela principal: a lista de compras, o que falta, e as sugestoes de reposicao.
 * Cada teste monta o seu proprio banco, com os produtos e compras que precisa.
 */

const ARROZ = "aaaaaaaa-0000-0000-0000-00000000e001";
const LEITE = "aaaaaaaa-0000-0000-0000-00000000e002";
const COMPRA = "aaaaaaaa-0000-0000-0000-00000000e0c1";
const DIA = 24 * 60 * 60 * 1000;

let banco: Banco | undefined;

afterEach(async () => {
  cleanup();
  await banco?.fechar();
  banco = undefined;
});

function montar() {
  return render(
    <AppProvider>
      <ListaPage />
    </AppProvider>,
  );
}

/** Data ISO de `dias` atras, para as compras do historico. */
function ha(dias: number): string {
  return new Date(Date.now() - dias * DIA).toISOString();
}

describe("lista de compras", () => {
  test("enquanto os dados carregam, mostra so o spinner", async () => {
    banco = await bancoComLogin();
    montar();

    assert.equal(screen.queryByRole("heading"), null);
    await screen.findByRole("heading", { name: "Lista" });
  });

  test("erro ao carregar aparece no lugar da lista", async () => {
    banco = await bancoComLogin();
    const original = banco.db.query.bind(banco.db);
    banco.db.query = (async (sql: string, params?: unknown[]) => {
      if (/from products p/.test(sql)) throw new Error("lista indisponivel");
      return original(sql, params);
    }) as typeof banco.db.query;

    montar();

    await screen.findByText("lista indisponivel");
    assert.equal(screen.queryByRole("heading", { name: "Lista" }), null);
  });

  test("sem casa, mostra a tela de criar ou entrar numa casa", async () => {
    banco = await bancoComLogin({ casa: false });
    montar();

    await screen.findByText("Crie a casa onde a lista de vocês vai ficar.");
  });

  test("lista vazia diz que nada falta e convida a adicionar", async () => {
    banco = await bancoComLogin();
    montar();

    await screen.findByText("Nada faltando");
    assert.ok(screen.getByText(/A lista está vazia/));
  });

  test("mostra o que falta, com a quantidade quando passa de um e a ultima compra", async () => {
    banco = await bancoComLogin();
    await banco.db.exec(`
      insert into products (id, household_id, name, norm_name, unit) values
        ('${ARROZ}', '${HOUSE}', 'Arroz', 'ARROZ', 'UN'),
        ('${LEITE}', '${HOUSE}', 'Leite integral', 'INTEGRAL LEITE', 'UN');
      insert into purchases (id, household_id, store_name, total_amount, paid_amount, purchased_at, created_by)
        values ('${COMPRA}', '${HOUSE}', 'Mercado', 20, 20, '${ha(5)}', '${HENRI}');
      insert into purchase_items (purchase_id, household_id, product_id, raw_description, quantity, unit, unit_price, total_price, position)
        values ('${COMPRA}', '${HOUSE}', '${ARROZ}', 'ARROZ', 1, 'UN', 20, 20, 0);
      insert into list_items (household_id, product_id, quantity, added_by) values
        ('${HOUSE}', '${ARROZ}', 2, '${HENRI}'),
        ('${HOUSE}', '${LEITE}', 1, '${HENRI}');
    `);
    montar();

    await screen.findByText("2 itens para comprar");
    // A quantidade vem num <span> ao lado do nome, so quando passa de um.
    assert.ok(screen.getByText("Arroz"));
    assert.ok(screen.getByText("· 2"));
    assert.match(screen.getByText(/^Última compra /).textContent ?? "", /Última compra/);
    assert.ok(screen.getByText("Primeira vez"));
    assert.ok(screen.getByText(/^Leite integral$/));
  });

  test("marcar como comprado tira o item da lista", async () => {
    banco = await bancoComLogin();
    await banco.db.exec(`
      insert into products (id, household_id, name, norm_name, unit) values
        ('${LEITE}', '${HOUSE}', 'Leite integral', 'INTEGRAL LEITE', 'UN');
      insert into list_items (household_id, product_id, quantity, added_by)
        values ('${HOUSE}', '${LEITE}', 1, '${HENRI}');
    `);
    montar();

    fireEvent.click(await screen.findByRole("button", { name: "Marcar Leite integral como comprado" }));

    await screen.findByText("Nada faltando");
  });

  test("remover tira o item da lista sem marcar como comprado", async () => {
    banco = await bancoComLogin();
    await banco.db.exec(`
      insert into products (id, household_id, name, norm_name, unit) values
        ('${LEITE}', '${HOUSE}', 'Leite integral', 'INTEGRAL LEITE', 'UN');
      insert into list_items (household_id, product_id, quantity, added_by)
        values ('${HOUSE}', '${LEITE}', 1, '${HENRI}');
    `);
    montar();

    fireEvent.click(await screen.findByRole("button", { name: "Remover Leite integral da lista" }));

    await screen.findByText("Nada faltando");
  });

  test("sugere a reposicao de produto recorrente atrasado, e adiciona com um toque", async () => {
    banco = await bancoComLogin();
    await banco.db.exec(`
      insert into products (id, household_id, name, norm_name, unit, is_recurring, recurrence_days) values
        ('${ARROZ}', '${HOUSE}', 'Arroz', 'ARROZ', 'UN', true, 7);
      insert into purchases (id, household_id, store_name, total_amount, paid_amount, purchased_at, created_by)
        values ('${COMPRA}', '${HOUSE}', 'Mercado', 20, 20, '${ha(30)}', '${HENRI}');
      insert into purchase_items (purchase_id, household_id, product_id, raw_description, quantity, unit, unit_price, total_price, position)
        values ('${COMPRA}', '${HOUSE}', '${ARROZ}', 'ARROZ', 1, 'UN', 20, 20, 0);
    `);
    montar();

    await screen.findByText("Hora de repor");
    assert.match(screen.getByText(/costuma ser a cada 7/).textContent ?? "", /^Faz \d+ dias/);
    assert.equal(screen.getByText("atrasado").tagName, "SPAN");

    fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));

    await screen.findByText("1 item para comprar");
    assert.equal(screen.queryByText("Hora de repor"), null);
  });

  test("sugestao perto do intervalo aparece como 'chegando'", async () => {
    banco = await bancoComLogin();
    await banco.db.exec(`
      insert into products (id, household_id, name, norm_name, unit, is_recurring, recurrence_days) values
        ('${LEITE}', '${HOUSE}', 'Leite integral', 'INTEGRAL LEITE', 'UN', true, 10);
      insert into purchases (id, household_id, store_name, total_amount, paid_amount, purchased_at, created_by)
        values ('${COMPRA}', '${HOUSE}', 'Mercado', 9, 9, '${ha(9)}', '${HENRI}');
      insert into purchase_items (purchase_id, household_id, product_id, raw_description, quantity, unit, unit_price, total_price, position)
        values ('${COMPRA}', '${HOUSE}', '${LEITE}', 'LEITE', 1, 'UN', 9, 9, 0);
    `);
    montar();

    await screen.findByText("chegando");
    assert.match(screen.getByText(/perto dos 10 de costume/).textContent ?? "", /^Faz \d+ dias/);
    assert.equal(screen.queryByText("atrasado"), null);
  });
});
