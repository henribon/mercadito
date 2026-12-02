import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { PGlite } from "@electric-sql/pglite";
import { setRequestHeaders } from "./support/stubs/next-headers.ts";

import { createTestDatabase, routePoolTo } from "./support/db.ts";
import { installFakeSmtp, resetMailer, SMTP_ENV, sentMail } from "./support/mailer.ts";
import {
  ESPOSA,
  ESPOSA_EMAIL,
  ESTRANHO,
  ESTRANHO_EMAIL,
  HENRI,
  HENRI_EMAIL,
  HOUSE,
  OUTRA_CASA,
  seedHouseholds,
  seedUsers,
  setPassword,
  signInWithPassword,
} from "./support/fixtures.ts";
import {
  addItemByName,
  addProductToList,
  anyHouseholdExists,
  createHousehold,
  deleteProduct,
  getAccountSettings,
  getAliases,
  getPurchase,
  getReportSettings,
  getSpendInsights,
  importPurchase,
  joinHousehold,
  listPurchases,
  loadSnapshot,
  markBought,
  removeListItem,
  sendReportNow,
  setReportEnabled,
  updateDisplayName,
  updateProduct,
  updateReportEmail,
} from "../src/lib/actions.ts";
import { parseNfceHtml } from "../src/lib/nfce/parse.ts";
import { normalizeName } from "../src/lib/normalize.ts";
import { monthWindow } from "../src/lib/data.ts";
import { SCHEMA_OUTDATED_MESSAGE } from "../src/lib/db.ts";

/**
 * A camada de dados que a tela usa. Cada acao resolve a casa pela sessao e
 * filtra por ela: uma acao nunca pode mexer nos dados de outra casa, mesmo
 * que o id venha de fora. Os testes checam isso junto com o caminho feliz.
 */

Object.assign(process.env, SMTP_ENV);

const here = dirname(fileURLToPath(import.meta.url));
const HTML_NOTA = readFileSync(join(here, "fixtures", "nfce-sp.html"), "utf8");

// Ids fixos para as asserções. Os de produto e compra precisam ser UUID.
const ARROZ = "aaaaaaaa-0000-0000-0000-000000000001";
const LEITE = "aaaaaaaa-0000-0000-0000-000000000002";
const ALHEIO = "bbbbbbbb-0000-0000-0000-000000000001";
const COMPRA_A = "cccccccc-0000-0000-0000-0000000000a1";
const COMPRA_ALHEIA = "cccccccc-0000-0000-0000-0000000000b1";
const ITEM_PENDENTE = "dddddddd-0000-0000-0000-000000000001";
const ITEM_ALHEIO = "dddddddd-0000-0000-0000-000000000002";

let db: PGlite;
let restore: () => void;
let uninstallSmtp: () => void;
let cookieHenri: string;
let cookieEsposa: string;
let cookieEstranho: string;

