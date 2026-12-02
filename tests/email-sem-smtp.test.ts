import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import {
  isEmailConfigured,
  sendMagicLinkEmail,
  sendReportEmail,
} from "../src/lib/email.ts";

/**
 * Sem SMTP configurado (o caso de quem ainda nao configurou o e-mail). O link de
 * acesso vai para o console, para o app ser testado sem e-mail; o relatorio nao
 * tem como sair, e quem chama precisa saber disso pelo retorno `false`.
 */

for (const key of ["SMTP_HOST", "SMTP_USER", "SMTP_PASS", "SMTP_FROM", "SMTP_PORT"]) {
  delete process.env[key];
}

describe("sem SMTP", () => {
  let warnings: string[];
  let originalWarn: typeof console.warn;

  beforeEach(() => {
    warnings = [];
    originalWarn = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(" "));
  });

  afterEach(() => {
    console.warn = originalWarn;
  });

  test("o app sabe que nao ha e-mail disponivel", () => {
    assert.equal(isEmailConfigured(), false);
  });

  test("o link de acesso aparece no console, com o e-mail e o endereco", async () => {
    await sendMagicLinkEmail("pessoa@exemplo.test", "https://app.test/link?t=1");

    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /SMTP não configurado/);
    assert.match(warnings[0], /pessoa@exemplo\.test/);
    assert.match(warnings[0], /https:\/\/app\.test\/link\?t=1/);
  });

  test("o relatorio nao e despejado no console: devolve false", async () => {
    const ok = await sendReportEmail("casa@exemplo.test", {
      subject: "s",
      text: "t",
      html: "h",
    });

    assert.equal(ok, false);
    assert.equal(warnings.length, 0);
  });
});
