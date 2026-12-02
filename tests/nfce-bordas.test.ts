import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { detectSefazError, parseNfcePaste } from "../src/lib/nfce/parse.ts";
import { isValidAccessKey, parseQrContent } from "../src/lib/nfce/qr.ts";

/**
 * Os caminhos de borda da leitura da nota: a pagina copiada que nao tem a
 * tabela do portal, a chave de outro estado, o QR com "%" solto e as paginas de
 * erro que a SEFAZ devolve no lugar da nota. Cada um e pequeno; juntos eles
 * garantem que o app responde em portugues para o que a SEFAZ manda.
 */

const here = dirname(fileURLToPath(import.meta.url));
const colado = readFileSync(join(here, "fixtures", "nfce-sp-colado.txt"), "utf8");

const CHAVE_SP = "35240612345678000190650010000012341234567897";
/** Mesma nota com UF 33 (RJ) e digito verificador recalculado. */
const CHAVE_RJ = "33240612345678000190650010000012341234567892";

describe("parseNfcePaste com pagina copiada sem a tabela do portal", () => {
  test("cai no texto e acha os itens, mesmo dentro de HTML salvo com tabela", () => {
    const salva = `<html><body><table><tr><td>${colado}</td></tr></table></body></html>`;

    const receipt = parseNfcePaste(salva);

    assert.equal(receipt.items.length, 4);
  });

  test("HTML sem itens em lugar nenhum continua sem itens", () => {
    const receipt = parseNfcePaste("<html><body><div>Página sem nota</div></body></html>");

    assert.equal(receipt.items.length, 0);
  });
});

describe("parseQrContent", () => {
  test("payload com % solto e repassado como veio, sem perder a nota", () => {
    const result = parseQrContent(`https://www.nfce.fazenda.sp.gov.br/qrcode?p=${CHAVE_SP}|2|%zz`);

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.ok(result.payload.includes("%zz"));
  });

  test("chave com digito verificador errado e recusada antes de ir a SEFAZ", () => {
    const trocada = CHAVE_SP.slice(0, 43) + ((Number(CHAVE_SP[43]) + 1) % 10);

    const result = parseQrContent(`https://www.nfce.fazenda.sp.gov.br/qrcode?p=${trocada}`);

    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.reason, "bad-key");
  });

  test("nota de outro estado nao e consultada e diz de qual estado e", () => {
    assert.equal(isValidAccessKey(CHAVE_RJ), true, "a chave de teste tem de ser valida");

    const result = parseQrContent(`https://www.nfce.fazenda.rj.gov.br/qrcode?p=${CHAVE_RJ}`);

    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.reason, "unsupported-uf");
    assert.equal((result as { uf?: string }).uf, "RJ");
    assert.match(result.message, /de RJ/);
  });
});

describe("detectSefazError nas respostas que nao sao a nota", () => {
  test("o portal avisa que a nota nao foi encontrada", () => {
    const html = "<script>$('#spnErro').html('Nota não encontrada');</script>";

    const problem = detectSefazError(html);

    assert.equal(problem?.reason, "not-found");
    assert.match(problem?.message ?? "", /não encontrou essa nota/);
  });

  test("outra mensagem do portal vira o motivo 'portal' com o texto dele", () => {
    const html = "<script>$('#spnErro').html('<b>Chave</b> inválida');</script>";

    const problem = detectSefazError(html);

    assert.equal(problem?.reason, "portal");
    assert.equal(problem?.message, "A SEFAZ recusou a consulta: Chave inválida");
    assert.equal(problem?.detail, "Chave inválida");
  });

  test("pedido de verificacao de seguranca vira 'captcha'", () => {
    const html = "<p>Por favor, complete a verificação de segurança para continuar.</p>";

    assert.equal(detectSefazError(html)?.reason, "captcha");
  });

  test("uma pagina curta que so diz erro vira 'portal'", () => {
    const html = "<p>Ocorreu um erro.</p>";

    const problem = detectSefazError(html);

    assert.equal(problem?.reason, "portal");
    assert.equal(problem?.message, "A SEFAZ retornou um erro ao consultar essa nota.");
  });

  test("a palavra erro numa pagina longa e so conteudo, nao falha", () => {
    const html = `<p>erro ${"x".repeat(700)}</p>`;

    assert.equal(detectSefazError(html), null);
  });

  test("nota nao encontrada no texto da pagina", () => {
    const html = "<p>A nota não foi localizada.</p>";

    assert.equal(detectSefazError(html)?.reason, "not-found");
  });
});
