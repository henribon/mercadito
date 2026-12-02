import type { AnchorHTMLAttributes, ReactNode } from "react";

type Props = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
  href: string | { pathname?: string };
  children?: ReactNode;
  prefetch?: boolean;
  replace?: boolean;
};

export default function Link({ href, children, prefetch: _p, replace: _r, ...rest }: Props) {
  const url = typeof href === "string" ? href : (href.pathname ?? "/");
  return (
    <a href={url} {...rest}>
      {children}
    </a>
  );
}
