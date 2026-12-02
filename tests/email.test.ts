import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import nodemailer from "nodemailer";

import {
  isEmailConfigured,
  sendMagicLinkEmail,
  sendReportEmail,
} from "../src/lib/email.ts";

/**
 * Com SMTP configurado. O transporte e criado uma vez (cache do modulo), entao
 * as variaveis precisam estar no ambiente antes da primeira chamada — por isso
 * este arquivo e separado de email-sem-smtp.test.ts. Cada arquivo de teste roda
 * num processo proprio, entao nao ha vazamento entre os dois.
 */

type Sent = Record<string, unknown>;

const sent: Sent[] = [];
const created: Record<string, unknown>[] = [];
let failNext: Error | null = null;

const originalCreate = nodemailer.createTransport;

process.env.SMTP_HOST = "smtp.exemplo.test";
process.env.SMTP_USER = "conta@exemplo.test";
process.env.SMTP_PASS = "senha-de-app";
delete process.env.SMTP_FROM;
delete process.env.SMTP_PORT;

before(() => {
  // O modulo chama nodemailer.createTransport na primeira vez: trocamos por um
  // transporte falso que so anota o que seria enviado.
  (nodemailer as unknown as { createTransport: unknown }).createTransport = (
    options: Record<string, unknown>,
  ) => {
    created.push(options);
    return {
      sendMail: async (message: Sent) => {
        if (failNext) {
          const error = failNext;
          failNext = null;
          throw error;
        }
        sent.push(message);
        return { messageId: "teste" };
      },
    };
  };
});

after(() => {
  (nodemailer as unknown as { createTransport: unknown }).createTransport = originalCreate;
});


describe("transporte SMTP", () => {
  test("com SMTP configurado, o app considera o e-mail disponivel", () => {
    assert.equal(isEmailConfigured(), true);
  });

  test("usa a porta 465 com TLS direto por padrao e autenticacao da conta", () => {
    assert.deepEqual(created[0], {
      host: "smtp.exemplo.test",
      port: 465,
      secure: true,
      auth: { user: "conta@exemplo.test", pass: "senha-de-app" },
      pool: true,
      maxConnections: 1,
    });
  });

  test("o transporte e criado uma unica vez e reaproveitado", async () => {
    await sendMagicLinkEmail("a@exemplo.test", "https://app.test/link");
    await sendReportEmail("b@exemplo.test", { subject: "s", text: "t", html: "<p>h</p>" });
    assert.equal(created.length, 1);
  });
});

describe("link de acesso", () => {
  test("envia o link no texto e no botao do HTML, com o remetente da conta", async () => {
    const before = sent.length;
    await sendMagicLinkEmail("pessoa@exemplo.test", "https://app.test/api/auth/verify?t=abc");

    const message = sent[before];
    assert.equal(message.to, "pessoa@exemplo.test");
    assert.equal(message.from, "Mercadito <conta@exemplo.test>");
    assert.equal(message.subject, "Seu acesso ao Mercadito");
    assert.match(String(message.text), /https:\/\/app\.test\/api\/auth\/verify\?t=abc/);
    assert.match(String(message.text), /15 minutos/);
    assert.match(String(message.html), /href="https:\/\/app\.test\/api\/auth\/verify\?t=abc"/);
    assert.match(String(message.html), /Entrar no Mercadito/);
  });
});

describe("relatorio mensal", () => {
  test("devolve true e envia o conteudo montado, sem mexer no texto", async () => {
    const before = sent.length;
    const ok = await sendReportEmail("casa@exemplo.test", {
      subject: "Relatório de outubro",
      text: "texto puro",
      html: "<p>html</p>",
    });

    assert.equal(ok, true);
    assert.deepEqual(sent[before], {
      from: "Mercadito <conta@exemplo.test>",
      to: "casa@exemplo.test",
      subject: "Relatório de outubro",
      text: "texto puro",
      html: "<p>html</p>",
    });
  });

  test("falha do SMTP sobe para quem chamou, que decide o que fazer", async () => {
    failNext = new Error("SMTP caiu");
    await assert.rejects(
      sendReportEmail("casa@exemplo.test", { subject: "s", text: "t", html: "h" }),
      { message: "SMTP caiu" },
    );
  });

  test("falha no link de acesso tambem sobe", async () => {
    failNext = new Error("sem conexao");
    await assert.rejects(sendMagicLinkEmail("x@exemplo.test", "https://app.test/x"), {
      message: "sem conexao",
    });
  });
});
