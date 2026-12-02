import "../support/dom.ts";
import { test, describe, before, after, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { type Banco, bancoComLogin } from "../support/banco.ts";
import { HENRI, HENRI_EMAIL, HOUSE } from "../support/fixtures.ts";
import { installFakeSmtp, resetMailer, SMTP_ENV, sentMail } from "../support/mailer.ts";
import { AppProvider } from "../../src/components/AppProvider.tsx";
import ResumoPage from "../../src/app/resumo/page.tsx";
import { monthLabel, money } from "../../src/lib/format.ts";

/**
 * O resumo de gastos: total do mes com a comparacao, mercados, onde sai mais
 * barato, o que se repete e o relatorio por e-mail. Os numeros vem de compras
 * gravadas no banco de teste, datadas em relacao a hoje.
 */

const LEITE = "aaaaaaaa-0000-0000-0000-00000000a001";
const PAO = "aaaaaaaa-0000-0000-0000-00000000a002";
const COMPRA_A = "aaaaaaaa-0000-0000-0000-00000000a0c1";
const COMPRA_B = "aaaaaaaa-0000-0000-0000-00000000a0c2";
const COMPRA_ANTIGA = "aaaaaaaa-0000-0000-0000-00000000a0c3";

let banco: Banco | undefined;
let restaurarSmtp: () => void;

before(() => {
  Object.assign(process.env, SMTP_ENV);
  restaurarSmtp = installFakeSmtp();
});

after(() => restaurarSmtp());

beforeEach(() => resetMailer());

afterEach(async () => {
  cleanup();
  await banco?.fechar();
  banco = undefined;
});

function montar() {
  return render(
    <AppProvider>
      <ResumoPage />
    </AppProvider>,
  );
}

/** A secao (<section>) que tem este titulo, para buscar dentro dela. */
function secao(titulo: string): HTMLElement {
  return screen.getByRole("heading", { name: titulo }).closest("section") as HTMLElement;
}

/** Dia 15 do mes anterior, ao meio-dia local — longe das bordas de qualquer mes. */
function mesPassado(): Date {
  const agora = new Date();
  return new Date(agora.getFullYear(), agora.getMonth() - 1, 15, 12);
}

/**
 * Este mes: Mercado A (60) e Mercado B (40), com leite comprado nos dois.
 * Mes passado: Mercado A (80). Leite e 5 no A e 6 no B.
 */
async function semearGastos(db: Banco["db"]) {
  const agora = new Date().toISOString();
  await db.exec(`
    insert into products (id, household_id, name, norm_name, unit) values
      ('${LEITE}', '${HOUSE}', 'Leite integral', 'INTEGRAL LEITE', 'UN'),
      ('${PAO}', '${HOUSE}', 'Pao frances', 'FRANCES PAO', 'UN');
  `);
  await db.query(
    `insert into purchases (id, household_id, store_name, total_amount, paid_amount, purchased_at, created_by)
     values ($1, $2, 'Mercado A', 60, 60, $3, $4),
            ($5, $2, 'Mercado B', 40, 40, $3, $4),
            ($6, $2, 'Mercado A', 80, 80, $7, $4)`,
    [COMPRA_A, HOUSE, agora, HENRI, COMPRA_B, COMPRA_ANTIGA, mesPassado().toISOString()],
  );
  await db.query(
    `insert into purchase_items (purchase_id, household_id, product_id, raw_description, quantity, unit, unit_price, total_price, position)
     values ($1, $2, $3, 'LEITE', 2, 'UN', 5, 10, 0),
            ($4, $2, $3, 'LEITE', 1, 'UN', 6, 6, 0),
            ($4, $2, $5, 'PAO', 1, 'UN', 34, 34, 1)`,
    [COMPRA_A, HOUSE, LEITE, COMPRA_B, PAO],
  );
}

describe("resumo de gastos", () => {
  test("sem casa, pede para criar ou entrar numa primeiro", async () => {
    banco = await bancoComLogin({ casa: false });
    montar();

    await screen.findByText("Crie ou entre numa casa primeiro.");
  });

  test("mes sem nenhuma compra diz isso em cada secao", async () => {
    banco = await bancoComLogin();
    montar();

    await screen.findByText("Nenhuma compra registrada neste mês.");
    assert.ok(screen.getByText(/^R\$\s0,00$/));
    assert.ok(screen.getByText(/Ainda não dá para comparar/));
    assert.ok(screen.getByText(/Nenhum produto foi comprado duas vezes/));
    assert.equal(screen.queryByRole("heading", { name: "Mercados" }), null);
  });

  test("mostra o total do mes, a variacao sobre o mes anterior e os mercados", async () => {
    banco = await bancoComLogin();
    await semearGastos(banco.db);
    montar();

    await screen.findByText(/^R\$\s100,00$/);
    // 100 contra 80 no mes anterior: 25% a mais.
    assert.ok(screen.getByText(/25%/));
    assert.match(
      screen.getByText(/^que em /).textContent ?? "",
      new RegExp(`\\(${money(80).replace("$", "\\$").replace(/\s/g, "\\s")}\\)`),
    );

    assert.ok(screen.getByText("2 compras em 2 mercados"));
    assert.ok(screen.getByRole("heading", { name: "Mercados" }));
    assert.ok(within(secao("Mercados")).getByText("Mercado A", { selector: "p" }));
    assert.match(screen.getByText(/^Você foi mais vezes ao/).textContent ?? "", /Mercado A/);
  });

  test("navega entre os meses; o proximo fica desligado no mes atual", async () => {
    banco = await bancoComLogin();
    await semearGastos(banco.db);
    montar();
    await screen.findByText(/^R\$\s100,00$/);

    const proximo = screen.getByRole("button", { name: "Próximo mês" }) as HTMLButtonElement;
    assert.equal(proximo.disabled, true);

    fireEvent.click(screen.getByRole("button", { name: "Mês anterior" }));

    const anterior = mesPassado();
    await screen.findByText(monthLabel(anterior));
    // O total e a linha do mercado aparecem com o mesmo valor: basta um deles.
    await screen.findAllByText(/^R\$\s80,00$/);
    assert.equal(proximo.disabled, false);

    fireEvent.click(proximo);
    await screen.findByText(/^R\$\s100,00$/);
  });

  test("onde sai mais barato compara o mesmo produto entre os mercados", async () => {
    banco = await bancoComLogin();
    await semearGastos(banco.db);
    montar();

    await screen.findByRole("heading", { name: "Onde sai mais barato" });
    assert.match(
      screen.getByText(/tem o menor preço em 1 de 1 produtos comparados/).textContent ?? "",
      /Mercado A/,
    );
    const linha = within(secao("Onde sai mais barato")).getByText("Leite integral").closest("li") as HTMLElement;
    assert.ok(linha.querySelector(".chip")?.textContent?.includes("mais barato"));
    assert.match(linha.textContent ?? "", /no Mercado A/);
    assert.match(linha.textContent ?? "", /no Mercado B/);
  });

  test("o que se repete lista o produto comprado em mais de uma nota", async () => {
    banco = await bancoComLogin();
    await semearGastos(banco.db);
    montar();

    await screen.findByRole("heading", { name: "O que mais se repete" });
    const repete = secao("O que mais se repete");
    assert.ok(within(repete).getByText(/2 compras · 3 un no total/));
    assert.ok(within(repete).getByText("Leite integral"));
  });

  test("mostra as seis primeiras linhas e o botao para ver o resto", async () => {
    banco = await bancoComLogin();
    const agora = new Date().toISOString();
    // Sete produtos, cada um comprado duas vezes: uma linha a mais que o limite.
    for (let i = 0; i < 7; i += 1) {
      const produto = `bbbbbbbb-0000-0000-0000-0000000000${i}0`;
      await banco.db.query(
        `insert into products (id, household_id, name, norm_name, unit) values ($1, $2, $3, $4, 'UN')`,
        [produto, HOUSE, `Produto ${i}`, `PRODUTO ${i}`],
      );
      for (const compra of [0, 1]) {
        const id = `cccccccc-0000-0000-0000-0000000000${i}${compra}`;
        await banco.db.query(
          `insert into purchases (id, household_id, store_name, total_amount, paid_amount, purchased_at, created_by)
           values ($1, $2, 'Mercado A', 10, 10, $3, $4)`,
          [id, HOUSE, agora, HENRI],
        );
        await banco.db.query(
          `insert into purchase_items (purchase_id, household_id, product_id, raw_description, quantity, unit, unit_price, total_price, position)
           values ($1, $2, $3, 'X', 1, 'UN', 10, 10, 0)`,
          [id, HOUSE, produto],
        );
      }
    }
    montar();

    const mais = await screen.findByRole("button", { name: "Mostrar mais 1" });
    fireEvent.click(mais);
    await screen.findByRole("button", { name: "Mostrar menos" });
  });

  test("enviar o relatorio do mes manda o e-mail e confirma o destino", async () => {
    banco = await bancoComLogin();
    await semearGastos(banco.db);
    montar();

    fireEvent.click(await screen.findByRole("button", { name: /Enviar agora o de/ }));

    const confirmacao = await screen.findByRole("status");
    assert.equal(confirmacao.textContent, `Enviado para ${HENRI_EMAIL}.`);
    assert.equal(sentMail.length, 1);
    assert.equal(sentMail[0].to, HENRI_EMAIL);
  });

  test("relatorio de um mes sem compras nao e enviado e explica o motivo", async () => {
    banco = await bancoComLogin();
    await semearGastos(banco.db);
    montar();
    await screen.findByText(/^R\$\s100,00$/);

    fireEvent.click(screen.getByRole("button", { name: "Mês anterior" }));
    await screen.findAllByText(/^R\$\s80,00$/);
    fireEvent.click(screen.getByRole("button", { name: "Mês anterior" }));

    fireEvent.click(await screen.findByRole("button", { name: /Enviar agora o de/ }));

    const aviso = await screen.findByRole("alert");
    assert.match(aviso.textContent ?? "", /Nenhuma compra registrada neste mês/);
    assert.equal(sentMail.length, 0);
  });

  test("erro ao buscar os gastos aparece no lugar dos numeros", async () => {
    banco = await bancoComLogin();
    const original = banco.db.query.bind(banco.db);
    banco.db.query = (async (sql: string, params?: unknown[]) => {
      if (/coalesce\(sum\(coalesce\(p\.paid_amount/.test(sql)) throw new Error("resumo indisponivel");
      return original(sql, params);
    }) as typeof banco.db.query;
    montar();

    await screen.findByText("resumo indisponivel");
    await waitFor(() => assert.equal(screen.queryByText(/^R\$/), null));
  });
});
