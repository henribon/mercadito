import "../support/dom.ts";
import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { cleanup, render } from "@testing-library/react";

import * as Icons from "../../src/components/Icons.tsx";

/**
 * Os icones sao SVG inline: herdam a cor, escalam com `size` e ficam escondidos
 * para leitores de tela (o texto ao lado e que fala).
 */

describe("icones", () => {
  afterEach(() => cleanup());

  const entries = Object.entries(Icons) as [string, (props: object) => import("react").JSX.Element][];

  test("todos os icones renderizam um svg com o tamanho padrao", () => {
    for (const [name, Icon] of entries) {
      const { container, unmount } = render(<Icon />);
      const svg = container.querySelector("svg");

      assert.ok(svg, `${name} deveria renderizar um svg`);
      assert.equal(svg.getAttribute("width"), "20", name);
      assert.equal(svg.getAttribute("height"), "20", name);
      assert.equal(svg.getAttribute("aria-hidden"), "true", name);
      unmount();
    }
  });

  test("o tamanho passado sobrescreve o padrao", () => {
    const { container } = render(<Icons.IconPlus size={32} />);
    assert.equal(container.querySelector("svg")?.getAttribute("width"), "32");
  });

  test("classe e demais propriedades chegam ao svg", () => {
    const { container } = render(<Icons.IconTrash className="text-danger" data-teste="x" />);
    const svg = container.querySelector("svg");
    assert.equal(svg?.getAttribute("class"), "text-danger");
    assert.equal(svg?.getAttribute("data-teste"), "x");
  });

  test("o spinner gira e aceita as mesmas propriedades", () => {
    const { container } = render(<Icons.IconSpinner size={16} className="extra" />);
    const svg = container.querySelector("svg");

    assert.equal(svg?.getAttribute("width"), "16");
    assert.match(svg?.getAttribute("class") ?? "", /animate-spin/);
    assert.match(svg?.getAttribute("class") ?? "", /extra/);
  });
});
