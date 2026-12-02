import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { PGlite } from "@electric-sql/pglite";
import { NextRequest } from "next/server";
import { setRequestHeaders } from "./support/stubs/next-headers.ts";

import { createTestDatabase, routePoolTo } from "./support/db.ts";
import { installFakeHttps } from "./support/http.ts";
import {
  HENRI,
  HENRI_EMAIL,
  HOUSE,
  seedHouseholds,
  seedUsers,
  setPassword,
  signInWithPassword,
} from "./support/fixtures.ts";
import { POST } from "../src/app/api/nfce/route.ts";

/**
 * A rota que le uma NFC-e: pelo QR (consulta a SEFAZ aqui no servidor) ou pela
 * pagina copiada. A SEFAZ nao e chamada de verdade: o https.get e trocado por
 * respostas gravadas (tests/support/http.ts).
 */

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => readFileSync(join(here, "fixtures", name), "utf8");

const HTML_NOTA = fixture("nfce-sp.html");
const HTML_BLOQUEIO = fixture("nfce-sp-bloqueio.html");
const HTML_ERRO_QR = fixture("nfce-sp-erro-qr.html");
const TEXTO_COLADO = fixture("nfce-sp-colado.txt");

const CHAVE = "35240612345678000190650010000012341234567897";
const QR = `https://www.nfce.fazenda.sp.gov.br/qrcode?p=${CHAVE}|2|1|1|abcdef0123456789`;

let db: PGlite;
let restore: () => void;
let cookie: string;
let uninstallHttps: (() => void) | null = null;

before(async () => {
  db = await createTestDatabase();
  restore = routePoolTo(db);
  await seedUsers(db);
  await seedHouseholds(db);
  await setPassword(db, HENRI);
  cookie = await signInWithPassword(HENRI_EMAIL);
  assert.ok(HOUSE);
});

after(() => {
  uninstallHttps?.();
  restore();
});

beforeEach(() => {
  uninstallHttps?.();
  uninstallHttps = null;
  setRequestHeaders({ cookie });
});

function pedido(body: unknown, rawBody?: string): NextRequest {
  return new NextRequest("https://mercadito.test/api/nfce", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: rawBody ?? JSON.stringify(body),
  });
}

/** Responde a consulta da SEFAZ com o que o teste pedir. */
function sefaz(status: number, html: string) {
  uninstallHttps?.();
  uninstallHttps = installFakeHttps(() => ({ status, body: html }));
}

describe("autenticacao e corpo", () => {
  test("sem sessao a rota recusa com 401", async () => {
    setRequestHeaders({});
    const response = await POST(pedido({ qr: QR }));

    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "Não autenticado." });
  });

  test("corpo que nao e JSON e recusado com 400", async () => {
    const response = await POST(pedido(null, "{isso nao e json"));

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: "Corpo inválido." });
  });
});

describe("pagina copiada (paste)", () => {
  test("texto grande demais e recusado com 413", async () => {
    const response = await POST(pedido({ paste: "x".repeat(500_001) }));

    assert.equal(response.status, 413);
    assert.equal((await response.json()).reason, "paste-big");
  });

  test("texto sem itens reconheciveis e recusado com 422", async () => {
    const response = await POST(pedido({ paste: "so um texto qualquer sem nota" }));

    assert.equal(response.status, 422);
    const body = await response.json();
    assert.equal(body.reason, "paste-empty");
    assert.match(body.error, /página inteira/);
  });

  test("pagina copiada sem QR devolve a nota e sourceUrl nulo", async () => {
    const response = await POST(pedido({ paste: TEXTO_COLADO }));

    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.sourceUrl, null);
    assert.ok(body.receipt.items.length > 0);
  });

  test("QR que nao e valido e ignorado: a nota segue pela pagina copiada", async () => {
    const response = await POST(pedido({ paste: TEXTO_COLADO, qr: "lixo qualquer" }));

    assert.equal(response.status, 200);
    assert.equal((await response.json()).sourceUrl, null);
  });

  test("QR de outra nota diferente da pagina copiada e recusado", async () => {
    const outraChave = "35240612345678000190650010000099991234567896";
    const qrOutraNota = `https://www.nfce.fazenda.sp.gov.br/qrcode?p=${outraChave}|2|1|1|abc`;

    const response = await POST(pedido({ paste: `${TEXTO_COLADO}
${CHAVE}`, qr: qrOutraNota }));

    assert.equal(response.status, 422);
    assert.equal((await response.json()).reason, "paste-mismatch");
  });

  test("QR da mesma nota junto com a pagina devolve a chave do QR e o link de origem", async () => {
    const response = await POST(pedido({ paste: TEXTO_COLADO, qr: QR }));

    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.receipt.accessKey, CHAVE);
    assert.match(body.sourceUrl, /ConsultaQRCode\.aspx\?p=/);
  });
});