before(async () => {
  db = await createTestDatabase();
  restore = routePoolTo(db);
  uninstallSmtp = installFakeSmtp();

  await seedUsers(db);
  await seedHouseholds(db);
  await setPassword(db, HENRI);
  await setPassword(db, ESPOSA);
  await setPassword(db, ESTRANHO);

  await db.exec(`
    insert into products (id, household_id, name, norm_name, unit, is_recurring, recurrence_days) values
      ('${ARROZ}', '${HOUSE}', 'Arroz', 'ARROZ', 'UN', true, 30),
      ('${LEITE}', '${HOUSE}', 'Leite integral', 'INTEGRAL LEITE', 'UN', false, null),
      ('${ALHEIO}', '${OUTRA_CASA}', 'Cafe', 'CAFE', 'UN', false, null);

    insert into purchases (id, household_id, store_name, access_key, total_amount, paid_amount, purchased_at, created_by) values
      ('${COMPRA_A}', '${HOUSE}', 'Mercado Um', 'CHAVE-A', 50, 48, '2026-10-10T15:00:00Z', '${HENRI}'),
      ('${COMPRA_ALHEIA}', '${OUTRA_CASA}', 'Mercado Alheio', 'CHAVE-B', 9, 9, '2026-10-10T15:00:00Z', '${ESTRANHO}');

    insert into purchase_items (purchase_id, household_id, product_id, raw_description, quantity, unit, unit_price, total_price, position) values
      ('${COMPRA_A}', '${HOUSE}', '${ARROZ}', 'ARROZ TIO JOAO 5KG', 2, 'UN', 20, 40, 0),
      ('${COMPRA_A}', '${HOUSE}', '${LEITE}', 'LEITE INTEG 1L', 2, 'UN', 5, 10, 1);

    insert into list_items (id, household_id, product_id, quantity, status, added_by) values
      ('${ITEM_PENDENTE}', '${HOUSE}', '${ARROZ}', 1, 'pending', '${HENRI}'),
      ('${ITEM_ALHEIO}', '${OUTRA_CASA}', '${ALHEIO}', 1, 'pending', '${ESTRANHO}');
  `);

  cookieHenri = await signInWithPassword(HENRI_EMAIL);
  cookieEsposa = await signInWithPassword(ESPOSA_EMAIL);
  cookieEstranho = await signInWithPassword("estranho@example.com");
});

after(() => {
  uninstallSmtp();
  restore();
});

beforeEach(() => {
  resetMailer();
  setRequestHeaders({ cookie: cookieHenri });
});

/** Para os testes que precisam de uma conta sem casa. */
async function usuarioSemCasa(): Promise<string> {
  await db.exec(`insert into "user" (id, name, email) values ('user-solo', 'Solo', 'solo@example.com') on conflict do nothing`);
  await setPassword(db, "user-solo");
  return signInWithPassword("solo@example.com");
}

async function faltaErro(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (cause) {
    return cause as Error;
  }
  throw new Error("esperava um erro");
}

/* -------------------------------------------------------------------------- */

describe("sem sessao", () => {
  test("carga da tela devolve tudo vazio e sem usuario", async () => {
    setRequestHeaders({});
    const snapshot = await loadSnapshot();

    assert.deepEqual(snapshot, { user: null, household: null, products: [], pending: [] });
  });

  test("acoes que pedem casa explodem com a mensagem certa", async () => {
    setRequestHeaders({});
    const erro = await faltaErro(listPurchases());
    assert.equal(erro.message, "Você ainda não faz parte de uma casa.");
  });

  test("anyHouseholdExists exige usuario logado", async () => {
    setRequestHeaders({});
    const erro = await faltaErro(anyHouseholdExists());
    assert.equal(erro.message, "Não autenticado.");
  });
});

