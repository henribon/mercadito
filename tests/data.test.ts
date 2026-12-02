import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  buildSuggestions,
  comparePrices,
  daysSinceLastPurchase,
  expectedInterval,
  monthWindow,
  rankStoresByPrice,
  suggestedRecurrenceDays,
} from "../src/lib/data.ts";
import type { ProductWithStats, StorePrice } from "../src/lib/types.ts";

/**
 * As regras de dominio que a lista e o resumo usam: quando um produto deve ser
 * recomprado, e onde cada mercado sai mais barato. Puras, sem banco.
 */

const DAY = 86_400_000;
const agora = new Date("2026-10-20T12:00:00Z");

function produto(overrides: Partial<ProductWithStats> & { daysAgo?: number } = {}): ProductWithStats {
  const { daysAgo, ...rest } = overrides;
  const last =
    daysAgo === undefined ? null : new Date(agora.getTime() - daysAgo * DAY).toISOString();

  return {
    id: "p1",
    household_id: "h1",
    name: "Arroz",
    norm_name: "ARROZ",
    unit: "UN",
    category: null,
    is_recurring: true,
    recurrence_days: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    stats: last
      ? {
          product_id: "p1",
          household_id: "h1",
          last_purchased_at: last,
          first_purchased_at: last,
          purchase_count: 3,
          avg_unit_price: 20,
          last_unit_price: 21,
          avg_interval_days: 30,
        }
      : null,
    ...rest,
  } as ProductWithStats;
}

describe("intervalo de recompra", () => {
  test("a periodicidade definida pela pessoa vence a media do historico", () => {
    const p = produto({ recurrence_days: 14 });
    assert.equal(expectedInterval(p), 14);
  });

  test("sem periodicidade definida usa a media dos intervalos entre compras", () => {
    assert.equal(expectedInterval(produto({ daysAgo: 5 })), 30);
  });

  test("sem nada para basear, nao ha intervalo", () => {
    assert.equal(expectedInterval(produto({ stats: null })), null);
  });

  test("periodicidade zero ou negativa e ignorada em favor do historico", () => {
    assert.equal(expectedInterval(produto({ recurrence_days: 0, daysAgo: 5 })), 30);
    assert.equal(expectedInterval(produto({ recurrence_days: -5, daysAgo: 5 })), 30);
  });

  test("media de intervalo zero nao serve de base", () => {
    const p = produto({ recurrence_days: null });
    p.stats = { ...p.stats!, avg_interval_days: 0 };
    assert.equal(expectedInterval(p), null);
  });

  test("sugestao ao marcar como recorrente: a media arredondada, minimo 1", () => {
    assert.equal(suggestedRecurrenceDays(produto({ stats: null })), 30);
    assert.equal(suggestedRecurrenceDays(produto()), 30);

    const quase = produto();
    quase.stats = { ...quase.stats!, avg_interval_days: 6.4 };
    assert.equal(suggestedRecurrenceDays(quase), 6);

    const diario = produto();
    diario.stats = { ...diario.stats!, avg_interval_days: 0.2 };
    assert.equal(suggestedRecurrenceDays(diario), 1);

    const sem = produto();
    sem.stats = { ...sem.stats!, avg_interval_days: 0 };
    assert.equal(suggestedRecurrenceDays(sem), 30);
  });
});

describe("dias desde a ultima compra", () => {
  test("conta dias inteiros a partir da ultima compra", () => {
    const real = Date.now;
    Date.now = () => agora.getTime();
    try {
      assert.equal(daysSinceLastPurchase(produto({ daysAgo: 12 })), 12);
      assert.equal(daysSinceLastPurchase(produto({ daysAgo: 0 })), 0);
    } finally {
      Date.now = real;
    }
  });

  test("produto que nunca foi comprado nao tem contagem", () => {
    assert.equal(daysSinceLastPurchase(produto({ stats: null })), null);
  });
});

