// A ordem importa: o PGlite fixa o endereco das extensoes quando e carregado.
// Se o `document` do jsdom ja existir nessa hora, ele procura as extensoes em
// https://mercadito.test/. Por isso o banco entra antes do navegador falso.
import { aguardarConsultas, createTestDatabase, routePoolTo } from "../support/db.ts";
import "../support/dom.ts";
import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { setRequestHeaders } from "../support/stubs/next-headers.ts";
import type { PGlite } from "@electric-sql/pglite";

import {
  ESTRANHO,
  ESTRANHO_EMAIL,
  HENRI,
  HENRI_EMAIL,
  HOUSE,
  seedHouseholds,
  seedUsers,
  setPassword,
  signInWithPassword,
} from "../support/fixtures.ts";
import { AppProvider } from "../../src/components/AppProvider.tsx";
import { Onboarding } from "../../src/components/Onboarding.tsx";
import { PENDING_CODE_KEY } from "../../src/lib/auth-shared.ts";

/**
 * A tela que aparece quando a pessoa ainda nao tem casa. Roda contra o banco de
 * teste: criar e entrar sao as acoes reais do servidor.
 */

let db: PGlite;
let restore: (() => void) | null = null;

/** Banco novo por teste, com usuarios e (opcionalmente) as casas de exemplo. */
async function preparar(usuario: string, email: string, { casas }: { casas: boolean }) {
  db = await createTestDatabase();
  restore = routePoolTo(db);
  await seedUsers(db);
  if (casas) await seedHouseholds(db);
  await setPassword(db, usuario);
  setRequestHeaders({ cookie: await signInWithPassword(email) });
}

function montar() {
  return render(
    <AppProvider>
      <Onboarding />
    </AppProvider>,
  );
}

async function casasDoUsuario(userId: string): Promise<{ household_id: string; name: string; display_name: string | null }[]> {
  const { rows } = await db.query<{ household_id: string; name: string; display_name: string | null }>(
    `select m.household_id, h.name, m.display_name
       from household_members m
       join households h on h.id = m.household_id
      where m.user_id = $1`,
    [userId],
  );
  return rows;
}

afterEach(async () => {
  cleanup();
  sessionStorage.clear();
  await aguardarConsultas();
  restore?.();
  restore = null;
  await db?.close();
});

