/**
 * Stub de `next/headers`. Fora do Next nao ha request: o teste define os
 * cabecalhos da "requisicao atual" com setRequestHeaders().
 */
let current = new Headers();

export function setRequestHeaders(init: Record<string, string> = {}): void {
  current = new Headers(init);
}

export async function headers(): Promise<Headers> {
  return current;
}
