// Primeiro o banco: o PGlite fixa o endereco das extensoes quando e carregado,
// e isso so funciona sem `document`. Carregado aqui, nenhum teste precisa lembrar.
import "./db.ts";
import { JSDOM } from "jsdom";

/**
 * Navegador falso para os componentes. Importar este arquivo ANTES do
 * @testing-library/react: ele copia para o escopo global o `window` e o
 * `document` que a biblioteca espera encontrar ao ser carregada.
 */

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://mercadito.test/",
  pretendToBeVisual: true,
});

const target = globalThis as Record<string, unknown>;
const win = dom.window as unknown as Record<string, unknown>;

// location e history ficam de fora: o PGlite decide onde estao as extensoes
// olhando para location, e um endereco de navegador o confunde.
const DE_FORA = new Set(["location", "history"]);

for (const key of Object.getOwnPropertyNames(win)) {
  if (key in target || DE_FORA.has(key)) continue;
  try {
    Object.defineProperty(target, key, {
      configurable: true,
      writable: true,
      value: win[key],
    });
  } catch {
    // Propriedades que o Node nao deixa redefinir: ficam como estao.
  }
}

target.window = dom.window;
target.document = dom.window.document;
target.IS_REACT_ACT_ENVIRONMENT = true;

export const jsdom = dom;
