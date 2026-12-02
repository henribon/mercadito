import "../support/dom.ts";
import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { type Banco, bancoComLogin } from "../support/banco.ts";
import { HENRI, HOUSE } from "../support/fixtures.ts";
import { AppProvider } from "../../src/components/AppProvider.tsx";
import ProdutosPage from "../../src/app/produtos/page.tsx";

/**
 * O catalogo de produtos: agrupamento, busca, edicao de cada produto e as
 * acoes de lista e exclusao.
 */

const ARROZ = "aaaaaaaa-0000-0000-0000-00000000f001";
const LEITE = "aaaaaaaa-0000-0000-0000-00000000f002";
const CAFE = "aaaaaaaa-0000-0000-0000-00000000f003";
const COMPRA_A = "aaaaaaaa-0000-0000-0000-00000000f0c1";
const COMPRA_B = "aaaaaaaa-0000-0000-0000-00000000f0c2";
const DIA = 24 * 60 * 60 * 1000;

let banco: Banco | undefined;
const confirmOriginal = window.confirm;

afterEach(async () => {
  cleanup();
  window.confirm = confirmOriginal;
  await banco?.fechar();
  banco = undefined;
});

function montar() {
  return render(
    <AppProvider>
      <ProdutosPage />
    </AppProvider>,
  );
}

function ha(dias: number): string {
  return new Date(Date.now() - dias * DIA).toISOString();
}

/** Arroz recorrente (comprado duas vezes), leite e cafe sem nenhuma compra. */
async function catalogoPadrao(db: Banco["db"]) {
  await db.exec(`
    insert into products (id, household_id, name, norm_name, unit, is_recurring, recurrence_days) values
      ('${ARROZ}', '${HOUSE}', 'Arroz', 'ARROZ', 'UN', true, 7),
      ('${LEITE}', '${HOUSE}', 'Leite integral', 'INTEGRAL LEITE', 'UN', false, null),
      ('${CAFE}', '${HOUSE}', 'Cafe moido', 'CAFE MOIDO', 'UN', false, null);
    insert into purchases (id, household_id, store_name, total_amount, paid_amount, purchased_at, created_by) values
      ('${COMPRA_A}', '${HOUSE}', 'Mercado', 20, 20, '${ha(30)}', '${HENRI}'),
      ('${COMPRA_B}', '${HOUSE}', 'Mercado', 22, 22, '${ha(23)}', '${HENRI}');
    insert into purchase_items (purchase_id, household_id, product_id, raw_description, quantity, unit, unit_price, total_price, position) values
      ('${COMPRA_A}', '${HOUSE}', '${ARROZ}', 'ARROZ', 1, 'UN', 20, 20, 0),
      ('${COMPRA_B}', '${HOUSE}', '${ARROZ}', 'ARROZ', 1, 'UN', 22, 22, 0);
  `);
}