describe("carga da tela", () => {
  test("usuario sem casa recebe so o proprio usuario", async () => {
    setRequestHeaders({ cookie: await usuarioSemCasa() });
    const snapshot = await loadSnapshot();

    assert.equal(snapshot.user?.email, "solo@example.com");
    assert.equal(snapshot.household, null);
    assert.deepEqual(snapshot.products, []);
  });

  test("membro recebe a casa, os produtos com estatistica e a lista pendente", async () => {
    const snapshot = await loadSnapshot();

    assert.equal(snapshot.household?.id, HOUSE);
    const names = snapshot.products.map((product) => product.name);
    assert.deepEqual(names, ["Arroz", "Leite integral"]);

    const arroz = snapshot.products.find((product) => product.id === ARROZ);
    assert.equal(arroz?.stats?.purchase_count, 1);
    assert.equal(arroz?.stats?.last_unit_price, 20);

    const leite = snapshot.products.find((product) => product.id === LEITE);
    assert.equal(leite?.stats?.purchase_count, 1);

    const pendente = snapshot.pending.find((item) => item.id === ITEM_PENDENTE);
    assert.equal(pendente?.product?.name, "Arroz");
  });

  test("produto sem compras chega com stats nulas", async () => {
    await db.exec(`insert into products (id, household_id, name, norm_name, unit) values
      ('aaaaaaaa-0000-0000-0000-0000000000f0', '${HOUSE}', 'Sabao', 'SABAO', 'UN')`);

    const snapshot = await loadSnapshot();
    const sabao = snapshot.products.find((product) => product.name === "Sabao");
    // A view devolve a linha mesmo sem compra: as estatisticas vem zeradas.
    assert.equal(sabao?.stats?.purchase_count, 0);
    assert.equal(sabao?.stats?.last_purchased_at, null);
    await db.exec(`delete from products where id = 'aaaaaaaa-0000-0000-0000-0000000000f0'`);
  });

  test("item pendente cujo produto sumiu fica com product null", async () => {
    const orfao = "dddddddd-0000-0000-0000-0000000000f1";
    await db.exec(`
      insert into products (id, household_id, name, norm_name, unit) values
        ('aaaaaaaa-0000-0000-0000-0000000000f1', '${HOUSE}', 'Temporario', 'TEMPORARIO', 'UN');
      insert into list_items (id, household_id, product_id, quantity, status, added_by) values
        ('${orfao}', '${HOUSE}', 'aaaaaaaa-0000-0000-0000-0000000000f1', 1, 'pending', '${HENRI}');
    `);
    // Recria o caso: o item existe, mas o produto nao esta na lista de produtos.
    await db.exec(`update products set household_id = '${OUTRA_CASA}' where id = 'aaaaaaaa-0000-0000-0000-0000000000f1'`);

    const snapshot = await loadSnapshot();
    const item = snapshot.pending.find((row) => row.id === orfao);
    assert.equal(item?.product, null);

    await db.exec(`delete from list_items where id = '${orfao}'`);
    await db.exec(`delete from products where id = 'aaaaaaaa-0000-0000-0000-0000000000f1'`);
  });
});

describe("compras", () => {
  test("lista as compras da casa, mais recentes primeiro, sem as alheias", async () => {
    const purchases = await listPurchases();

    assert.equal(purchases.length, 1);
    assert.equal(purchases[0].id, COMPRA_A);
    assert.equal(purchases[0].item_count, 2);
  });

  test("getPurchase devolve a compra com os itens", async () => {
    const result = await getPurchase(COMPRA_A);

    assert.equal(result?.purchase.store_name, "Mercado Um");
    assert.equal(result?.items.length, 2);
  });

  test("compra de outra casa nao aparece, mesmo com o id certo", async () => {
    assert.equal(await getPurchase(COMPRA_ALHEIA), null);
  });

  test("getAliases devolve a traducao das descricoes ja conhecidas", async () => {
    await db.exec(`
      insert into product_aliases (household_id, product_id, raw_norm) values ('${HOUSE}', '${ARROZ}', 'ARROZ TIO JOAO 5KG');
    `);
    assert.deepEqual(await getAliases(), { "ARROZ TIO JOAO 5KG": ARROZ });
  });

  test("anyHouseholdExists e verdadeiro quando ja existe alguma casa", async () => {
    assert.equal(await anyHouseholdExists(), true);
  });
});

