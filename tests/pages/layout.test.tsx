import "../support/dom.ts";
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { ReactElement } from "react";

import RootLayout, { metadata, viewport } from "../../src/app/layout.tsx";
import { AppProvider } from "../../src/components/AppProvider.tsx";
import { TabBar } from "../../src/components/TabBar.tsx";

/**
 * O layout raiz e so a moldura: idioma, metadados do app instalado e a
 * estrutura que coloca a pagina dentro do provider e ao lado da barra de abas.
 * Conferimos a arvore devolvida, sem montar o app inteiro.
 */

type Elemento = ReactElement<{ children?: unknown; className?: string; lang?: string }>;

describe("layout raiz", () => {
  test("declara o documento em portugues e monta provider, pagina e barra", () => {
    const conteudo = <p>pagina</p>;
    const html = RootLayout({ children: conteudo }) as Elemento;

    assert.equal(html.type, "html");
    assert.equal(html.props.lang, "pt-BR");

    const body = html.props.children as Elemento;
    assert.equal(body.type, "body");

    const provider = body.props.children as Elemento;
    assert.equal(provider.type, AppProvider);

    const [main, barra] = (provider.props.children as Elemento[]).flat();
    assert.equal(main.type, "main");
    assert.equal(main.props.children, conteudo);
    assert.equal(barra.type, TabBar);
  });

  test("o main reserva espaco para a barra no celular e no desktop", () => {
    const html = RootLayout({ children: null }) as Elemento;
    const provider = (html.props.children as Elemento).props.children as Elemento;
    const main = (provider.props.children as Elemento[])[0];

    assert.match(main.props.className ?? "", /pb-28/);
    assert.match(main.props.className ?? "", /md:pb-10/);
  });
});

describe("metadados do app", () => {
  test("titulo, descricao e manifesto para instalar na tela de inicio", () => {
    assert.equal(metadata.title, "Mercadito");
    assert.match(String(metadata.description), /Lista de mercado compartilhada/);
    assert.equal(metadata.manifest, "/manifest.webmanifest");
    assert.deepEqual(metadata.appleWebApp, {
      capable: true,
      title: "Mercadito",
      statusBarStyle: "default",
    });
  });

  test("viewport fixo na largura do aparelho, com cor de tema para claro e escuro", () => {
    assert.equal(viewport.width, "device-width");
    assert.equal(viewport.initialScale, 1);
    assert.deepEqual(viewport.themeColor, [
      { media: "(prefers-color-scheme: light)", color: "#fbfbfa" },
      { media: "(prefers-color-scheme: dark)", color: "#121211" },
    ]);
  });
});