describe("leitura pelo QR", () => {
  test("QR que nao e de nota reconhecida volta com a mensagem e o motivo", async () => {
    const response = await POST(pedido({ qr: "https://exemplo.test/nada" }));

    assert.equal(response.status, 422);
    const body = await response.json();
    assert.ok(body.error);
    assert.ok(body.reason);
  });

  test("QR vazio tambem volta como erro de leitura", async () => {
    const response = await POST(pedido({}));
    assert.equal(response.status, 422);
    assert.equal((await response.json()).reason, "empty");
  });

  test("portal responde com a nota: devolve os itens e a chave do QR", async () => {
    sefaz(200, HTML_NOTA);

    const response = await POST(pedido({ qr: QR }));

    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.receipt.accessKey, CHAVE);
    assert.equal(body.receipt.items.length, 4);
    assert.match(body.sourceUrl, /ConsultaQRCode\.aspx\?p=/);
  });

  test("portal respondendo status de erro vira 502 com o status", async () => {
    sefaz(503, "<html>manutencao</html>");

    const response = await POST(pedido({ qr: QR }));

    assert.equal(response.status, 502);
    const body = await response.json();
    assert.equal(body.reason, "http");
    assert.match(body.error, /respondeu 503/);
  });

  test("portal bloqueando a consulta vira 502 com o motivo de bloqueio", async () => {
    sefaz(200, HTML_BLOQUEIO);

    const response = await POST(pedido({ qr: QR }));

    assert.equal(response.status, 502);
    assert.equal((await response.json()).reason, "blocked");
  });

  test("portal dizendo que o QR esta invalido vira 422", async () => {
    sefaz(200, HTML_ERRO_QR);

    const response = await POST(pedido({ qr: QR }));

    assert.equal(response.status, 422);
    assert.ok((await response.json()).reason);
  });

  test("pagina do portal sem itens vira 422 com o link para lancar na mao", async () => {
    sefaz(200, "<html><body><p>Nada por aqui.</p></body></html>");

    const response = await POST(pedido({ qr: QR }));

    assert.equal(response.status, 422);
    const body = await response.json();
    assert.equal(body.reason, "no-items");
    assert.match(body.sourceUrl, /ConsultaQRCode/);
  });

  test("falha de rede ao falar com o portal vira 504 de rede", async () => {
    uninstallHttps?.();
    uninstallHttps = installFakeHttps(() => ({ error: new Error("ECONNRESET") }));

    const response = await POST(pedido({ qr: QR }));

    assert.equal(response.status, 504);
    assert.equal((await response.json()).reason, "network");
  });

  test("portal que demora demais vira 504 de timeout", async () => {
    uninstallHttps?.();
    const timeout = new Error("demorou");
    timeout.name = "TimeoutError";
    uninstallHttps = installFakeHttps(() => ({ error: timeout }));

    const response = await POST(pedido({ qr: QR }));

    assert.equal(response.status, 504);
    assert.equal((await response.json()).reason, "timeout");
  });
});