describe("casa", () => {
  test("criar casa para quem ja e membro devolve a casa atual, sem criar outra", async () => {
    const household = await createHousehold("Outra casa");
    assert.equal(household.id, HOUSE);
  });

  test("criar casa para quem nao tem usa o nome e o codigo de 6 letras/numeros", async () => {
    setRequestHeaders({ cookie: await usuarioSemCasa() });

    const household = await createHousehold("  Casa do Solo  ", "Solo");

    assert.equal(household.name, "Casa do Solo");
    assert.match(household.invite_code, /^[A-HJ-NP-Z2-9]{6}$/);
    const membro = await db.query<{ display_name: string }>(
      `select display_name from household_members where household_id = $1`,
      [household.id],
    );
    assert.equal(membro.rows[0].display_name, "Solo");
  });

  test("nome em branco vira 'Nossa casa' e nome de exibicao em branco vira null", async () => {
    await db.exec(`insert into "user" (id, name, email) values ('user-sem-nome', null, 'sem.nome@example.com')`);
    await setPassword(db, "user-sem-nome");
    setRequestHeaders({ cookie: await signInWithPassword("sem.nome@example.com") });

    const household = await createHousehold("   ", "   ");
    assert.equal(household.name, "Nossa casa");

    const membro = await db.query<{ display_name: string | null }>(
      `select display_name from household_members where household_id = $1 and user_id = 'user-sem-nome'`,
      [household.id],
    );
    assert.equal(membro.rows[0].display_name, null);
  });

  test("entrar com codigo valido, sem diferenciar caixa e espacos", async () => {
    setRequestHeaders({ cookie: await signInWithPassword(ESTRANHO_EMAIL) });

    // Estranho ja e membro de outra casa; entrar na nossa e uma adesao nova.
    const household = await joinHousehold("  abc123 ", "Estranho");
    assert.equal(household.id, HOUSE);

    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from household_members where household_id = $1 and user_id = $2`,
      [HOUSE, ESTRANHO],
    );
    assert.equal(rows[0].n, 1);
  });

  test("entrar com codigo que nao existe explode", async () => {
    const erro = await faltaErro(joinHousehold("NAOEXISTE"));
    assert.equal(erro.message, "Código de convite inválido.");
  });

  test("entrar de novo na mesma casa nao duplica o membro", async () => {
    await joinHousehold("ABC123", "Henri");
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from household_members where household_id = $1 and user_id = $2`,
      [HOUSE, HENRI],
    );
    assert.equal(rows[0].n, 1);
  });
});