describe("catalogo de produtos", () => {
  test("sem casa, pede para criar ou entrar numa primeiro", async () => {
    banco = await bancoComLogin({ casa: false });
    montar();

    await screen.findByText("Crie ou entre numa casa primeiro.");
  });

  test("catalogo vazio explica como ele se preenche", async () => {
    banco = await bancoComLogin();
    montar();

    await screen.findByText(/O catálogo se preenche sozinho/);
    assert.ok(screen.getByText("0 produtos no catálogo"));
  });

  test("separa os recorrentes dos demais, com a contagem no topo", async () => {
    banco = await bancoComLogin();
    await catalogoPadrao(banco.db);
    montar();

    await screen.findByText("3 produtos no catálogo");
    assert.ok(screen.getByRole("heading", { name: "Sempre em casa" }));
    assert.ok(screen.getByRole("heading", { name: "Demais produtos" }));
    assert.ok(screen.getByText("Leite integral"));
    assert.ok(screen.getByText("Cafe moido"));
  });

  test("sem nada recorrente, a unica secao se chama Todos", async () => {
    banco = await bancoComLogin();
    await banco.db.exec(`
      insert into products (id, household_id, name, norm_name, unit) values
        ('${LEITE}', '${HOUSE}', 'Leite integral', 'INTEGRAL LEITE', 'UN');
    `);
    montar();

    await screen.findByRole("heading", { name: "Todos" });
    assert.equal(screen.queryByRole("heading", { name: "Sempre em casa" }), null);
  });

  test("a busca filtra pelos termos, sem acento e sem caixa", async () => {
    banco = await bancoComLogin();
    await catalogoPadrao(banco.db);
    montar();
    await screen.findByText("3 produtos no catálogo");

    fireEvent.change(screen.getByLabelText("Buscar produto"), { target: { value: "CAFÉ mo" } });

    assert.ok(screen.getByText("Cafe moido"));
    assert.equal(screen.queryByText("Leite integral"), null);
    assert.equal(screen.queryByText("Arroz"), null);
  });

  test("busca sem resultado diz que nada bate com o nome", async () => {
    banco = await bancoComLogin();
    await catalogoPadrao(banco.db);
    montar();
    await screen.findByText("3 produtos no catálogo");

    fireEvent.change(screen.getByLabelText("Buscar produto"), { target: { value: "xyz" } });

    assert.ok(screen.getByText("Nenhum produto com esse nome."));
  });

  test("cada linha mostra a ultima compra e quantas vezes foi comprado", async () => {
    banco = await bancoComLogin();
    await catalogoPadrao(banco.db);
    montar();

    await screen.findByText("Arroz");
    assert.match(screen.getByText(/· 2×/).textContent ?? "", /Última/);
    assert.equal(screen.getAllByText("Nunca comprado").length, 2);
  });

  test("expandir um produto mostra o nome editavel e as estatisticas", async () => {
    banco = await bancoComLogin();
    await catalogoPadrao(banco.db);
    montar();

    const linha = (await screen.findByText("Arroz")).closest("button") as HTMLButtonElement;
    assert.equal(linha.getAttribute("aria-expanded"), "false");

    fireEvent.click(linha);

    assert.equal(linha.getAttribute("aria-expanded"), "true");
    assert.equal((screen.getByLabelText("Nome") as HTMLInputElement).value, "Arroz");
    assert.ok(screen.getByText("Vezes"));
    assert.ok(screen.getByText("Preço médio"));
    assert.ok(screen.getByText("Intervalo"));
  });

  test("tocar de novo na linha aberta a fecha", async () => {
    banco = await bancoComLogin();
    await catalogoPadrao(banco.db);
    montar();

    const linha = (await screen.findByText("Arroz")).closest("button") as HTMLButtonElement;
    fireEvent.click(linha);
    fireEvent.click(linha);

    assert.equal(linha.getAttribute("aria-expanded"), "false");
    assert.equal(screen.queryByLabelText("Nome"), null);
  });

  test("trocar o nome e sair do campo salva o novo nome", async () => {
    banco = await bancoComLogin();
    await catalogoPadrao(banco.db);
    montar();

    fireEvent.click((await screen.findByText("Cafe moido")).closest("button") as HTMLButtonElement);
    const nome = screen.getByLabelText("Nome");
    fireEvent.change(nome, { target: { value: "Café moído" } });
    fireEvent.blur(nome);

    await screen.findByText("Café moído");
    assert.equal(screen.queryByText("Cafe moido"), null);
  });

  test("nome vazio ou igual ao atual nao salva nada", async () => {
    banco = await bancoComLogin();
    await catalogoPadrao(banco.db);
    montar();

    fireEvent.click((await screen.findByText("Cafe moido")).closest("button") as HTMLButtonElement);
    const nome = screen.getByLabelText("Nome");
    fireEvent.change(nome, { target: { value: "   " } });
    fireEvent.blur(nome);
    fireEvent.change(nome, { target: { value: "Cafe moido" } });
    fireEvent.blur(nome);

    const { rows } = await banco.db.query<{ name: string }>(
      `select name from products where id = $1`,
      [CAFE],
    );
    assert.equal(rows[0].name, "Cafe moido");
  });

  test("ligar 'Compramos sempre' torna o produto recorrente e mostra os dias", async () => {
    banco = await bancoComLogin();
    await catalogoPadrao(banco.db);
    montar();

    fireEvent.click((await screen.findByText("Leite integral")).closest("button") as HTMLButtonElement);
    fireEvent.click(screen.getByRole("switch", { name: "Compramos sempre" }));

    // Sem historico de intervalo, a sugestao padrao sao 30 dias.
    const dias = (await screen.findByLabelText("Lembrar a cada quantos dias")) as HTMLInputElement;
    assert.equal(dias.value, "30");
    await esperarLinha(
      banco.db,
      `select is_recurring, recurrence_days from products where id = $1`,
      [LEITE],
      { is_recurring: true, recurrence_days: 30 },
    );
  });

  test("desligar o recorrente de um produto mantem a periodicidade guardada", async () => {
    banco = await bancoComLogin();
    await catalogoPadrao(banco.db);
    montar();

    fireEvent.click((await screen.findByText("Arroz")).closest("button") as HTMLButtonElement);
    fireEvent.click(screen.getByRole("switch", { name: "Compramos sempre" }));

    await esperarLinha(
      banco.db,
      `select is_recurring, recurrence_days from products where id = $1`,
      [ARROZ],
      { is_recurring: false, recurrence_days: 7 },
    );
  });

  test("mudar os dias de um recorrente salva a nova periodicidade", async () => {
    banco = await bancoComLogin();
    await catalogoPadrao(banco.db);
    montar();

    fireEvent.click((await screen.findByText("Arroz")).closest("button") as HTMLButtonElement);
    const dias = screen.getByLabelText("Lembrar a cada quantos dias") as HTMLInputElement;
    assert.equal(dias.value, "7");

    fireEvent.change(dias, { target: { value: "14" } });
    fireEvent.blur(dias);

    await esperarLinha(
      banco.db,
      `select recurrence_days from products where id = $1`,
      [ARROZ],
      { recurrence_days: 14 },
    );
  });

  test("dias zerados ou iguais ao atual nao salvam", async () => {
    banco = await bancoComLogin();
    await catalogoPadrao(banco.db);
    montar();

    fireEvent.click((await screen.findByText("Arroz")).closest("button") as HTMLButtonElement);
    const dias = screen.getByLabelText("Lembrar a cada quantos dias");
    fireEvent.change(dias, { target: { value: "0" } });
    fireEvent.blur(dias);
    fireEvent.change(dias, { target: { value: "7" } });
    fireEvent.blur(dias);

    const { rows } = await banco.db.query<{ recurrence_days: number }>(
      `select recurrence_days from products where id = $1`,
      [ARROZ],
    );
    assert.equal(rows[0].recurrence_days, 7);
  });

  test("adicionar a lista marca o produto como 'Já está na lista'", async () => {
    banco = await bancoComLogin();
    await catalogoPadrao(banco.db);
    montar();

    fireEvent.click((await screen.findByText("Cafe moido")).closest("button") as HTMLButtonElement);
    fireEvent.click(screen.getByRole("button", { name: "Adicionar à lista" }));

    await screen.findByRole("button", { name: "Já está na lista" });
    assert.ok(screen.getByText(/· na lista/));
  });

  test("excluir pede confirmacao; cancelar mantem o produto", async () => {
    banco = await bancoComLogin();
    await catalogoPadrao(banco.db);
    montar();

    window.confirm = () => false;
    fireEvent.click((await screen.findByText("Cafe moido")).closest("button") as HTMLButtonElement);
    fireEvent.click(screen.getByRole("button", { name: "Excluir Cafe moido" }));

    const { rows } = await banco.db.query<{ n: number }>(
      `select count(*)::int as n from products where id = $1`,
      [CAFE],
    );
    assert.equal(rows[0].n, 1);
  });

  test("excluir com confirmacao tira o produto do catalogo", async () => {
    banco = await bancoComLogin();
    await catalogoPadrao(banco.db);
    montar();

    window.confirm = () => true;
    fireEvent.click((await screen.findByText("Cafe moido")).closest("button") as HTMLButtonElement);
    fireEvent.click(screen.getByRole("button", { name: "Excluir Cafe moido" }));

    await screen.findByText("2 produtos no catálogo");
    assert.equal(screen.queryByText("Cafe moido"), null);
  });
});

/**
 * Espera a linha do banco ter o valor esperado. A tela so reflete a gravacao
 * depois de um refresh, entao olhar o banco diz quando a acao terminou de fato.
 */
async function esperarLinha(
  db: Banco["db"],
  sql: string,
  params: unknown[],
  esperado: Record<string, unknown>,
): Promise<void> {
  await waitFor(async () => {
    const { rows } = await db.query<Record<string, unknown>>(sql, params);
    assert.deepEqual(rows[0], esperado);
  });
}
