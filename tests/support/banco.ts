import type { PGlite } from "@electric-sql/pglite";
import { setRequestHeaders } from "./stubs/next-headers.ts";

import { aguardarConsultas, createTestDatabase, routePoolTo } from "./db.ts";
import {
  HENRI,
  HENRI_EMAIL,
  seedHouseholds,
  seedUsers,
  setPassword,
  signInWithPassword,
} from "./fixtures.ts";

export type Banco = { db: PGlite; fechar: () => Promise<void> };

/**
 * Banco zerado, com as contas de exemplo e o Henri logado. Com `casa`, ele ja
 * esta na casa "Nossa casa"; sem, o app mostra a tela de criar ou entrar.
 *
 * Quem chama deve fechar com `fechar()`: ele devolve o pool de producao e
 * encerra o PGlite.
 */
export async function bancoComLogin({ casa = true }: { casa?: boolean } = {}): Promise<Banco> {
  const db = await createTestDatabase();
  const restore = routePoolTo(db);

  await seedUsers(db);
  if (casa) await seedHouseholds(db);
  await setPassword(db, HENRI);
  setRequestHeaders({ cookie: await signInWithPassword(HENRI_EMAIL) });

  return {
    db,
    fechar: async () => {
      // Componentes podem seguir buscando dados depois do teste: espera antes de soltar o banco.
      await aguardarConsultas();
      restore();
      await db.close();
    },
  };
}