describe("catalogo", () => {
  test("atualizar nome regrava o nome normalizado e ignora campos nao enviados", async () => {
    await updateProduct(LEITE, { name: "  Leite  Desnatado ", category: "Laticinios" });

    const { rows } = await db.query<{ name: string; norm_name: string; category: string; unit: string }>(
      `select name, norm_name, category, unit from products where id = $1`,
      [LEITE],
    );
    assert.equal(rows[0].name, "  Leite  Desnatado ");
    // A chave de busca ordena as palavras (ver normalize.ts).
    assert.equal(rows[0].norm_name, normalizeName("  Leite  Desnatado "));
    assert.equal(rows[0].norm_name, "DESNATADO LEITE");
    assert.equal(rows[0].category, "Laticinios");
    assert.equal(rows[0].unit, "UN");
  });

  test("atualizar recorrencia e unidade", async () => {
    await updateProduct(LEITE, { is_recurring: true, recurrence_days: 7, unit: "L" });

    const { rows } = await db.query<{ is_recurring: boolean; recurrence_days: number; unit: string }>(
      `select is_recurring, recurrence_days, unit from products where id = $1`,
      [LEITE],
    );
    assert.deepEqual(rows[0], { is_recurring: true, recurrence_days: 7, unit: "L" });
  });

  test("atualizar sem nenhum campo so mexe em updated_at", async () => {
    await updateProduct(LEITE, {});
    const { rows } = await db.query<{ name: string }>(`select name from products where id = $1`, [LEITE]);
    assert.equal(rows[0].name, "  Leite  Desnatado ");
  });

  test("nao altera produto de outra casa", async () => {
    await updateProduct(ALHEIO, { name: "Hackeado" });
    const { rows } = await db.query<{ name: string }>(`select name from products where id = $1`, [ALHEIO]);
    assert.equal(rows[0].name, "Cafe");
  });

  test("apagar produto remove so o da casa de quem pediu", async () => {
    await db.exec(`insert into products (id, household_id, name, norm_name, unit) values
      ('aaaaaaaa-0000-0000-0000-0000000000d1', '${HOUSE}', 'Descartavel', 'DESCARTAVEL', 'UN')`);

    await deleteProduct("aaaaaaaa-0000-0000-0000-0000000000d1");
    await deleteProduct(ALHEIO);

    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from products where id in ('aaaaaaaa-0000-0000-0000-0000000000d1', $1)`,
      [ALHEIO],
    );
    assert.equal(rows[0].n, 1, "o produto da outra casa continua ali");
  });
});

describe("lista de compras", () => {
  test("adicionar pelo nome cria o produto se nao existir", async () => {
    await addItemByName("  papel higienico  ", 2, " folha dupla ");

    const { rows } = await db.query<{ id: string; name: string; norm_name: string }>(
      `select id, name, norm_name from products where household_id = $1 and norm_name = $2`,
      [HOUSE, normalizeName("papel higienico")],
    );
    assert.equal(rows[0].name, "Papel higienico");

    const item = await db.query<{ quantity: number; note: string }>(
      `select quantity::float8 as quantity, note from list_items where product_id = $1 and status = 'pending'`,
      [rows[0].id],
    );
    assert.deepEqual(item.rows[0], { quantity: 2, note: "folha dupla" });
  });

  test("adicionar pelo nome de um produto que ja existe reaproveita o produto", async () => {
    await addItemByName("arroz");

    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from products where household_id = $1 and norm_name = 'ARROZ'`,
      [HOUSE],
    );
    assert.equal(rows[0].n, 1);
  });

  test("nome vazio nao cria nada e explode", async () => {
    const erro = await faltaErro(addItemByName("   "));
    assert.equal(erro.message, "Nome de produto vazio.");
  });

  test("o mesmo produto pendente nao entra duas vezes", async () => {
    await addItemByName("arroz");
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from list_items where household_id = $1 and product_id = $2 and status = 'pending'`,
      [HOUSE, ARROZ],
    );
    assert.equal(rows[0].n, 1);
  });

  test("adicionar produto existente pela id, e nao de outra casa", async () => {
    await addProductToList(LEITE, 3);
    await addProductToList(ALHEIO, 1);

    const { rows } = await db.query<{ product_id: string; quantity: number }>(
      `select product_id, quantity::float8 as quantity from list_items where household_id = $1 and product_id = $2 and status = 'pending'`,
      [HOUSE, LEITE],
    );
    assert.equal(rows[0].quantity, 3);

    const alheio = await db.query<{ n: number }>(
      `select count(*)::int as n from list_items where product_id = $1 and household_id = $2`,
      [ALHEIO, HOUSE],
    );
    assert.equal(alheio.rows[0].n, 0);
  });

  test("marcar como comprado tira o item da pendencia", async () => {
    await markBought(ITEM_PENDENTE);
    const { rows } = await db.query<{ status: string; bought_at: string | null }>(
      `select status, bought_at from list_items where id = $1`,
      [ITEM_PENDENTE],
    );
    assert.equal(rows[0].status, "bought");
    assert.ok(rows[0].bought_at);
  });

  test("remover item da lista, sem tocar em item de outra casa", async () => {
    await removeListItem(ITEM_ALHEIO);
    const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from list_items where id = $1`, [ITEM_ALHEIO]);
    assert.equal(rows[0].n, 1);

    await removeListItem(ITEM_PENDENTE);
    const removed = await db.query<{ n: number }>(`select count(*)::int as n from list_items where id = $1`, [ITEM_PENDENTE]);
    assert.equal(removed.rows[0].n, 0);
  });
});

