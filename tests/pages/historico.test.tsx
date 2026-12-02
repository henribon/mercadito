import "../support/dom.ts";
import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { cleanup, render, screen } from "@testing-library/react";

import { type Banco, bancoComLogin } from "../support/banco.ts";
import { HOUSE } from "../support/fixtures.ts";
import { AppProvider } from "../../src/components/AppProvider.tsx";
import HistoricoPage from "../../src/app/historico/page.tsx";
import { money } from "../../src/lib/format.ts";

let banco: Banco | undefined;

afterEach(async () => {
  cleanup();
  await banco?.fechar();
  banco = undefined;
});

function montar() {
  return render(
    <AppProvider>
      <HistoricoPage />
    </AppProvider>,
  );
}

/** Uma compra com seus itens, direto no banco de teste. */
async function comprar(
  db: Banco["db"],
  compra: {
    id: string;
    loja: string | null;
    quando: string;
    total: number | null;
    pago: number | null;
    itens: number;
  },
) {
  await db.query(
    `insert into purchases (id, household_id, store_name, access_key, total_amount, paid_amount, purchased_at, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, 'user-henri')`,
    [compra.id, HOUSE, compra.loja, `CHAVE-${compra.id}`, compra.total, compra.pago, compra.quando],
  );
  for (let posicao = 0; posicao < compra.itens; posicao += 1) {
    await db.query(
      `insert into purchase_items (purchase_id, household_id, raw_description, quantity, unit, unit_price, total_price, position)
       values ($1, $2, $3, 1, 'UN', 1, 1, $4)`,
      [compra.id, HOUSE, `ITEM ${posicao}`, posicao],
    );
  }
}

const COMPRA_ESTE_MES = "aaaaaaaa-0000-0000-0000-00000000c001";
const COMPRA_ANTIGA = "aaaaaaaa-0000-0000-0000-00000000c002";
const COMPRA_SEM_PAGO = "aaaaaaaa-0000-0000-0000-00000000c003";
const COMPRA_SEM_LOJA = "aaaaaaaa-0000-0000-0000-00000000c004";

describe("historico", () => {
  test("sem casa, pede para criar ou entrar numa primeiro", async () => {
    banco = await bancoComLogin({ casa: false });
    montar();

    await screen.findByText("Crie ou entre numa casa primeiro.");
  });

  test("casa sem compras mostra a dica de escanear o primeiro cupom", async () => {
    banco = await bancoComLogin();
    montar();

    await screen.findByText(/Nenhuma compra ainda/);
    // Sem compras o total do mes e zero, e o cabecalho mostra isso.
    assert.ok(screen.getByText(/0,00\s+neste mês/));
  });

  test("lista as compras, soma o mes corrente e aponta cada uma para o detalhe", async () => {
    banco = await bancoComLogin();
    const agora = new Date();
    const mesPassado = new Date(agora.getFullYear() - 1, agora.getMonth(), 15).toISOString();

    await comprar(banco.db, {
      id: COMPRA_ESTE_MES,
      loja: "Mercado Um",
      quando: agora.toISOString(),
      total: 50,
      pago: 48,
      itens: 3,
    });
    // Sem pago informado, vale o total.
    await comprar(banco.db, {
      id: COMPRA_SEM_PAGO,
      loja: null,
      quando: agora.toISOString(),
      total: 30,
      pago: null,
      itens: 1,
    });
    await comprar(banco.db, {
      id: COMPRA_ANTIGA,
      loja: "Padaria",
      quando: mesPassado,
      total: 100,
      pago: 100,
      itens: 2,
    });

    montar();

    // money() usa espaco nao quebravel; o matcher normaliza espacos, entao casamos so o valor.
    await screen.findByText(/78,00\s+neste mês/);
    assert.equal(screen.getByText("Mercado Um").closest("a")?.getAttribute("href"), `/historico/${COMPRA_ESTE_MES}`);
    // Compra sem nome de loja aparece como "Compra".
    assert.ok(screen.getByText("Compra"));
    assert.ok(screen.getByText("Padaria"));
    assert.match(screen.getByText("Mercado Um").parentElement?.textContent ?? "", /3 itens/);
    assert.equal(screen.getByText(/^R\$\s100,00$/).tagName, "SPAN");
  });

  test("erro ao buscar as compras aparece na tela", async () => {
    banco = await bancoComLogin();
    const original = banco.db.query.bind(banco.db);
    banco.db.query = (async (sql: string, params?: unknown[]) => {
      if (/from purchases p/.test(sql)) throw new Error("historico indisponivel");
      return original(sql, params);
    }) as typeof banco.db.query;

    montar();

    await screen.findByText("historico indisponivel");
    assert.equal(screen.queryByText(/Nenhuma compra ainda/), null);
  });

  test("erro sem mensagem usa a frase padrao", async () => {
    banco = await bancoComLogin();
    const original = banco.db.query.bind(banco.db);
    banco.db.query = (async (sql: string, params?: unknown[]) => {
      if (/from purchases p/.test(sql)) throw "estranho";
      return original(sql, params);
    }) as typeof banco.db.query;

    montar();

    await screen.findByText("Falha ao carregar.");
  });
});
