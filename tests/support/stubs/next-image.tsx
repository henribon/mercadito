import type { ImgHTMLAttributes } from "react";

type Props = Omit<ImgHTMLAttributes<HTMLImageElement>, "src"> & {
  src: string | { src: string };
  fill?: boolean;
  priority?: boolean;
};

export default function Image({ src, fill: _fill, priority: _priority, ...rest }: Props) {
  const url = typeof src === "string" ? src : src.src;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={url} alt={rest.alt ?? ""} {...rest} />;
}