describe("importacao de nota", () => {
  test("importa a nota, cria o que falta, liga o que existe e pula o que foi marcado", async () => {
    const receipt = parseNfceHtml(HTML_NOTA);
    assert.ok(receipt.items.length >= 3);

    const resolutions = receipt.items.map((_item, index) => {
      if (index === 0) return { action: "link" as const, productId: LEITE };
      if (index === 1) return { action: "create" as const, name: "Banana prata" };
      return { action: "skip" as const };
    });

    const result = await importPurchase(receipt, resolutions, "https://www.nfce.example/consulta");

    assert.equal(result.itemsSaved, 2);
    const compra = await db.query<{ source: string; source_url: string; access_key: string }>(
      `select source, source_url, access_key from purchases where id = $1`,
      [result.purchaseId],
    );
    assert.equal(compra.rows[0].source, "nfce");
    assert.equal(compra.rows[0].source_url, "https://www.nfce.example/consulta");
    assert.equal(compra.rows[0].access_key, receipt.accessKey);

    const aliases = await db.query<{ raw_norm: string }>(
      `select raw_norm from product_aliases where household_id = $1`,
      [HOUSE],
    );
    assert.ok(aliases.rows.length >= 2, "as descricoes importadas viram apelidos");
  });

  test("a mesma nota duas vezes e recusada", async () => {
    const receipt = parseNfceHtml(HTML_NOTA);
    const resolutions = receipt.items.map(() => ({ action: "skip" as const }));

    const erro = await faltaErro(importPurchase(receipt, resolutions, null));
    assert.equal(erro.message, "Essa nota já foi importada antes.");
  });

  test("item ligado a produto de outra casa e ignorado, nao vaza", async () => {
    const receipt = parseNfceHtml(HTML_NOTA);
    const resolutions = receipt.items.map((_item, index) =>
      index === 0 ? { action: "link" as const, productId: ALHEIO } : { action: "skip" as const },
    );
    receipt.accessKey = null;

    const result = await importPurchase(receipt, resolutions, null);
    assert.equal(result.itemsSaved, 0);
  });

  test("sem data na nota usa o instante de agora, e sem resolucao o item some", async () => {
    const receipt = parseNfceHtml(HTML_NOTA);
    receipt.accessKey = null;
    receipt.purchasedAt = null;

    const result = await importPurchase(receipt, [], null);
    assert.equal(result.itemsSaved, 0);
    assert.equal(result.listItemsCleared, 0);
  });

  test("produto criado pela nota herda a unidade que veio na nota", async () => {
    const receipt = parseNfceHtml(HTML_NOTA);
    receipt.accessKey = null;
    receipt.items[0].unit = "KG";

    const result = await importPurchase(receipt, [{ action: "create", name: "Biscoito" }], null);
    assert.equal(result.itemsSaved, 1);

    const { rows } = await db.query<{ unit: string }>(
      `select unit from products where household_id = $1 and norm_name = 'BISCOITO'`,
      [HOUSE],
    );
    assert.equal(rows[0].unit, "KG");
  });

  test("o que estava na lista e apareceu na nota sai da lista", async () => {
    // Leite entra pendente; a nota traz leite, entao o item deve sair da lista.
    await db.exec(`
      insert into list_items (id, household_id, product_id, quantity, status, added_by)
        values ('dddddddd-0000-0000-0000-0000000000a1', '${HOUSE}', '${LEITE}', 1, 'pending', '${HENRI}');
    `);

    const receipt = parseNfceHtml(HTML_NOTA);
    receipt.accessKey = null;
    const resolutions = receipt.items.map((_item, index) =>
      index === 0 ? { action: "link" as const, productId: LEITE } : { action: "skip" as const },
    );

    const result = await importPurchase(receipt, resolutions, null);
    assert.equal(result.listItemsCleared, 1);
  });
});

