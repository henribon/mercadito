/**
 * Carregado antes dos testes (`node --import`). Troca modulos do Next.js, que
 * dependem do runtime do servidor ou do navegador, por stubs controlaveis.
 *
 * Usa o hook sincrono de `module.registerHooks`, que vale tanto para `import`
 * quanto para `require`: o tsx compila os arquivos deste projeto como CommonJS
 * (o package.json nao declara "type": "module"), e um hook assincrono de ESM
 * nao enxergaria esses `require`.
 */
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

// O tsx le o tsconfig de tests/ (que estende o da raiz) para usar o JSX automatico.
process.env.TSX_TSCONFIG_PATH ??= fileURLToPath(new URL("../tsconfig.json", import.meta.url));

// Valores falsos para o app inicializar nos testes. Nenhum teste conecta num
// banco de verdade: o pool e redirecionado para o PGlite (tests/support/db.ts).
process.env.DATABASE_URL ??= "postgresql://teste:teste@localhost:5432/teste";
process.env.BETTER_AUTH_SECRET ??= "segredo-de-teste-com-tamanho-suficiente-0123456789";
process.env.BETTER_AUTH_URL ??= "http://localhost:3000";

const STUBS = {
  "next/headers": "./stubs/next-headers.ts",
  "next/navigation": "./stubs/next-navigation.tsx",
  "next/link": "./stubs/next-link.tsx",
  "next/image": "./stubs/next-image.tsx",
  "server-only": "./stubs/empty.ts",
  "client-only": "./stubs/empty.ts",
};

// `fetch` global que delega ao fetch de teste, quando um teste instala um
// (tests/support/api.ts). O cliente do Better Auth guarda o fetch ao carregar,
// antes de qualquer teste rodar, entao o delegado precisa existir desde ja.
const fetchReal = globalThis.fetch;
globalThis.fetch = (entrada, init) => (globalThis.__fetchDeTeste ?? fetchReal)(entrada, init);

registerHooks({
  resolve(specifier, context, nextResolve) {
    // Folhas de estilo nao tem o que testar: qualquer .css vira modulo vazio.
    const stub = STUBS[specifier] ?? (specifier.endsWith(".css") ? "./stubs/empty.ts" : undefined);
    if (stub) {
      return {
        url: new URL(stub, import.meta.url).href,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});