describe("sugestoes da lista", () => {
  const ITENS = (...list: ProductWithStats[]) => list;

  test("produto recorrente atrasado aparece como 'overdue'", () => {
    const real = Date.now;
    Date.now = () => agora.getTime();
    try {
      const atrasado = produto({ id: "a", daysAgo: 45 });
      const [sugestao] = buildSuggestions(ITENS(atrasado), new Set());

      assert.equal(sugestao.reason, "overdue");
      assert.equal(sugestao.daysSince, 45);
      assert.equal(sugestao.intervalDays, 30);
    } finally {
      Date.now = real;
    }
  });

  test("a partir de 80% do intervalo aparece como 'due-soon'", () => {
    const real = Date.now;
    Date.now = () => agora.getTime();
    try {
      // 24 de 30 dias = exatamente 80%.
      const [sugestao] = buildSuggestions(ITENS(produto({ id: "b", daysAgo: 24 })), new Set());
      assert.equal(sugestao.reason, "due-soon");
    } finally {
      Date.now = real;
    }
  });

  test("antes de 80% do intervalo nao sugere nada", () => {
    const real = Date.now;
    Date.now = () => agora.getTime();
    try {
      assert.deepEqual(buildSuggestions(ITENS(produto({ daysAgo: 23 })), new Set()), []);
    } finally {
      Date.now = real;
    }
  });

  test("quem nao e recorrente nunca e sugerido", () => {
    const real = Date.now;
    Date.now = () => agora.getTime();
    try {
      assert.deepEqual(
        buildSuggestions(ITENS(produto({ is_recurring: false, daysAgo: 90 })), new Set()),
        [],
      );
    } finally {
      Date.now = real;
    }
  });

  test("quem ja esta na lista de compras nao aparece de novo", () => {
    const real = Date.now;
    Date.now = () => agora.getTime();
    try {
      assert.deepEqual(
        buildSuggestions(ITENS(produto({ id: "na-lista", daysAgo: 90 })), new Set(["na-lista"])),
        [],
      );
    } finally {
      Date.now = real;
    }
  });

  test("produto sem intervalo ou sem compra e deixado de fora", () => {
    const real = Date.now;
    Date.now = () => agora.getTime();
    try {
      assert.deepEqual(buildSuggestions(ITENS(produto({ stats: null })), new Set()), []);
      const semMedia = produto({ daysAgo: 90, recurrence_days: null });
      semMedia.stats = { ...semMedia.stats!, avg_interval_days: null };
      assert.deepEqual(buildSuggestions(ITENS(semMedia), new Set()), []);
    } finally {
      Date.now = real;
    }
  });

  test("o mais atrasado (em proporcao do intervalo) vem primeiro", () => {
    const real = Date.now;
    Date.now = () => agora.getTime();
    try {
      const pouco = produto({ id: "pouco", daysAgo: 31 });
      const muito = produto({ id: "muito", daysAgo: 90 });
      const meio = produto({ id: "meio", daysAgo: 25 });

      const ordem = buildSuggestions(ITENS(pouco, meio, muito), new Set()).map((s) => s.product.id);
      // 90/30 = 3x, 31/30 = 1,03x, 25/30 = 0,83x do intervalo.
      assert.deepEqual(ordem, ["muito", "pouco", "meio"]);
    } finally {
      Date.now = real;
    }
  });
});

describe("janela de meses do resumo", () => {
  test("o mes escolhido vai do primeiro instante ao primeiro do mes seguinte", () => {
    const janela = monthWindow(new Date(2026, 9, 15, 12));

    assert.equal(janela.from, new Date(2026, 9, 1).toISOString());
    assert.equal(janela.to, new Date(2026, 10, 1).toISOString());
    assert.equal(janela.previousFrom, new Date(2026, 8, 1).toISOString());
  });

  test("o historico recua o numero de meses pedido (12 por padrao)", () => {
    const padrao = monthWindow(new Date(2026, 9, 15));
    assert.equal(padrao.habitsFrom, new Date(2025, 9, 1).toISOString());

    const curto = monthWindow(new Date(2026, 9, 15), 3);
    assert.equal(curto.habitsFrom, new Date(2026, 6, 1).toISOString());
  });

  test("janeiro recua para dezembro do ano anterior", () => {
    const janela = monthWindow(new Date(2026, 0, 10));
    assert.equal(janela.previousFrom, new Date(2025, 11, 1).toISOString());
  });
});