describe("resumo de gastos", () => {
  test("janela invalida e recusada com o nome do campo", async () => {
    const erro = await faltaErro(
      getSpendInsights({
        from: "nao-e-data",
        to: "2026-11-01T00:00:00Z",
        previousFrom: "2026-09-01T00:00:00Z",
        habitsFrom: "2025-11-01T00:00:00Z",
      }),
    );
    assert.match(erro.message, /início/);
  });

  test("cada um dos quatro campos de data valida o proprio nome", async () => {
    const base = monthWindow(new Date("2026-10-15T12:00:00Z"));
    const campos: [keyof typeof base, string][] = [
      ["to", "fim"],
      ["previousFrom", "mês anterior"],
      ["habitsFrom", "histórico"],
    ];
    for (const [field, label] of campos) {
      const erro = await faltaErro(getSpendInsights({ ...base, [field]: "lixo" }));
      assert.match(erro.message, new RegExp(label));
    }
  });

  test("resume o mes escolhido, com comparacao e rankings", async () => {
    const window = monthWindow(new Date(2026, 9, 15, 12));
    const insights = await getSpendInsights(window);

    assert.equal(insights.purchaseCount, 1);
    // O resumo soma o que foi pago (48), nao o total da nota (50).
    assert.equal(insights.total, 48);
    assert.equal(insights.previousTotal, null, "setembro nao tem compras");
    assert.equal(insights.stores[0].store_name, "Mercado Um");
    // Arroz foi comprado uma vez so: nao conta como recorrente.
    assert.ok(!insights.repeats.some((repeat) => repeat.product_id === ARROZ));
    assert.ok(Array.isArray(insights.cheaper));
    assert.ok(Array.isArray(insights.storeRanking));
  });

  test("comparacao com o mes anterior quando ele tem compra", async () => {
    await db.exec(`
      insert into purchases (id, household_id, store_name, access_key, total_amount, paid_amount, purchased_at, created_by)
        values ('cccccccc-0000-0000-0000-0000000000a9', '${HOUSE}', 'Mercado Setembro', 'CHAVE-SET', 30, 30, '2026-09-20T15:00:00Z', '${HENRI}');
    `);
    try {
      const insights = await getSpendInsights(monthWindow(new Date(2026, 9, 15, 12)));
      assert.equal(insights.previousTotal, 30);
    } finally {
      await db.exec(`delete from purchases where id = 'cccccccc-0000-0000-0000-0000000000a9'`);
    }
  });
});

describe("conta", () => {
  test("configuracoes trazem o e-mail de login, o nome e o relatorio ligado", async () => {
    const result = await getAccountSettings();

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.settings.loginEmail, HENRI_EMAIL);
    assert.equal(result.settings.displayName, "Henri");
    assert.equal(result.settings.reportEnabled, true);
    assert.equal(result.settings.reportEmail, null);
  });

  test("sem linha em household_members o nome cai para o da conta", async () => {
    setRequestHeaders({ cookie: cookieEstranho });
    const result = await getAccountSettings();
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.settings.displayName, "Estranho");
    setRequestHeaders({ cookie: cookieHenri });
  });

  test("trocar o nome grava e devolve as configuracoes novas", async () => {
    const result = await updateDisplayName("  Henrique  ");
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.settings.displayName, "Henrique");
  });

  test("nome grande demais e recusado sem gravar", async () => {
    const result = await updateDisplayName("x".repeat(200));
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.message, /caracteres|muito|60/i);
  });

  test("trocar o e-mail do relatorio grava o destino", async () => {
    const result = await updateReportEmail("casa.henri@exemplo.test");
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.settings.reportEmail, "casa.henri@exemplo.test");
  });

  test("e-mail invalido e recusado", async () => {
    const result = await updateReportEmail("isso-nao-e-email");
    assert.equal(result.ok, false);
  });

  test("usar o proprio e-mail de login volta a acompanhar o login", async () => {
    const result = await updateReportEmail(HENRI_EMAIL);
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.settings.reportEmail, null);
  });

  test("getReportSettings mostra para onde o relatorio vai", async () => {
    await updateReportEmail("destino@exemplo.test");
    assert.deepEqual(await getReportSettings(), {
      enabled: true,
      email: "destino@exemplo.test",
    });
    await updateReportEmail("");
    assert.deepEqual(await getReportSettings(), { enabled: true, email: HENRI_EMAIL });
  });

  test("desligar o relatorio vale so para quem pediu", async () => {
    await setReportEnabled(false);
    assert.equal((await getReportSettings()).enabled, false);

    setRequestHeaders({ cookie: cookieEsposa });
    assert.equal((await getReportSettings()).enabled, true);

    setRequestHeaders({ cookie: cookieHenri });
    await setReportEnabled(true);
    assert.equal((await getReportSettings()).enabled, true);
  });

  test("banco sem a coluna nova devolve a mensagem de atualizar o banco", async () => {
    await db.exec(`alter table household_members rename column report_email to report_email_guardada`);
    try {
      const result = await getAccountSettings();
      assert.deepEqual(result, { ok: false, message: SCHEMA_OUTDATED_MESSAGE });

      const updated = await updateDisplayName("Henri");
      assert.deepEqual(updated, { ok: false, message: SCHEMA_OUTDATED_MESSAGE });
    } finally {
      await db.exec(`alter table household_members rename column report_email_guardada to report_email`);
    }
  });

  test("erro que nao e de schema sobe para a tela", async () => {
    const original = db.query.bind(db);
    db.query = (async (sql: string, params?: unknown[]) => {
      if (String(sql).includes("select m.display_name")) throw new Error("falha generica");
      return original(sql, params);
    }) as typeof db.query;
    try {
      await assert.rejects(getAccountSettings(), { message: "falha generica" });
    } finally {
      db.query = original;
    }
  });
});

