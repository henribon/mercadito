import "../support/dom.ts";
import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { cleanup, render, screen } from "@testing-library/react";

import { type Banco, bancoComLogin } from "../support/banco.ts";
import { HOUSE } from "../support/fixtures.ts";
import { navigation } from "../support/stubs/next-navigation.tsx";
import { AppProvider } from "../../src/components/AppProvider.tsx";
import CompraPage from "../../src/app/historico/[id]/page.tsx";
import { dateTime } from "../../src/lib/format.ts";

const COMPRA = "aaaaaaaa-0000-0000-0000-00000000d001";
const ARROZ = "aaaaaaaa-0000-0000-0000-00000000d101";

let banco: Banco | undefined;

afterEach(async () => {
  cleanup();
  navigation.params = {};
  await banco?.fechar();
  banco = undefined;
});

function montar() {
  return render(
    <AppProvider>
      <CompraPage />
    </AppProvider>,
  );
}

/** O valor que aparece ao lado de um rotulo da lista de totais. */
function valorDe(rotulo: string): string {
  const linha = screen.getByText(rotulo).parentElement;
  return linha?.lastElementChild?.textContent ?? "";
}

describe("detalhe da compra", () => {
  test("mostra loja, data, totais, itens e a chave da nota", async () => {
    banco = await bancoComLogin();
    await banco.db.exec(`
      insert into products (id, household_id, name, norm_name, unit) values
        ('${ARROZ}', '${HOUSE}', 'Arroz', 'ARROZ', 'UN');
      insert into purchases (id, household_id, store_name, store_cnpj, access_key, total_amount, paid_amount, discount, purchased_at, created_by)
        values ('${COMPRA}', '${HOUSE}', 'Mercado Um', '12.345.678/0001-90', 'CHAVE-DETALHE', 50, 48, 2,
                '2026-10-01T15:00:00Z', 'user-henri');
      insert into purchase_items (purchase_id, household_id, product_id, raw_description, quantity, unit, unit_price, total_price, position)
        values ('${COMPRA}', '${HOUSE}', '${ARROZ}', 'ARROZ TIPO 1 5KG', 2, 'UN', 10, 20, 0),
               ('${COMPRA}', '${HOUSE}', null, 'PAPEL HIG', 1, 'UN', 30, 30, 1);
    `);
    navigation.params = { id: COMPRA };
    montar();

    await screen.findByRole("heading", { name: "Mercado Um" });
    assert.ok(screen.getByText(dateTime("2026-10-01T15:00:00Z")));
    assert.equal(valorDe("Itens"), "2");
    assert.match(valorDe("Total"), /50,00/);
    assert.match(valorDe("Desconto"), /2,00/);
    assert.match(valorDe("Pago"), /48,00/);

    assert.match(screen.getByText(/^CNPJ /).textContent ?? "", /12\.345\.678\/0001-90/);
    assert.equal(screen.getByText("CHAVE-DETALHE").tagName, "P");
  });

  test("item associado a um produto mostra o nome do produto e a descricao da nota", async () => {
    banco = await bancoComLogin();
    await banco.db.exec(`
      insert into products (id, household_id, name, norm_name, unit) values
        ('${ARROZ}', '${HOUSE}', 'Arroz', 'ARROZ', 'UN');
      insert into purchases (id, household_id, store_name, total_amount, paid_amount, purchased_at, created_by)
        values ('${COMPRA}', '${HOUSE}', 'Mercado Um', 20, 20, '2026-10-01T15:00:00Z', 'user-henri');
      insert into purchase_items (purchase_id, household_id, product_id, raw_description, quantity, unit, unit_price, total_price, position)
        values ('${COMPRA}', '${HOUSE}', '${ARROZ}', 'ARROZ TIPO 1 5KG', 2, 'KG', 10, 20, 0);
    `);
    navigation.params = { id: COMPRA };
    montar();

    await screen.findByText("Arroz");
    assert.ok(screen.getByText(/ARROZ TIPO 1 5KG/));
    assert.match(screen.getByText(/× R\$/).textContent ?? "", /2 kg/);
  });

  test("item sem produto cadastrado mostra a descricao crua da nota", async () => {
    banco = await bancoComLogin();
    await banco.db.exec(`
      insert into purchases (id, household_id, store_name, total_amount, paid_amount, purchased_at, created_by)
        values ('${COMPRA}', '${HOUSE}', 'Mercado Um', 30, 30, '2026-10-01T15:00:00Z', 'user-henri');
      insert into purchase_items (purchase_id, household_id, product_id, raw_description, quantity, unit, unit_price, total_price, position)
        values ('${COMPRA}', '${HOUSE}', null, 'PAPEL HIG', 1, 'UN', 30, 30, 0);
    `);
    navigation.params = { id: COMPRA };
    montar();

    await screen.findByText("PAPEL HIG");
    assert.equal(screen.queryByText(/·/), null);
  });

  test("compra sem loja, sem desconto, sem CNPJ nem valores mostra so o que existe", async () => {
    banco = await bancoComLogin();
    await banco.db.exec(`
      insert into purchases (id, household_id, store_name, store_cnpj, access_key, total_amount, paid_amount, discount, purchased_at, created_by)
        values ('${COMPRA}', '${HOUSE}', null, null, null, null, null, 0, '2026-10-01T15:00:00Z', 'user-henri');
    `);
    navigation.params = { id: COMPRA };
    montar();

    await screen.findByRole("heading", { name: "Compra" });
    assert.equal(screen.queryByText("Total"), null);
    assert.equal(screen.queryByText("Desconto"), null);
    assert.equal(screen.queryByText(/^CNPJ/), null);
    assert.equal(valorDe("Pago"), "—");
  });

  test("compra que nao existe para esta casa mostra o aviso", async () => {
    banco = await bancoComLogin();
    navigation.params = { id: "aaaaaaaa-0000-0000-0000-00000000dead" };
    montar();

    await screen.findByText("Compra não encontrada.");
  });

  test("erro ao buscar a compra aparece na tela", async () => {
    banco = await bancoComLogin();
    const original = banco.db.query.bind(banco.db);
    banco.db.query = (async (sql: string, params?: unknown[]) => {
      if (/from purchases where id/.test(sql)) throw new Error("compra indisponivel");
      return original(sql, params);
    }) as typeof banco.db.query;
    navigation.params = { id: COMPRA };
    montar();

    await screen.findByText("compra indisponivel");
  });

  test("sem o id na rota, a pagina nao busca nada", async () => {
    banco = await bancoComLogin();
    navigation.params = {};
    montar();

    assert.equal(screen.queryByRole("heading"), null);
    assert.equal(screen.queryByText("Compra não encontrada."), null);
  });
});
