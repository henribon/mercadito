import { auth } from "../../src/lib/auth.ts";

/**
 * A API do Better Auth com o tipo solto, para os testes.
 *
 * Os endpoints dos plugins do app (codigo, senha, link) tem corpo e cabecalhos
 * tipados de um jeito que uma chamada de teste nao satisfaz, e o tipo estrito
 * so atrapalha. O que os testes checam e a resposta de verdade. Use este objeto
 * em vez de `auth.api` quando um teste chamar um endpoint.
 */
export const authApi = auth.api as unknown as Record<
  string,
  (pedido?: Record<string, unknown>) => Promise<any>
>;