describe("envio sob demanda", () => {
  test("mes fora da faixa e recusado", async () => {
    const result = await sendReportNow({ year: 2026, month: 12, timeZone: "America/Sao_Paulo" });
    assert.deepEqual(result, { ok: false, message: "Mês inválido." });
  });

  test("ano absurdo tambem", async () => {
    const result = await sendReportNow({ year: 1999, month: 3, timeZone: "America/Sao_Paulo" });
    assert.equal(result.ok, false);
  });

  test("mes sem nenhuma compra nao manda nada", async () => {
    const result = await sendReportNow({ year: 2027, month: 4, timeZone: "America/Sao_Paulo" });
    assert.equal(result.ok, false);
    assert.equal(sentMail.length, 0);
  });

  test("manda o relatorio do mes para o destino de quem pediu", async () => {
    await updateReportEmail("pessoal@exemplo.test");
    try {
      const result = await sendReportNow({ year: 2026, month: 9, timeZone: "America/Sao_Paulo" });
      assert.deepEqual(result, { ok: true, email: "pessoal@exemplo.test" });
      assert.equal(sentMail.at(-1)?.to, "pessoal@exemplo.test");
    } finally {
      await updateReportEmail("");
    }
  });

  test("fuso invalido cai para o padrao sem recusar o pedido", async () => {
    const result = await sendReportNow({ year: 2026, month: 9, timeZone: "Marte/Olympus" });
    assert.equal(result.ok, true);
  });

  test("falha do SMTP vira mensagem amigavel, sem derrubar a tela", async () => {
    const { failNextSend } = await import("./support/mailer.ts");
    failNextSend(new Error("conexao recusada"));
    const result = await sendReportNow({ year: 2026, month: 9, timeZone: "America/Sao_Paulo" });
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.message, /Não consegui enviar/);
  });

  test("banco sem a coluna nova na consulta da conta vira mensagem de schema", async () => {
    await db.exec(`alter table household_members rename column report_email to report_email_guardada`);
    try {
      const result = await sendReportNow({ year: 2026, month: 9, timeZone: "America/Sao_Paulo" });
      assert.deepEqual(result, { ok: false, message: SCHEMA_OUTDATED_MESSAGE });
    } finally {
      await db.exec(`alter table household_members rename column report_email_guardada to report_email`);
    }
  });
});
