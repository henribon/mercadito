/**
 * Um servidor de mentira para os endpoints de codigo e senha, trocado no
 * `fetch` global. Os clientes (`pin-client`, `password-client`) sao so fetch: o
 * que importa para a tela e a sequencia de respostas, entao o estado mora aqui
 * e cada rota aplica a mesma mudanca que a rota real faria.
 */

declare global {
  /** Fetch de teste, delegado por tests/support/register.mjs. */
  // eslint-disable-next-line no-var
  var __fetchDeTeste: typeof fetch | undefined;
}

export type EstadoCodigo = { configurado: boolean; aparelhoAtivo: boolean };
export type EstadoSenha = { configurada: boolean };

export type EstadoAparelho = { reconhecido: boolean; nome: string | null };
export type Credenciais = { email: string; senha: string };

export type Api = {
  codigo: EstadoCodigo;
  senha: EstadoSenha;
  /** A tela de login pergunta se este navegador ja tem um codigo cadastrado. */
  aparelho: EstadoAparelho;
  /** O codigo que o servidor aceita no login; null = nenhum, todo codigo e recusado. */
  pinAceito: string | null;
  /** A unica conta que o servidor aceita no login por senha. */
  credenciais: Credenciais | null;
  /** Erro devolvido pelo envio do link de acesso (Better Auth). */
  magicLink: { erro: { status: number; message: string } | null };
  /** Quando true, a proxima chamada falha de conexao, como um celular sem sinal. */
  offline: boolean;
  /** Cada chamada como "METODO /caminho", o corpo e os cabecalhos enviados. */
  chamadas: { rota: string; corpo: unknown; cabecalhos: Record<string, string> }[];
  /** A proxima resposta vira erro com este status, mensagem e codigo. Some depois de uma chamada. */
  proxima: { status: number; message: string; code?: string } | null;
  /** Rotas extras de um teste ("METODO /caminho" -> resposta), somadas as padrao. */
  rotas: Record<string, (corpo: unknown) => Resposta>;
  restaurar: () => void;
};

type Resposta = { status?: number; body?: unknown };

export function instalarApi(inicial?: {
  codigo?: EstadoCodigo;
  senha?: EstadoSenha;
  aparelho?: EstadoAparelho;
  pinAceito?: string | null;
  credenciais?: Credenciais | null;
}): Api {
  const api: Api = {
    codigo: inicial?.codigo ?? { configurado: false, aparelhoAtivo: false },
    senha: inicial?.senha ?? { configurada: false },
    aparelho: inicial?.aparelho ?? { reconhecido: false, nome: null },
    pinAceito: inicial?.pinAceito ?? null,
    credenciais: inicial?.credenciais ?? null,
    magicLink: { erro: null },
    offline: false,
    chamadas: [],
    proxima: null,
    rotas: {},
    restaurar: () => {
      globalThis.__fetchDeTeste = undefined;
    },
  };

  const rotas: Record<string, (corpo: unknown) => Resposta> = {
    "GET /api/auth/codigo/status": () => ({ body: { ...api.codigo } }),
    "POST /api/auth/codigo/definir": () => {
      api.codigo = { configurado: true, aparelhoAtivo: true };
      return { body: { status: true } };
    },
    "POST /api/auth/codigo/ativar": () => {
      api.codigo = { ...api.codigo, aparelhoAtivo: true };
      return { body: { status: true } };
    },
    "POST /api/auth/codigo/remover": () => {
      api.codigo = { configurado: false, aparelhoAtivo: false };
      return { body: { status: true } };
    },
    "GET /api/auth/senha/status": () => ({ body: { ...api.senha } }),
    "POST /api/auth/senha/definir": () => {
      api.senha = { configurada: true };
      return { body: { status: true } };
    },
    "POST /api/auth/senha/remover": () => {
      api.senha = { configurada: false };
      return { body: { status: true } };
    },
    "POST /api/auth/sign-out": () => ({ body: { success: true } }),
    "GET /api/auth/codigo/aparelho": () => ({ body: { ...api.aparelho } }),
    "POST /api/auth/codigo/entrar": (corpo) => {
      const pin = (corpo as { pin?: string } | undefined)?.pin;
      if (api.pinAceito !== null && pin === api.pinAceito) return { body: { status: true } };
      return { status: 401, body: { message: "Código errado.", code: "CODIGO_ERRADO" } };
    },
    "POST /api/auth/senha/entrar": (corpo) => {
      const { email, senha } = (corpo ?? {}) as Partial<Credenciais>;
      if (api.credenciais && email === api.credenciais.email && senha === api.credenciais.senha) {
        return { body: { status: true } };
      }
      return { status: 401, body: { message: "E-mail ou senha não conferem.", code: "SENHA_ERRADA" } };
    },
    "POST /api/auth/sign-in/magic-link": () => {
      const erro = api.magicLink.erro;
      if (erro) return { status: erro.status, body: { message: erro.message } };
      return { body: { status: true } };
    },
  };

  globalThis.__fetchDeTeste = (async (entrada: string | URL | Request, init?: RequestInit) => {
    const alvo = entrada instanceof Request ? entrada.url : String(entrada);
    const caminho = new URL(alvo, "https://mercadito.test").pathname;
    const metodo = entrada instanceof Request ? entrada.method : (init?.method ?? "GET");
    const rota = `${metodo} ${caminho}`;
    const corpo = init?.body ? JSON.parse(String(init.body)) : undefined;
    const cabecalhos = Object.fromEntries(
      new Headers(entrada instanceof Request ? entrada.headers : init?.headers).entries(),
    );
    api.chamadas.push({ rota, corpo, cabecalhos });

    if (api.offline) {
      api.offline = false;
      throw new TypeError("fetch failed");
    }

    if (api.proxima) {
      const { status, message, code } = api.proxima;
      api.proxima = null;
      return json(status, { message, code });
    }

    const handler = api.rotas[rota] ?? rotas[rota];
    if (!handler) return json(404, { message: "Rota desconhecida." });

    const { status = 200, body } = handler(corpo);
    return json(status, body);
  }) as typeof fetch;

  return api;
}

function json(status: number, corpo: unknown): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { "content-type": "application/json" },
  });
}