describe("onboarding sem nenhuma casa no banco", () => {
  test("oferece criar a casa, com o nome sugerido", async () => {
    await preparar(HENRI, HENRI_EMAIL, { casas: false });
    montar();

    await screen.findByText("Crie a casa onde a lista de vocês vai ficar.");
    assert.equal((screen.getByLabelText("Nome da casa") as HTMLInputElement).value, "Nossa casa");
    assert.ok(screen.getByRole("button", { name: "Criar casa" }));
  });

  test("criar a casa grava a casa e a pessoa como membro, com o nome dela", async () => {
    await preparar(HENRI, HENRI_EMAIL, { casas: false });
    montar();
    await screen.findByText("Crie a casa onde a lista de vocês vai ficar.");

    fireEvent.change(screen.getByLabelText("Nome da casa"), {
      target: { value: "  Casa da praia " },
    });
    fireEvent.change(screen.getByLabelText("Como você aparece na lista"), {
      target: { value: "Henri" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Criar casa" }));

    await waitFor(async () => {
      const casas = await casasDoUsuario(HENRI);
      assert.equal(casas.length, 1);
      assert.equal(casas[0].name, "Casa da praia");
      assert.equal(casas[0].display_name, "Henri");
    });
  });

  test("sem nome de exibicao, usa a parte do e-mail antes do @", async () => {
    await preparar(HENRI, HENRI_EMAIL, { casas: false });
    montar();
    await screen.findByText("Crie a casa onde a lista de vocês vai ficar.");
    // O placeholder so vira o e-mail quando o AppProvider ja carregou o usuario.
    await waitFor(() =>
      assert.equal(
        screen.getByLabelText("Como você aparece na lista").getAttribute("placeholder"),
        "henri.bonrec",
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Criar casa" }));

    await waitFor(async () => {
      const casas = await casasDoUsuario(HENRI);
      assert.equal(casas[0]?.display_name, "henri.bonrec");
    });
  });

  test("codigo guardado e ignorado quando ainda nao existe casa", async () => {
    await preparar(HENRI, HENRI_EMAIL, { casas: false });
    sessionStorage.setItem(PENDING_CODE_KEY, "ABC123");
    montar();

    await screen.findByText("Crie a casa onde a lista de vocês vai ficar.");
    assert.equal(sessionStorage.getItem(PENDING_CODE_KEY), "ABC123");
    assert.deepEqual(await casasDoUsuario(HENRI), []);
  });
});

describe("onboarding com casas ja existentes", () => {
  test("pede o codigo de acesso e deixa as letras em maiusculas", async () => {
    await preparar(ESTRANHO, ESTRANHO_EMAIL, { casas: true });
    montar();

    await screen.findByText("Informe o código de acesso para entrar na lista compartilhada.");
    const campo = screen.getByLabelText("Código de acesso") as HTMLInputElement;

    fireEvent.change(campo, { target: { value: "ab c1" } });
    assert.equal(campo.value, "AB C1");
  });

  test("entrar com o codigo grava a membresia na casa", async () => {
    await preparar(ESTRANHO, ESTRANHO_EMAIL, { casas: true });
    montar();
    await screen.findByText("Informe o código de acesso para entrar na lista compartilhada.");

    fireEvent.change(screen.getByLabelText("Código de acesso"), { target: { value: "abc123" } });
    fireEvent.click(screen.getByRole("button", { name: "Entrar na casa" }));

    await waitFor(async () => {
      const casas = await casasDoUsuario(ESTRANHO);
      assert.ok(casas.some((casa) => casa.household_id === HOUSE));
    });
    // Sem nome digitado, a pessoa aparece pelo inicio do e-mail.
    const minha = (await casasDoUsuario(ESTRANHO)).find((c) => c.household_id === HOUSE);
    assert.equal(minha?.display_name, "estranho");
  });

  test("codigo que nao existe mostra o erro vindo do servidor", async () => {
    await preparar(ESTRANHO, ESTRANHO_EMAIL, { casas: true });
    montar();
    await screen.findByText("Informe o código de acesso para entrar na lista compartilhada.");

    fireEvent.change(screen.getByLabelText("Código de acesso"), { target: { value: "ZZZ999" } });
    fireEvent.click(screen.getByRole("button", { name: "Entrar na casa" }));

    await screen.findByText("Código de convite inválido.");
  });

  test("falha que nao e um Error vira a frase padrao", async () => {
    await preparar(ESTRANHO, ESTRANHO_EMAIL, { casas: true });
    const original = db.query.bind(db);
    db.query = (async (sql: string, params?: unknown[]) => {
      if (/insert/i.test(sql) && /household_members/.test(sql)) throw "estranho";
      return original(sql, params);
    }) as typeof db.query;
    montar();
    await screen.findByText("Informe o código de acesso para entrar na lista compartilhada.");

    fireEvent.change(screen.getByLabelText("Código de acesso"), { target: { value: "ABC123" } });
    fireEvent.click(screen.getByRole("button", { name: "Entrar na casa" }));

    await screen.findByText("Não consegui concluir.");
  });

  test("se checar as casas falhar, assume que existem e pede o codigo", async () => {
    await preparar(ESTRANHO, ESTRANHO_EMAIL, { casas: true });
    const original = db.query.bind(db);
    db.query = (async (sql: string, params?: unknown[]) => {
      if (/count/i.test(sql) && /households/.test(sql)) throw new Error("banco fora");
      return original(sql, params);
    }) as typeof db.query;
    montar();

    await screen.findByText("Informe o código de acesso para entrar na lista compartilhada.");
  });

  test("codigo guardado entra sozinho e limpa o guardado", async () => {
    await preparar(ESTRANHO, ESTRANHO_EMAIL, { casas: true });
    sessionStorage.setItem(PENDING_CODE_KEY, "ABC123");
    montar();

    await waitFor(async () => {
      const casas = await casasDoUsuario(ESTRANHO);
      assert.ok(casas.some((casa) => casa.household_id === HOUSE));
    });
    await waitFor(() => assert.equal(sessionStorage.getItem(PENDING_CODE_KEY), null));
  });

  test("codigo guardado que falha volta ao formulario com o codigo preenchido", async () => {
    await preparar(ESTRANHO, ESTRANHO_EMAIL, { casas: true });
    sessionStorage.setItem(PENDING_CODE_KEY, "ZZZ999");
    montar();

    const campo = (await screen.findByLabelText("Código de acesso")) as HTMLInputElement;
    await waitFor(() => assert.equal(campo.value, "ZZZ999"));
    // O codigo fica guardado: a pessoa ainda pode tentar de novo.
    assert.equal(sessionStorage.getItem(PENDING_CODE_KEY), "ZZZ999");
  });
});
