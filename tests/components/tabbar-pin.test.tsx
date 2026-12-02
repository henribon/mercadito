import "../support/dom.ts";
import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { navigation } from "../support/stubs/next-navigation.tsx";
import { TabBar } from "../../src/components/TabBar.tsx";
import { PinInput } from "../../src/components/PinInput.tsx";

describe("barra de abas", () => {
  afterEach(() => {
    cleanup();
    navigation.pathname = "/";
  });

  test("mostra as seis abas com o caminho certo de cada uma", () => {
    navigation.pathname = "/";
    render(<TabBar />);

    const links = screen.getAllByRole("link");
    assert.deepEqual(
      links.map((link) => link.getAttribute("href")),
      ["/", "/escanear", "/historico", "/resumo", "/produtos", "/conta"],
    );
    assert.deepEqual(
      links.map((link) => link.textContent),
      ["Lista", "Escanear", "Histórico", "Resumo", "Produtos", "Conta"],
    );
  });

  test("a aba da pagina atual vem marcada com aria-current", () => {
    navigation.pathname = "/historico";
    render(<TabBar />);

    const current = screen.getByRole("link", { current: "page" });
    assert.equal(current.textContent, "Histórico");
  });

  test("na lista, so a raiz fica marcada (nao todas as que comecam com /)", () => {
    navigation.pathname = "/";
    render(<TabBar />);

    assert.equal(screen.getAllByRole("link", { current: "page" }).length, 1);
    assert.equal(screen.getByRole("link", { name: "Lista" }).getAttribute("aria-current"), "page");
  });

  test("subpaginas marcam a aba da secao (ex.: /historico/abc marca Histórico)", () => {
    navigation.pathname = "/historico/abc";
    render(<TabBar />);

    assert.equal(
      screen.getByRole("link", { name: "Histórico" }).getAttribute("aria-current"),
      "page",
    );
    assert.equal(screen.getByRole("link", { name: "Lista" }).getAttribute("aria-current"), null);
  });

  test("nas telas de login nao aparece nada", () => {
    navigation.pathname = "/login";
    const { container } = render(<TabBar />);
    assert.equal(container.innerHTML, "");
  });

  test("tela de autenticacao tambem esconde a barra", () => {
    navigation.pathname = "/auth/callback";
    const { container } = render(<TabBar />);
    assert.equal(container.innerHTML, "");
  });
});

describe("campo do codigo de 4 digitos", () => {
  afterEach(() => cleanup());

  test("tem label acessivel e quatro caixinhas", () => {
    const { container } = render(
      <PinInput value="" onChange={() => {}} label="Seu código" hint="Digite os 4 números" />,
    );

    assert.ok(screen.getByLabelText("Seu código"));
    assert.equal(container.querySelectorAll(".h-14").length, 4);
    assert.ok(screen.getByText("Digite os 4 números"));
  });

  test("sem dica nao renderiza o paragrafo de dica", () => {
    render(<PinInput value="" onChange={() => {}} label="Código" />);
    assert.equal(screen.queryByText(/Digite/), null);
  });

  test("mostra um ponto em cada caixinha preenchida", () => {
    const { container } = render(<PinInput value="12" onChange={() => {}} label="Código" />);
    const boxes = [...container.querySelectorAll(".h-14")];
    assert.deepEqual(
      boxes.map((box) => box.textContent),
      ["•", "•", "", ""],
    );
  });

  test("digitar manda so os digitos para onChange", () => {
    const calls: string[] = [];
    render(<PinInput value="" onChange={(value) => calls.push(value)} label="Código" />);

    fireEvent.change(screen.getByLabelText("Código"), { target: { value: "1a2-3" } });

    assert.deepEqual(calls, ["123"]);
  });

  test("ao completar os quatro digitos chama onComplete", () => {
    const completos: string[] = [];
    render(
      <PinInput
        value="123"
        onChange={() => {}}
        onComplete={(value) => completos.push(value)}
        label="Código"
      />,
    );

    fireEvent.change(screen.getByLabelText("Código"), { target: { value: "1234" } });

    assert.deepEqual(completos, ["1234"]);
  });

  test("sem onComplete, completar o codigo nao quebra", () => {
    const calls: string[] = [];
    render(<PinInput value="123" onChange={(value) => calls.push(value)} label="Código" />);

    fireEvent.change(screen.getByLabelText("Código"), { target: { value: "1234" } });

    assert.deepEqual(calls, ["1234"]);
  });

  test("valor igual ao atual nao dispara onChange", () => {
    const calls: string[] = [];
    render(<PinInput value="12" onChange={(value) => calls.push(value)} label="Código" />);

    fireEvent.change(screen.getByLabelText("Código"), { target: { value: "12x" } });

    assert.deepEqual(calls, []);
  });

  test("desabilitado fica com o input bloqueado e as caixinhas apagadas", () => {
    const { container } = render(
      <PinInput value="" onChange={() => {}} label="Código" disabled />,
    );

    assert.equal((screen.getByLabelText("Código") as HTMLInputElement).disabled, true);
    assert.ok(container.querySelector(".opacity-40"));
  });

  test("foco destaca a caixinha ativa, e o blur tira o destaque", () => {
    const { container } = render(<PinInput value="1" onChange={() => {}} label="Código" />);
    const input = screen.getByLabelText("Código");

    fireEvent.focus(input);
    assert.ok(container.querySelector(".border-accent"));

    fireEvent.blur(input);
    assert.equal(container.querySelector(".border-accent"), null);
  });

  test("toque na area do campo devolve o foco ao input", () => {
    const { container } = render(<PinInput value="" onChange={() => {}} label="Código" />);
    const input = screen.getByLabelText("Código");
    const area = container.querySelector(".relative") as HTMLElement;

    fireEvent.pointerDown(area);
    assert.equal(document.activeElement, input);
  });

  test("autoFocus e aplicado ao input", () => {
    render(<PinInput value="" onChange={() => {}} label="Código" autoFocus />);
    // O React aplica o foco na montagem, nao como atributo.
    assert.equal(document.activeElement, screen.getByLabelText("Código"));
  });
});

