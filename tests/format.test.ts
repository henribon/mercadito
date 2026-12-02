import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  date,
  dateTime,
  everyDays,
  monthLabel,
  monthName,
  money,
  percent,
  quantity,
  relativeDays,
} from "../src/lib/format.ts";

/** Como o usuario ve datas, dinheiro e quantidades em pt-BR. */

const DIA = 86_400_000;

describe("dinheiro", () => {
  test("formata em reais, com a virgula decimal", () => {
    assert.match(money(12.5), /^R\$\s12,50$/);
    assert.match(money(1234.5), /^R\$\s1\.234,50$/);
  });

  test("valor ausente vira travessao, nao R$ 0", () => {
    assert.equal(money(null), "—");
    assert.equal(money(undefined), "—");
  });

  test("zero continua sendo um valor", () => {
    assert.match(money(0), /^R\$\s0,00$/);
  });
});

describe("datas", () => {
  test("data formata dia, mes abreviado e ano", () => {
    assert.match(date("2026-10-03T12:00:00Z"), /^03 de out\.? de 2026$|^03 out\.? 2026$/);
  });

  test("data ausente vira travessao", () => {
    assert.equal(date(null), "—");
    assert.equal(date(""), "—");
  });

  test("data e hora inclui o horario", () => {
    const texto = dateTime("2026-10-03T15:30:00Z");
    assert.match(texto, /2026/);
    assert.match(texto, /:/);
  });

  test("data e hora ausente vira travessao", () => {
    assert.equal(dateTime(undefined), "—");
  });
});

describe("tempo relativo", () => {
  test("nunca comprado quando nao ha data", () => {
    assert.equal(relativeDays(null), "nunca");
    assert.equal(relativeDays(""), "nunca");
  });

  test("hoje, ontem e dias", () => {
    const agora = Date.now();
    assert.equal(relativeDays(new Date(agora).toISOString()), "hoje");
    assert.equal(relativeDays(new Date(agora - DIA - 1000).toISOString()), "ontem");
    assert.equal(relativeDays(new Date(agora - 12 * DIA - 1000).toISOString()), "há 12 dias");
  });

  test("meses e anos, no singular e no plural", () => {
    const agora = Date.now();
    const ha = (dias: number) => new Date(agora - dias * DIA - 1000).toISOString();

    assert.equal(relativeDays(ha(30)), "há 1 mês");
    assert.equal(relativeDays(ha(95)), "há 3 meses");
    assert.equal(relativeDays(ha(366)), "há 1 ano");
    assert.equal(relativeDays(ha(800)), "há 2 anos");
  });
});

describe("periodicidade", () => {
  test("sem periodicidade quando nao ha dias ou sao zero/negativos", () => {
    assert.equal(everyDays(null), "sem periodicidade");
    assert.equal(everyDays(undefined), "sem periodicidade");
    assert.equal(everyDays(0), "sem periodicidade");
    assert.equal(everyDays(-3), "sem periodicidade");
  });

  test("diario e semanal tem nome proprio", () => {
    assert.equal(everyDays(1), "todo dia");
    assert.equal(everyDays(7), "toda semana");
  });

  test("multiplos de 30 viram meses", () => {
    assert.equal(everyDays(30), "todo mês");
    assert.equal(everyDays(60), "a cada 2 meses");
  });

  test("multiplos de 7 a partir de 14 viram semanas", () => {
    assert.equal(everyDays(14), "a cada 2 semanas");
    assert.equal(everyDays(21), "a cada 3 semanas");
  });

  test("o resto e contado em dias", () => {
    assert.equal(everyDays(5), "a cada 5 dias");
    assert.equal(everyDays(10), "a cada 10 dias");
  });
});

describe("quantidade", () => {
  test("inteiro sai sem casas decimais", () => {
    assert.equal(quantity(2), "2");
    assert.equal(quantity(2, "UN"), "2");
  });

  test("fracao usa virgula e tira zeros a direita", () => {
    assert.equal(quantity(1.5, "KG"), "1,5 kg");
    assert.equal(quantity(1.235, "KG"), "1,235 kg");
    assert.equal(quantity(0.1, null), "0,1");
  });

  test("unidade aparece em minusculo, exceto UN", () => {
    assert.equal(quantity(3, "L"), "3 l");
    assert.equal(quantity(3, ""), "3");
  });
});

describe("meses e porcentagem", () => {
  test("mes e ano com a primeira letra maiuscula", () => {
    assert.match(monthLabel(new Date(2026, 8, 15, 12)), /^Setembro de 2026$/);
  });

  test("nome do mes no meio da frase, em minusculo", () => {
    assert.equal(monthName(new Date(2026, 7, 15, 12)), "agosto");
  });

  test("porcentagem sem casas e sempre positiva", () => {
    assert.match(percent(0.1234), /^12\s?%$/);
    assert.match(percent(-0.25), /^25\s?%$/);
  });
});
