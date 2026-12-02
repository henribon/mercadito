/**
 * Stub de `next/navigation`. Os testes trocam `navigation` para observar as
 * chamadas (push/replace/refresh) e controlar a URL e os parametros.
 */
export const navigation = {
  pathname: "/",
  search: "",
  /** Parametros da rota dinamica, como `/historico/[id]`. */
  params: {} as Record<string, string>,
  push: (..._args: unknown[]) => {},
  replace: (..._args: unknown[]) => {},
  refresh: () => {},
  back: () => {},
};

// O roteador real tem identidade estavel entre renderizacoes. Um objeto novo a
// cada chamada faria o AppProvider rebuscar os dados em loop.
const router = {
  push: (href: string) => navigation.push(href),
  replace: (href: string) => navigation.replace(href),
  refresh: () => navigation.refresh(),
  back: () => navigation.back(),
  forward: () => {},
  prefetch: () => {},
};

export function useRouter() {
  return router;
}

export function usePathname() {
  return navigation.pathname;
}

export function useSearchParams() {
  return new URLSearchParams(navigation.search);
}

export function useParams() {
  return navigation.params;
}

export function redirect(url: string): never {
  throw new Error(`NEXT_REDIRECT:${url}`);
}

export function notFound(): never {
  throw new Error("NEXT_NOT_FOUND");
}