/* -------------------------------------------------------------------------- */

const PRECO = (
  product_id: string,
  store_key: string,
  store_name: string,
  avg_unit_price: number,
): StorePrice => ({
  product_id,
  product_name: `Produto ${product_id}`,
  store_key,
  store_name,
  avg_unit_price,
  purchase_count: 2,
});

describe("comparacao de precos entre mercados", () => {
  test("um produto so comprado num mercado nao e comparado", () => {
    assert.deepEqual(comparePrices([PRECO("a", "1", "Um", 10)]), []);
  });

  test("aponta o mercado mais barato e a diferenca em relacao ao mais caro", () => {
    const [comparacao] = comparePrices([
      PRECO("a", "1", "Barato", 10),
      PRECO("a", "2", "Caro", 12.5),
    ]);

    assert.equal(comparacao.productId, "a");
    assert.equal(comparacao.cheapestStore, "Barato");
    assert.equal(comparacao.cheapestPrice, 10);
    assert.equal(comparacao.priciestStore, "Caro");
    assert.equal(comparacao.priciestPrice, 12.5);
    assert.equal(comparacao.difference, 0.25);
  });

  test("precos iguais nao elegem ninguem", () => {
    assert.deepEqual(
      comparePrices([PRECO("a", "1", "Um", 9), PRECO("a", "2", "Dois", 9)]),
      [],
    );
  });

  test("preco zerado ou negativo fica fora da comparacao", () => {
    assert.deepEqual(
      comparePrices([PRECO("a", "1", "Um", 0), PRECO("a", "2", "Dois", 9)]),
      [],
    );
  });

  test("ordena do maior desperdicio para o menor", () => {
    const comparacoes = comparePrices([
      PRECO("pequeno", "1", "Um", 10),
      PRECO("pequeno", "2", "Dois", 11),
      PRECO("grande", "1", "Um", 10),
      PRECO("grande", "2", "Dois", 30),
    ]);

    assert.deepEqual(
      comparacoes.map((c) => c.productId),
      ["grande", "pequeno"],
    );
  });
});

describe("placar dos mercados", () => {
  test("conta vitorias e comparacoes por mercado", () => {
    const placar = rankStoresByPrice([
      PRECO("a", "1", "Um", 10),
      PRECO("a", "2", "Dois", 12),
      PRECO("b", "1", "Um", 8),
      PRECO("b", "2", "Dois", 7),
    ]);

    const um = placar.find((s) => s.storeKey === "1");
    const dois = placar.find((s) => s.storeKey === "2");
    assert.deepEqual(um, { storeKey: "1", storeName: "Um", wins: 1, compared: 2 });
    assert.deepEqual(dois, { storeKey: "2", storeName: "Dois", wins: 1, compared: 2 });
  });

  test("empate conta vitoria para os dois", () => {
    const placar = rankStoresByPrice([
      PRECO("a", "1", "Um", 10),
      PRECO("a", "2", "Dois", 10),
    ]);

    assert.ok(placar.every((score) => score.wins === 1));
  });

  test("quem ganha mais aparece primeiro; empate de vitoria vai para quem foi comparado mais", () => {
    const placar = rankStoresByPrice([
      PRECO("a", "1", "Um", 5),
      PRECO("a", "2", "Dois", 9),
      PRECO("b", "1", "Um", 5),
      PRECO("b", "2", "Dois", 9),
      PRECO("c", "1", "Um", 5),
      PRECO("c", "3", "Tres", 9),
    ]);

    assert.equal(placar[0].storeKey, "1");
    assert.equal(placar[0].wins, 3);
  });

  test("sem produto em comum entre mercados, o placar fica vazio", () => {
    assert.deepEqual(
      rankStoresByPrice([PRECO("a", "1", "Um", 5), PRECO("b", "2", "Dois", 9)]),
      [],
    );
  });
});
