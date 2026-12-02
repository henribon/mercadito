import { EventEmitter } from "node:events";
import https from "node:https";

/**
 * Troca o `https.get` do Node por um roteador de respostas falsas. Serve para
 * testar a rota da NFC-e sem falar com a SEFAZ de verdade: o portal.ts chama
 * `https.get` no momento da consulta, entao a troca vale para aquele pedido.
 */

export type FakeResponse =
  | { status: number; body: string; contentType?: string; location?: string }
  | { error: Error };

type Handler = (url: URL) => FakeResponse;

export function installFakeHttps(handler: Handler): () => void {
  const original = https.get;

  (https as unknown as { get: unknown }).get = (
    url: string | URL,
    _options: unknown,
    callback: (response: EventEmitter & Record<string, unknown>) => void,
  ) => {
    const request = new EventEmitter() as EventEmitter & {
      destroy: (error?: Error) => void;
    };
    request.destroy = (error?: Error) => {
      if (error) request.emit("error", error);
    };

    const target = new URL(String(url));
    const answer = handler(target);

    setImmediate(() => {
      if ("error" in answer) {
        request.emit("error", answer.error);
        return;
      }

      const response = new EventEmitter() as EventEmitter & Record<string, unknown>;
      response.statusCode = answer.status;
      response.headers = {
        "content-type": answer.contentType ?? "text/html; charset=utf-8",
        ...(answer.location ? { location: answer.location } : {}),
      };

      callback(response);
      setImmediate(() => {
        response.emit("data", Buffer.from(answer.body, "utf8"));
        response.emit("end");
      });
    });

    return request;
  };

  return () => {
    (https as unknown as { get: unknown }).get = original;
  };
}
