import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";

import { config, middleware } from "../src/middleware.ts";

/**
 * O portao otimista: so olha se existe cookie de sessao. A verificacao de
 * verdade acontece nas Server Actions; aqui o que importa e nao deixar quem nao
 * entrou chegar numa tela, nem mandar quem ja entrou de volta ao login.
 */

function request(path: string, cookie?: string): NextRequest {
  const headers: Record<string, string> = {};
  if (cookie) headers.cookie = cookie;
  return new NextRequest(new URL(path, "https://mercadito.test"), { headers });
}

function locationOf(response: Response): URL {
  const location = response.headers.get("location");
  assert.ok(location, "a resposta deveria ser um redirecionamento");
  return new URL(location);
}

describe("sem sessao", () => {
  test("manda para /login guardando de onde a pessoa veio", () => {
    const response = middleware(request("/produtos?x=1"));

    assert.equal(response.status, 307);
    const target = locationOf(response);
    assert.equal(target.pathname, "/login");
    assert.equal(target.searchParams.get("next"), "/produtos");
  });

  test("a pagina inicial tambem exige sessao", () => {
    const target = locationOf(middleware(request("/")));
    assert.equal(target.pathname, "/login");
    assert.equal(target.searchParams.get("next"), "/");
  });

  test("/login e publico: deixa passar sem sessao", () => {
    const response = middleware(request("/login"));
    assert.equal(response.headers.get("location"), null);
  });

  test("/login/qualquer-coisa tambem e publico (prefixo)", () => {
    const response = middleware(request("/login/recuperar"));
    assert.equal(response.headers.get("location"), null);
  });
});

describe("com sessao", () => {
  test("cookie de sessao sem o prefixo seguro deixa passar", () => {
    const response = middleware(request("/resumo", "better-auth.session_token=abc"));
    assert.equal(response.headers.get("location"), null);
  });

  test("cookie de sessao com prefixo __Secure- (producao) tambem deixa passar", () => {
    const response = middleware(
      request("/resumo", "__Secure-better-auth.session_token=abc"),
    );
    assert.equal(response.headers.get("location"), null);
  });

  test("cookie de outra coisa nao conta como sessao", () => {
    const target = locationOf(middleware(request("/resumo", "outro=abc")));
    assert.equal(target.pathname, "/login");
  });

  test("quem ja entrou e abre /login volta para a raiz, sem query", () => {
    const response = middleware(
      request("/login?next=/produtos", "better-auth.session_token=abc"),
    );

    assert.equal(response.status, 307);
    const target = locationOf(response);
    assert.equal(target.pathname, "/");
    assert.equal(target.search, "");
  });
});

describe("matcher", () => {
  const [pattern] = config.matcher;
  const matcher = new RegExp(`^${pattern}$`);

  test("nao intercepta API, estaticos, icones nem o manifest da PWA", () => {
    assert.equal(matcher.test("/api/nfce"), false);
    assert.equal(matcher.test("/_next/static/chunk.js"), false);
    assert.equal(matcher.test("/_next/image?url=x"), false);
    assert.equal(matcher.test("/icon-192.png"), false);
    assert.equal(matcher.test("/manifest.webmanifest"), false);
    assert.equal(matcher.test("/robots.txt"), false);
  });

  test("intercepta as paginas do app", () => {
    assert.equal(matcher.test("/"), true);
    assert.equal(matcher.test("/escanear"), true);
    assert.equal(matcher.test("/historico/abc"), true);
  });
});
