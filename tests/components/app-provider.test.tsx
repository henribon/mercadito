// A ordem importa: o PGlite fixa o endereco das extensoes quando e carregado.
// Se o `document` do jsdom ja existir nessa hora, ele procura as extensoes em
// https://mercadito.test/. Por isso o banco entra antes do navegador falso.
import { aguardarConsultas, createTestDatabase, routePoolTo } from "../support/db.ts";
import "../support/dom.ts";
import { test, describe, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { setRequestHeaders } from "../support/stubs/next-headers.ts";
import type { PGlite } from "@electric-sql/pglite";

import {
  HENRI,
  HENRI_EMAIL,
  HOUSE,
  seedHouseholds,
  seedUsers,
  setPassword,
  signInWithPassword,
} from "../support/fixtures.ts";
import { navigation } from "../support/stubs/next-navigation.tsx";
import { AppProvider, useApp } from "../../src/components/AppProvider.tsx";
import { AddItemForm } from "../../src/components/AddItemForm.tsx";

/**
 * O estado compartilhado do app (AppProvider) e a barra de "adicionar", que
 * depende dele. Roda contra o banco de teste de verdade: as acoes do servidor
 * executam no mesmo processo, so que sobre o PGlite.
 */

const ARROZ = "aaaaaaaa-0000-0000-0000-000000000001";
const LEITE = "aaaaaaaa-0000-0000-0000-000000000002";
const CAFE_OUTRA = "bbbbbbbb-0000-0000-0000-0000000000c1";

let db: PGlite;
let restore: () => void;
let cookieHenri: string;

before(async () => {
  db = await createTestDatabase();
  restore = routePoolTo(db);
  await seedUsers(db);
  await seedHouseholds(db);
  await setPassword(db, HENRI);
  await db.exec(`
    insert into products (id, household_id, name, norm_name, unit, is_recurring) values
      ('${ARROZ}', '${HOUSE}', 'Arroz', 'ARROZ', 'UN', false),
      ('${LEITE}', '${HOUSE}', 'Leite integral', 'INTEGRAL LEITE', 'UN', false);
    insert into purchases (id, household_id, store_name, access_key, total_amount, paid_amount, purchased_at, created_by)
      values ('cccccccc-0000-0000-0000-0000000000f1', '${HOUSE}', 'Mercado Um', 'CHAVE-APP', 20, 20, '2026-10-01T15:00:00Z', '${HENRI}');
    insert into purchase_items (purchase_id, household_id, product_id, raw_description, quantity, unit, unit_price, total_price, position)
      values ('cccccccc-0000-0000-0000-0000000000f1', '${HOUSE}', '${ARROZ}', 'ARROZ', 1, 'UN', 20, 20, 0);
  `);
  cookieHenri = await signInWithPassword(HENRI_EMAIL);
});

after(async () => {
  await aguardarConsultas();
  restore();
});

beforeEach(() => {
  setRequestHeaders({ cookie: cookieHenri });
  navigation.replace = () => {};
  navigation.pathname = "/";
});

afterEach(() => cleanup());

/** Mostra o estado do contexto em texto, para as asserções lerem da tela. */
function Estado() {
  const app = useApp();
  return (
    <div>
      <p data-testid="status">{app.loading ? "carregando" : "pronto"}</p>
      <p data-testid="erro">{app.error ?? ""}</p>
      <p data-testid="casa">{app.household?.name ?? "sem casa"}</p>
      <p data-testid="usuario">{app.user?.email ?? "sem usuario"}</p>
      <p data-testid="produtos">{app.products.map((p) => p.name).join(",")}</p>
      <p data-testid="pendentes">{app.pending.map((i) => i.product?.name ?? "?").join(",")}</p>
      <p data-testid="sugestoes">{app.suggestions.length}</p>
      <button type="button" onClick={() => void app.refresh()}>
        atualizar
      </button>
    </div>
  );
}

describe("estado do app", () => {
  test("carrega casa, usuario, produtos e sugestoes do banco", async () => {
    render(
      <AppProvider>
        <Estado />
      </AppProvider>,
    );

    await waitFor(() => assert.equal(screen.getByTestId("status").textContent, "pronto"));
    assert.equal(screen.getByTestId("casa").textContent, "Nossa casa");
    assert.equal(screen.getByTestId("usuario").textContent, HENRI_EMAIL);
    assert.equal(screen.getByTestId("produtos").textContent, "Arroz,Leite integral");
    assert.equal(screen.getByTestId("pendentes").textContent, "");
  });

  test("usuario sem casa aparece sem casa, sem erro", async () => {
    await db.exec(`insert into "user" (id, name, email) values ('user-sem-lista', null, 'sem.lista@example.com')`);
    await setPassword(db, "user-sem-lista");
    setRequestHeaders({ cookie: await signInWithPassword("sem.lista@example.com") });

    render(
      <AppProvider>
        <Estado />
      </AppProvider>,
    );

    await waitFor(() => assert.equal(screen.getByTestId("status").textContent, "pronto"));
    assert.equal(screen.getByTestId("casa").textContent, "sem casa");
    assert.equal(screen.getByTestId("usuario").textContent, "sem.lista@example.com");
    assert.equal(screen.getByTestId("erro").textContent, "");
    setRequestHeaders({ cookie: cookieHenri });
  });

  test("refresh busca o que mudou no banco (outro celular adicionou um item)", async () => {
    render(
      <AppProvider>
        <Estado />
      </AppProvider>,
    );
    await waitFor(() => assert.equal(screen.getByTestId("status").textContent, "pronto"));

    await db.query(
      `insert into list_items (household_id, product_id, quantity, added_by) values ($1, $2, 1, $3)`,
      [HOUSE, LEITE, HENRI],
    );
    fireEvent.click(screen.getByRole("button", { name: "atualizar" }));

    await waitFor(() => assert.equal(screen.getByTestId("pendentes").textContent, "Leite integral"));
    await db.query(`delete from list_items where product_id = $1`, [LEITE]);
  });

  test("falha ao carregar aparece como erro na tela", async () => {
    const original = db.query.bind(db);
    db.query = (async (sql: string, params?: unknown[]) => {
      if (String(sql).includes("from products p")) throw new Error("banco fora do ar");
      return original(sql, params);
    }) as typeof db.query;

    try {
      render(
        <AppProvider>
          <Estado />
        </AppProvider>,
      );

      await waitFor(() =>
        assert.equal(screen.getByTestId("erro").textContent, "banco fora do ar"),
      );
      assert.equal(screen.getByTestId("status").textContent, "pronto");
    } finally {
      db.query = original;
    }
  });

  test("erro sem mensagem usa a frase padrao", async () => {
    const original = db.query.bind(db);
    db.query = (async (sql: string, params?: unknown[]) => {
      if (String(sql).includes("from products p")) throw "nao-e-erro";
      return original(sql, params);
    }) as typeof db.query;

    try {
      render(
        <AppProvider>
          <Estado />
        </AppProvider>,
      );
      await waitFor(() =>
        assert.equal(screen.getByTestId("erro").textContent, "Falha ao carregar os dados."),
      );
    } finally {
      db.query = original;
    }
  });

  test("sessao que expirou no meio do uso manda para o login", async () => {
    const original = db.query.bind(db);
    db.query = (async (sql: string, params?: unknown[]) => {
      if (String(sql).includes("from products p")) throw new Error("Não autenticado.");
      return original(sql, params);
    }) as typeof db.query;

    let destino: string | null = null;
    navigation.replace = (href: unknown) => {
      destino = String(href);
    };

    try {
      render(
        <AppProvider>
          <Estado />
        </AppProvider>,
      );
      await waitFor(() => assert.equal(destino, "/login"));
      assert.equal(screen.getByTestId("erro").textContent, "");
    } finally {
      db.query = original;
    }
  });

  test("ao voltar para a aba, o app busca dados de novo", async () => {
    render(
      <AppProvider>
        <Estado />
      </AppProvider>,
    );
    await waitFor(() => assert.equal(screen.getByTestId("status").textContent, "pronto"));

    const extra = "eeeeeeee-0000-0000-0000-0000000000e1";
    await db.exec(`insert into products (id, household_id, name, norm_name, unit) values
      ('${extra}', '${HOUSE}', 'Cafe moido', 'CAFE MOIDO', 'UN')`);

    await act(async () => {
      // Eventos do proprio jsdom: o Event global do Node nao e aceito por ele.
      window.dispatchEvent(new window.Event("focus"));
    });

    await waitFor(() =>
      assert.match(screen.getByTestId("produtos").textContent ?? "", /Cafe moido/),
    );
    await db.exec(`delete from products where id = '${extra}'`);
  });

  test("ao esconder a aba o app para de buscar; ao mostrar de novo, busca", async () => {
    render(
      <AppProvider>
        <Estado />
      </AppProvider>,
    );
    await waitFor(() => assert.equal(screen.getByTestId("status").textContent, "pronto"));

    const visibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
    try {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      await act(async () => {
        document.dispatchEvent(new window.Event("visibilitychange"));
      });

      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
      await act(async () => {
        document.dispatchEvent(new window.Event("visibilitychange"));
      });
      assert.equal(screen.getByTestId("status").textContent, "pronto");
    } finally {
      if (visibility) Object.defineProperty(document, "visibilityState", visibility);
      else delete (document as unknown as Record<string, unknown>).visibilityState;
    }
  });

  test("usar o estado fora do provider e um erro claro", () => {
    const original = console.error;
    console.error = () => {};
    try {
      assert.throws(() => render(<Estado />), /precisa estar dentro de <AppProvider>/);
    } finally {
      console.error = original;
    }
  });
});

describe("barra de adicionar", () => {
  test("sugere produtos do catalogo que ainda nao estao na lista", async () => {
    render(
      <AppProvider>
        <AddItemForm />
      </AppProvider>,
    );
    await waitFor(() => assert.ok(screen.getByLabelText("Item para adicionar à lista")));

    fireEvent.change(screen.getByLabelText("Item para adicionar à lista"), {
      target: { value: "ar" },
    });

    const sugestao = await screen.findByRole("button", { name: /Arroz/ });
    assert.match(sugestao.textContent ?? "", /Última: hoje|Última: /);
    assert.match(sugestao.textContent ?? "", /R\$/);
  });

  test("texto de uma letra nao sugere nada", () => {
    render(
      <AppProvider>
        <AddItemForm />
      </AppProvider>,
    );

    fireEvent.change(screen.getByLabelText("Item para adicionar à lista"), {
      target: { value: "a" },
    });

    assert.equal(screen.queryByRole("list"), null);
  });

  test("produto que nunca foi comprado aparece como 'Nunca comprado'", async () => {
    await db.exec(`insert into products (id, household_id, name, norm_name, unit) values
      ('${CAFE_OUTRA}', '${HOUSE}', 'Cafe torrado', 'CAFE TORRADO', 'UN')`);
    try {
      render(
        <AppProvider>
          <AddItemForm />
        </AppProvider>,
      );
      fireEvent.change(screen.getByLabelText("Item para adicionar à lista"), {
        target: { value: "cafe torrado" },
      });

      const sugestao = await screen.findByRole("button", { name: /Cafe torrado/ });
      assert.match(sugestao.textContent ?? "", /Nunca comprado/);
    } finally {
      await db.exec(`delete from products where id = '${CAFE_OUTRA}'`);
    }
  });

  test("tocar numa sugestao adiciona o produto a lista e limpa o campo", async () => {
    render(
      <AppProvider>
        <Estado />
        <AddItemForm />
      </AppProvider>,
    );
    await waitFor(() => assert.equal(screen.getByTestId("status").textContent, "pronto"));

    const campo = screen.getByLabelText("Item para adicionar à lista") as HTMLInputElement;
    fireEvent.change(campo, { target: { value: "leite" } });
    fireEvent.click(await screen.findByRole("button", { name: /Leite integral/ }));

    await waitFor(() => assert.equal(screen.getByTestId("pendentes").textContent, "Leite integral"));
    assert.equal(campo.value, "");
    await db.query(`delete from list_items where product_id = $1`, [LEITE]);
  });

  test("enviar um nome que ja existe adiciona o produto existente, sem duplicar", async () => {
    render(
      <AppProvider>
        <Estado />
        <AddItemForm />
      </AppProvider>,
    );
    await waitFor(() => assert.equal(screen.getByTestId("status").textContent, "pronto"));

    const campo = screen.getByLabelText("Item para adicionar à lista");
    fireEvent.change(campo, { target: { value: "arroz" } });
    fireEvent.submit(campo.closest("form") as HTMLFormElement);

    await waitFor(() => assert.equal(screen.getByTestId("pendentes").textContent, "Arroz"));
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from products where household_id = $1 and norm_name = 'ARROZ'`,
      [HOUSE],
    );
    assert.equal(rows[0].n, 1);
    await db.query(`delete from list_items where household_id = $1`, [HOUSE]);
  });

  test("nome novo cria o produto e o coloca na lista", async () => {
    render(
      <AppProvider>
        <Estado />
        <AddItemForm />
      </AppProvider>,
    );
    await waitFor(() => assert.equal(screen.getByTestId("status").textContent, "pronto"));

    const campo = screen.getByLabelText("Item para adicionar à lista");
    fireEvent.change(campo, { target: { value: "Biscoito maria" } });
    fireEvent.submit(campo.closest("form") as HTMLFormElement);

    await waitFor(() =>
      assert.match(screen.getByTestId("pendentes").textContent ?? "", /Biscoito Maria|Biscoito maria/),
    );
    await db.query(`delete from list_items where household_id = $1`, [HOUSE]);
    await db.query(`delete from products where household_id = $1 and norm_name like 'BISCOITO%'`, [HOUSE]);
  });

  test("botao fica desligado enquanto o campo estiver vazio", () => {
    render(
      <AppProvider>
        <AddItemForm />
      </AppProvider>,
    );
    assert.equal(
      (screen.getByRole("button", { name: "Adicionar à lista" }) as HTMLButtonElement).disabled,
      true,
    );
  });

  test("erro ao adicionar aparece embaixo do campo", async () => {
    const original = db.query.bind(db);
    db.query = (async (sql: string, params?: unknown[]) => {
      if (String(sql).includes("insert into list_items")) throw new Error("lista cheia");
      return original(sql, params);
    }) as typeof db.query;

    try {
      render(
        <AppProvider>
          <AddItemForm />
        </AppProvider>,
      );
      const campo = screen.getByLabelText("Item para adicionar à lista");
      fireEvent.change(campo, { target: { value: "arroz" } });
      fireEvent.submit(campo.closest("form") as HTMLFormElement);

      assert.equal(await screen.findByText("lista cheia"), screen.getByText("lista cheia"));
    } finally {
      db.query = original;
    }
  });

  test("erro sem Error vira a frase padrao", async () => {
    const original = db.query.bind(db);
    db.query = (async (sql: string, params?: unknown[]) => {
      if (String(sql).includes("insert into list_items")) throw "estranho";
      return original(sql, params);
    }) as typeof db.query;

    try {
      render(
        <AppProvider>
          <AddItemForm />
        </AppProvider>,
      );
      fireEvent.change(screen.getByLabelText("Item para adicionar à lista"), {
        target: { value: "leite" },
      });
      fireEvent.click(await screen.findByRole("button", { name: /Leite integral/ }));

      assert.ok(await screen.findByText("Não consegui adicionar."));
    } finally {
      db.query = original;
    }
  });
});
