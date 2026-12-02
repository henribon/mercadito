import "../support/dom.ts";
import { test, describe, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { type Banco, bancoComLogin } from "../support/banco.ts";
import { aguardarConsultas } from "../support/db.ts";
import { HOUSE } from "../support/fixtures.ts";
import { type Api, instalarApi } from "../support/api.ts";
import { AppProvider } from "../../src/components/AppProvider.tsx";
import EscanearPage from "../../src/app/escanear/page.tsx";
import { normalizeName, suggestProductName } from "../../src/lib/normalize.ts";

/**
 * A tela de escanear: o QR Code (camera, foto ou link), a nota recusada pela
 * SEFAZ e a pagina copiada, a conferencia dos itens e o salvamento. Quem
 * consulta a nota e o `/api/nfce` (servidor de mentira); quem grava a compra e
 * o `importPurchase` de verdade, contra o banco de teste.
 */

const LEITE = "aaaaaaaa-0000-0000-0000-00000000e001";
const CHAVE = "35" + "1".repeat(42);
const LINK = `https://www.nfce.fazenda.sp.gov.br/qrcode?p=${CHAVE}`;
const PAGINA_DA_NOTA = "Qtde.: 2 Vl. Unit.: 5,00 LEITE INTEGRAL";

const NOTA = {
  receipt: {
    storeName: "Mercado Teste",
    storeCnpj: null,
    accessKey: CHAVE,
    purchasedAt: "2026-11-20T10:00:00.000Z",
    totalAmount: 20,
    discount: null,
    paidAmount: 20,
    items: [
      { code: "1", description: "LEITE INTEGRAL", quantity: 2, unit: "UN", unitPrice: 5, totalPrice: 10, position: 0 },
      { code: "2", description: "CAFE ESPECIAL 500G", quantity: 1, unit: "UN", unitPrice: 10, totalPrice: 10, position: 1 },
    ],
  },
  sourceUrl: LINK,
};

const BLOQUEADA = { error: "A SEFAZ recusou a consulta.", reason: "blocked", sourceUrl: LINK };

let banco: Banco | undefined;
let api: Api;

beforeEach(() => {
  api = instalarApi();
});

afterEach(async () => {
  cleanup();
  api.restaurar();
  Reflect.deleteProperty(globalThis.navigator, "clipboard");
  Reflect.deleteProperty(document, "visibilityState");
  Reflect.deleteProperty(globalThis, "createImageBitmap");
  Reflect.deleteProperty(globalThis, "BarcodeDetector");
  await banco?.fechar();
  banco = undefined;
});

function montar() {
  return render(
    <AppProvider>
      <EscanearPage />
    </AppProvider>,
  );
}

/** Responde `/api/nfce` com a mesma coisa sempre. */
function responderNfce(corpo: unknown, status = 200) {
  api.rotas["POST /api/nfce"] = () => ({ status, body: corpo });
}

/** Consultas ao `/api/nfce` feitas ate agora, na ordem. */
function consultas(): unknown[] {
  return api.chamadas.filter((c) => c.rota === "POST /api/nfce").map((c) => c.corpo);
}

/** Digita o link da nota e aperta Ler. */
function lerLink(link: string) {
  fireEvent.change(screen.getByLabelText("Ou cole o link da nota"), { target: { value: link } });
  fireEvent.click(screen.getByRole("button", { name: "Ler" }));
}

function clipboard(texto: string | (() => Promise<string>)) {
  const readText = typeof texto === "string" ? async () => texto : texto;
  Object.defineProperty(globalThis.navigator, "clipboard", {
    configurable: true,
    value: { readText },
  });
}

/** Os produtos que a conferencia encontra, como em uma casa de verdade. */
async function semearProdutos(db: Banco["db"]) {
  await db.query(
    `insert into products (id, household_id, name, norm_name, unit) values ($1, $2, 'Leite integral', 'INTEGRAL LEITE', 'UN')`,
    [LEITE, HOUSE],
  );
}

async function contar(db: Banco["db"], tabela: "purchases" | "purchase_items"): Promise<number> {
  const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from ${tabela}`, []);
  return rows[0].n;
}

describe("escanear nota", () => {
  test("sem casa, pede para criar ou entrar numa primeiro", async () => {
    banco = await bancoComLogin({ casa: false });
    montar();

    await screen.findByText("Crie ou entre numa casa primeiro.");
  });

  test("a tela inicial oferece camera, foto, link e texto colado", async () => {
    banco = await bancoComLogin();
    montar();

    await screen.findByRole("heading", { name: "Escanear nota" });
    assert.ok(screen.getByRole("button", { name: "Abrir câmera" }));
    assert.ok(screen.getByRole("button", { name: "Tirar uma foto do QR Code" }));
    assert.ok(screen.getByLabelText("Ou cole o link da nota"));
    assert.ok(screen.getByLabelText("Ou cole o conteúdo da nota"));
  });

  test("o botao Ler so liga com algum texto no campo do link", async () => {
    banco = await bancoComLogin();
    montar();
    await screen.findByRole("heading", { name: "Escanear nota" });

    const ler = screen.getByRole("button", { name: "Ler" }) as HTMLButtonElement;
    assert.equal(ler.disabled, true);

    fireEvent.change(screen.getByLabelText("Ou cole o link da nota"), { target: { value: LINK } });
    assert.equal(ler.disabled, false);
  });

  test("ler o link manda a nota ao servidor e abre a conferencia", async () => {
    banco = await bancoComLogin();
    responderNfce(NOTA);
    montar();
    await screen.findByRole("heading", { name: "Escanear nota" });

    lerLink(LINK);

    await screen.findByRole("heading", { name: "Conferir compra" });
    assert.deepEqual(consultas(), [{ qr: LINK }]);
    assert.ok(screen.getByText("Mercado Teste", { exact: false }));
    assert.ok(screen.getByText(/^R\$\s20,00$/));
    assert.ok(screen.getByText("2 itens"));
  });

  test("colar o texto da pagina manda o texto ao servidor", async () => {
    banco = await bancoComLogin();
    responderNfce(NOTA);
    montar();
    await screen.findByRole("heading", { name: "Escanear nota" });

    fireEvent.change(screen.getByLabelText("Ou cole o conteúdo da nota"), {
      target: { value: PAGINA_DA_NOTA },
    });
    fireEvent.click(screen.getByRole("button", { name: "Ler o texto colado" }));

    await screen.findByRole("heading", { name: "Conferir compra" });
    assert.deepEqual(consultas(), [{ paste: PAGINA_DA_NOTA }]);
  });

  test("erro do servidor mostra a mensagem e o link da SEFAZ quando ha", async () => {
    banco = await bancoComLogin();
    responderNfce({ error: "Não achei itens nesse texto.", reason: "paste-empty", sourceUrl: LINK }, 422);
    montar();
    await screen.findByRole("heading", { name: "Escanear nota" });

    lerLink(LINK);

    await screen.findByText("Não achei itens nesse texto.");
    const link = screen.getByRole("link", { name: "Abrir a nota no site da SEFAZ" });
    assert.equal(link.getAttribute("href"), LINK);
  });

  test("erro sem mensagem do servidor usa o texto padrao", async () => {
    banco = await bancoComLogin();
    responderNfce({}, 500);
    montar();
    await screen.findByRole("heading", { name: "Escanear nota" });

    lerLink(LINK);

    await screen.findByText("Não consegui ler essa nota.");
    assert.equal(screen.queryByRole("link", { name: "Abrir a nota no site da SEFAZ" }), null);
  });

  test("sem conexao, a consulta avisa a falha", async () => {
    banco = await bancoComLogin();
    montar();
    await screen.findByRole("heading", { name: "Escanear nota" });

    api.offline = true;
    lerLink(LINK);

    await screen.findByText("Falha de conexão ao consultar a nota.");
  });

  test("nota recusada pela SEFAZ abre o passo de copiar a pagina", async () => {
    banco = await bancoComLogin();
    responderNfce(BLOQUEADA, 502);
    montar();
    await screen.findByRole("heading", { name: "Escanear nota" });

    lerLink(LINK);

    await screen.findByText("A SEFAZ recusou a consulta automática desta nota.");
    assert.equal(screen.getByRole("link", { name: "Abrir a nota na SEFAZ" }).getAttribute("href"), LINK);
    assert.ok(screen.getByRole("button", { name: "Escanear outra nota" }));
  });

  test("abrir a nota na SEFAZ pede a leitura da pagina copiada", async () => {
    banco = await bancoComLogin();
    responderNfce(BLOQUEADA, 502);
    montar();
    await screen.findByRole("heading", { name: "Escanear nota" });
    lerLink(LINK);
    await screen.findByText("A SEFAZ recusou a consulta automática desta nota.");

    fireEvent.click(screen.getByRole("link", { name: "Abrir a nota na SEFAZ" }));

    await screen.findByRole("button", { name: "Ler a página copiada" });
    assert.match(screen.getByRole("status").textContent ?? "", /Esperando você voltar/);
  });

  test("copiar algo que nao e a nota mostra a dica e nao envia nada", async () => {
    banco = await bancoComLogin();
    responderNfce(BLOQUEADA, 502);
    montar();
    await screen.findByRole("heading", { name: "Escanear nota" });
    lerLink(LINK);
    await screen.findByText("A SEFAZ recusou a consulta automática desta nota.");
    fireEvent.click(screen.getByRole("link", { name: "Abrir a nota na SEFAZ" }));

    clipboard("senha do banco: 1234");
    fireEvent.click(await screen.findByRole("button", { name: "Ler a página copiada" }));

    await screen.findByText(/não é a página da nota/);
    assert.equal(consultas().length, 1);
  });

  test("a area de transferencia negada explica como colar", async () => {
    banco = await bancoComLogin();
    responderNfce(BLOQUEADA, 502);
    montar();
    await screen.findByRole("heading", { name: "Escanear nota" });
    lerLink(LINK);
    await screen.findByText("A SEFAZ recusou a consulta automática desta nota.");
    fireEvent.click(screen.getByRole("link", { name: "Abrir a nota na SEFAZ" }));

    clipboard(async () => {
      throw new Error("negado");
    });
    fireEvent.click(await screen.findByRole("button", { name: "Ler a página copiada" }));

    await screen.findByText(/O navegador não deixou ler/);
  });

  test("a pagina copiada da nota segue para a conferencia junto do QR recusado", async () => {
    banco = await bancoComLogin();
    api.rotas["POST /api/nfce"] = (corpo) =>
      (corpo as { paste?: string }).paste
        ? { body: NOTA }
        : { status: 502, body: BLOQUEADA };
    montar();
    await screen.findByRole("heading", { name: "Escanear nota" });
    lerLink(LINK);
    await screen.findByText("A SEFAZ recusou a consulta automática desta nota.");
    fireEvent.click(screen.getByRole("link", { name: "Abrir a nota na SEFAZ" }));

    clipboard(PAGINA_DA_NOTA);
    fireEvent.click(await screen.findByRole("button", { name: "Ler a página copiada" }));

    await screen.findByRole("heading", { name: "Conferir compra" });
    assert.deepEqual(consultas()[1], { paste: PAGINA_DA_NOTA, qr: LINK });
  });

  test("voltar para o app le a pagina copiada sozinho, uma vez so por texto", async () => {
    banco = await bancoComLogin();
    api.rotas["POST /api/nfce"] = (corpo) =>
      (corpo as { paste?: string }).paste
        ? { status: 422, body: { error: "Página sem itens.", reason: "paste-empty" } }
        : { status: 502, body: BLOQUEADA };
    montar();
    await screen.findByRole("heading", { name: "Escanear nota" });
    lerLink(LINK);
    await screen.findByText("A SEFAZ recusou a consulta automática desta nota.");
    fireEvent.click(screen.getByRole("link", { name: "Abrir a nota na SEFAZ" }));

    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    clipboard(PAGINA_DA_NOTA);
    window.dispatchEvent(new window.Event("focus"));
    await screen.findByText("Página sem itens.");

    // Mesmo texto, outra volta para o app: nao insiste no que ja falhou.
    window.dispatchEvent(new window.Event("focus"));
    await waitFor(() => assert.equal(consultas().length, 2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(consultas().length, 2);
  });

  test("foto sem QR Code legivel pede outra foto", async () => {
    banco = await bancoComLogin();
    montar();
    await screen.findByRole("heading", { name: "Escanear nota" });

    const arquivo = document.querySelector('input[type="file"]') as HTMLInputElement;
    const foto = new File(["x"], "cupom.jpg", { type: "image/jpeg" });
    Object.defineProperty(arquivo, "files", { configurable: true, value: [foto] });
    fireEvent.change(arquivo);

    await screen.findByText(/Não achei o QR Code na foto/);
    assert.equal(consultas().length, 0);
  });

  test("foto com QR lido manda o link para a consulta", async () => {
    banco = await bancoComLogin();
    responderNfce(NOTA);
    Object.defineProperty(globalThis, "createImageBitmap", {
      configurable: true,
      value: async () => ({ width: 800, height: 600, close: () => undefined }),
    });
    class DetectorFalso {
      static getSupportedFormats() {
        return Promise.resolve(["qr_code"]);
      }
      detect() {
        return Promise.resolve([{ rawValue: LINK }]);
      }
    }
    Object.defineProperty(globalThis, "BarcodeDetector", { configurable: true, value: DetectorFalso });
    montar();
    await screen.findByRole("heading", { name: "Escanear nota" });

    const arquivo = document.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(arquivo, "files", {
      configurable: true,
      value: [new File(["x"], "cupom.jpg", { type: "image/jpeg" })],
    });
    fireEvent.change(arquivo);

    await screen.findByRole("heading", { name: "Conferir compra" });
    assert.deepEqual(consultas(), [{ qr: LINK }]);
  });

  test("abrir a camera mostra o leitor, e fechar volta para a tela inicial", async () => {
    banco = await bancoComLogin();
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Abrir câmera" }));

    fireEvent.click(await screen.findByRole("button", { name: "Fechar câmera" }));

    await screen.findByRole("button", { name: "Abrir câmera" });
  });
});

describe("conferencia da nota", () => {
  test("vincula o produto que ja existe e sugere criar o que e novo", async () => {
    banco = await bancoComLogin();
    await semearProdutos(banco.db);
    responderNfce(NOTA);
    montar();
    await screen.findByRole("heading", { name: "Escanear nota" });
    lerLink(LINK);
    await screen.findByRole("heading", { name: "Conferir compra" });

    assert.equal((screen.getByLabelText("Produto para LEITE INTEGRAL") as HTMLSelectElement).value, LEITE);
    assert.equal((screen.getByLabelText("Produto para CAFE ESPECIAL 500G") as HTMLSelectElement).value, "create");
    assert.equal(
      (screen.getByLabelText("Nome do novo produto para CAFE ESPECIAL 500G") as HTMLInputElement).value,
      suggestProductName("CAFE ESPECIAL 500G"),
    );
    assert.ok(screen.getByText("1 reconhecidos · 1 novos"));
  });

  test("um alias ensinado numa compra anterior vincula o item", async () => {
    banco = await bancoComLogin();
    await semearProdutos(banco.db);
    await banco.db.query(
      `insert into product_aliases (household_id, product_id, raw_norm) values ($1, $2, $3)`,
      [HOUSE, LEITE, normalizeName("CAFE ESPECIAL 500G")],
    );
    responderNfce(NOTA);
    montar();
    await screen.findByRole("heading", { name: "Escanear nota" });
    // Os aliases carregam em segundo plano; a consulta so os usa se ja chegaram.
    await aguardarConsultas();
    lerLink(LINK);
    await screen.findByRole("heading", { name: "Conferir compra" });

    await waitFor(() =>
      assert.equal(
        (screen.getByLabelText("Produto para CAFE ESPECIAL 500G") as HTMLSelectElement).value,
        LEITE,
      ),
    );
  });

  test("ignorar um item e trocar de produto mudam a contagem", async () => {
    banco = await bancoComLogin();
    await semearProdutos(banco.db);
    responderNfce(NOTA);
    montar();
    await screen.findByRole("heading", { name: "Escanear nota" });
    lerLink(LINK);
    await screen.findByRole("heading", { name: "Conferir compra" });

    const cafe = screen.getByLabelText("Produto para CAFE ESPECIAL 500G");
    fireEvent.change(cafe, { target: { value: "skip" } });
    assert.ok(screen.getByText("1 reconhecidos · 0 novos · 1 ignorados"));

    fireEvent.change(cafe, { target: { value: LEITE } });
    assert.equal((cafe as HTMLSelectElement).value, LEITE);
    assert.ok(screen.getByText("2 reconhecidos · 0 novos"));
  });

  test("criar produto novo deixa editar o nome sugerido", async () => {
    banco = await bancoComLogin();
    responderNfce(NOTA);
    montar();
    await screen.findByRole("heading", { name: "Escanear nota" });
    lerLink(LINK);
    await screen.findByRole("heading", { name: "Conferir compra" });

    const nome = screen.getByLabelText("Nome do novo produto para CAFE ESPECIAL 500G") as HTMLInputElement;
    fireEvent.change(nome, { target: { value: "Café" } });

    assert.equal(nome.value, "Café");
  });

  test("cancelar descarta a conferencia e nao grava nada", async () => {
    banco = await bancoComLogin();
    responderNfce(NOTA);
    montar();
    await screen.findByRole("heading", { name: "Escanear nota" });
    lerLink(LINK);
    await screen.findByRole("heading", { name: "Conferir compra" });

    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));

    await screen.findByRole("button", { name: "Abrir câmera" });
    assert.equal(await contar(banco.db, "purchases"), 0);
  });

  test("salvar grava a compra e mostra a confirmacao", async () => {
    banco = await bancoComLogin();
    await semearProdutos(banco.db);
    responderNfce(NOTA);
    montar();
    await screen.findByRole("heading", { name: "Escanear nota" });
    lerLink(LINK);
    await screen.findByRole("heading", { name: "Conferir compra" });

    fireEvent.click(screen.getByRole("button", { name: "Salvar compra" }));

    await screen.findByRole("heading", { name: "Compra registrada" });
    assert.ok(screen.getByText("2 itens salvos"));
    const ver = screen.getByRole("link", { name: "Ver a compra" });
    assert.match(ver.getAttribute("href") ?? "", /^\/historico\/[0-9a-f-]{36}$/);
    assert.equal(await contar(banco.db, "purchases"), 1);
    assert.equal(await contar(banco.db, "purchase_items"), 2);

    fireEvent.click(screen.getByRole("button", { name: "Escanear outra nota" }));
    await screen.findByRole("button", { name: "Abrir câmera" });
  });

  test("falha ao gravar mantem a conferencia e mostra o motivo", async () => {
    banco = await bancoComLogin();
    await semearProdutos(banco.db);
    responderNfce(NOTA);
    montar();
    await screen.findByRole("heading", { name: "Escanear nota" });
    lerLink(LINK);
    await screen.findByRole("heading", { name: "Conferir compra" });

    const original = banco.db.query.bind(banco.db);
    banco.db.query = (async (sql: string, params?: unknown[]) => {
      if (/insert into purchases/.test(sql)) throw new Error("gravacao recusada");
      return original(sql, params);
    }) as typeof banco.db.query;

    fireEvent.click(screen.getByRole("button", { name: "Salvar compra" }));

    await screen.findByText("gravacao recusada");
    assert.ok(screen.getByRole("heading", { name: "Conferir compra" }));
    assert.equal(await contar(banco.db, "purchases"), 0);
  });

  test("nota sem nome de loja nem data mostra o texto padrao no cabecalho", async () => {
    banco = await bancoComLogin();
    responderNfce({ ...NOTA, receipt: { ...NOTA.receipt, storeName: null, purchasedAt: null } });
    montar();
    await screen.findByRole("heading", { name: "Escanear nota" });
    lerLink(LINK);

    await screen.findByText("Estabelecimento não identificado");
    assert.ok(within(screen.getByRole("list")).getAllByRole("listitem").length === 2);
  });
});
