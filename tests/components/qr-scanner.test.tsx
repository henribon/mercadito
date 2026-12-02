import "../support/dom.ts";
import { test, describe, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { QrScanner, describeCameraError } from "../../src/components/QrScanner.tsx";

/**
 * A camera do leitor de QR. Nada de hardware aqui: o `getUserMedia` devolve um
 * fluxo falso, o `video` do jsdom ganha `readyState` e `play` controlados, e o
 * `BarcodeDetector` nativo e trocado por um roteiro.
 */

type Pista = {
  stopped: boolean;
  stop: () => void;
  getCapabilities?: () => unknown;
  applyConstraints?: (constraints: unknown) => Promise<void>;
};

function pista(extra: Partial<Pista> = {}): Pista {
  const p: Pista = {
    stopped: false,
    stop: () => {
      p.stopped = true;
    },
    ...extra,
  };
  return p;
}

function fluxo(pistas: Pista[]): MediaStream {
  return { getTracks: () => pistas, getVideoTracks: () => pistas } as unknown as MediaStream;
}

// Restauracoes pendentes: tudo que trocamos no navegador volta ao fim de cada teste.
const restauracoes: (() => void)[] = [];

/** Troca uma propriedade de um objeto e lembra de devolve-la depois. */
function trocar(alvo: object, nome: string, valor: unknown) {
  const original = Object.getOwnPropertyDescriptor(alvo, nome);
  Object.defineProperty(alvo, nome, { configurable: true, writable: true, value: valor });
  restauracoes.push(() => {
    if (original) Object.defineProperty(alvo, nome, original);
    else delete (alvo as Record<string, unknown>)[nome];
  });
}

/** Simula o video ja com um quadro pronto, sem esperar o navegador. */
function videoPronto() {
  trocar(HTMLMediaElement.prototype, "readyState", 4);
  trocar(HTMLMediaElement.prototype, "play", () => Promise.resolve());
}

/**
 * O jsdom responde `isSecureContext: false` para este endereco. A mensagem de
 * "so funciona em HTTPS" esconderia o que o teste quer ver, entao o contexto
 * e tratado como seguro, salvo quando o teste pede o contrario.
 */
function contextoSeguro() {
  trocar(window, "isSecureContext", true);
}

function camera(getUserMedia: (constraints?: unknown) => Promise<unknown>) {
  trocar(globalThis.navigator, "mediaDevices", { getUserMedia });
}

/** Um BarcodeDetector nativo que responde com a sequencia de leituras dada. */
function leitorNativo(respostas: (string | null)[]) {
  let chamadas = 0;
  class BarcodeDetectorFalso {
    static getSupportedFormats() {
      return Promise.resolve(["qr_code"]);
    }
    detect() {
      const resposta = respostas[Math.min(chamadas, respostas.length - 1)];
      chamadas += 1;
      return Promise.resolve(resposta ? [{ rawValue: resposta }] : []);
    }
  }
  trocar(globalThis, "BarcodeDetector", BarcodeDetectorFalso);
  return () => chamadas;
}

afterEach(() => {
  cleanup();
  while (restauracoes.length) restauracoes.pop()?.();
});

describe("camera do leitor de QR", () => {
  beforeEach(() => contextoSeguro());

  test("sem getUserMedia, mostra a mensagem padrao de camera", async () => {
    trocar(globalThis.navigator, "mediaDevices", undefined);
    render(<QrScanner onResult={() => {}} onCancel={() => {}} />);

    await screen.findByText(/Não consegui abrir a câmera/);
  });

  test("permissao negada pede para liberar o acesso nas configuracoes", async () => {
    camera(() => Promise.reject(Object.assign(new Error("negado"), { name: "NotAllowedError" })));
    render(<QrScanner onResult={() => {}} onCancel={() => {}} />);

    await screen.findByText(/Permissão de câmera negada/);
  });

  test("le o QR, entrega o texto sem espacos e solta a camera", async () => {
    const pistas = [pista()];
    camera(() => Promise.resolve(fluxo(pistas)));
    videoPronto();
    const tentativas = leitorNativo([null, "  https://sefaz.test/qr?p=1  "]);

    const lidos: string[] = [];
    render(<QrScanner onResult={(texto) => lidos.push(texto)} onCancel={() => {}} />);

    await waitFor(() => assert.deepEqual(lidos, ["https://sefaz.test/qr?p=1"]));
    assert.ok(tentativas() >= 2, "o laco tentou de novo depois do quadro sem QR");
    assert.equal(pistas[0].stopped, true, "a track precisa ser parada ao achar o codigo");
  });

  test("enquanto le, mostra a dica de enquadrar depois de alguns segundos", async () => {
    camera(() => Promise.resolve(fluxo([pista()])));
    videoPronto();
    leitorNativo([null]);

    render(<QrScanner onResult={() => {}} onCancel={() => {}} />);

    await screen.findByText(/Aponte para o QR Code do cupom/);
    await screen.findByText(/Nada ainda\. Afaste o celular/, {}, { timeout: 9000 });
  });

  test("cancelar antes da camera abrir devolve o fluxo sem mostrar erro", async () => {
    const pistas = [pista()];
    let liberar: () => void = () => {};
    const esperando = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    camera(() => esperando.then(() => fluxo(pistas)));

    const { unmount } = render(<QrScanner onResult={() => {}} onCancel={() => {}} />);
    unmount();
    liberar();

    await waitFor(() => assert.equal(pistas[0].stopped, true));
  });

  test("foco continuo e pedido na track quando o aparelho o suporta", async () => {
    const aplicados: unknown[] = [];
    const pistas = [
      pista({
        getCapabilities: () => ({ focusMode: ["continuous", "single-shot"] }),
        applyConstraints: (constraints) => {
          aplicados.push(constraints);
          return Promise.resolve();
        },
      }),
    ];
    camera(() => Promise.resolve(fluxo(pistas)));
    videoPronto();
    leitorNativo(["https://sefaz.test/qr?p=2"]);

    render(<QrScanner onResult={() => {}} onCancel={() => {}} />);

    await waitFor(() => assert.equal(aplicados.length, 1));
    assert.deepEqual(aplicados[0], { advanced: [{ focusMode: "continuous" }] });
  });

  test("falha ao iniciar o video vira erro na tela", async () => {
    camera(() => Promise.resolve(fluxo([pista()])));
    trocar(HTMLMediaElement.prototype, "play", () => Promise.reject(new Error("sem video")));

    render(<QrScanner onResult={() => {}} onCancel={() => {}} />);

    await screen.findByText(/Não consegui abrir a câmera/);
  });

  test("trocar o callback nao reinicia a camera no meio da leitura", async () => {
    let pedidos = 0;
    camera(() => {
      pedidos += 1;
      return Promise.resolve(fluxo([pista()]));
    });
    videoPronto();
    leitorNativo([null, null, "https://sefaz.test/qr?p=3"]);

    const primeiro: string[] = [];
    const segundo: string[] = [];
    const { rerender } = render(
      <QrScanner onResult={(texto) => primeiro.push(texto)} onCancel={() => {}} />,
    );
    await screen.findByText(/Aponte para o QR Code/);
    rerender(<QrScanner onResult={(texto) => segundo.push(texto)} onCancel={() => {}} />);

    await waitFor(() => assert.deepEqual(segundo, ["https://sefaz.test/qr?p=3"]));
    assert.deepEqual(primeiro, []);
    assert.equal(pedidos, 1);
  });

  test("o botao de fechar chama onCancel", async () => {
    camera(() => new Promise(() => {}));
    let fechou = 0;
    render(<QrScanner onResult={() => {}} onCancel={() => (fechou += 1)} />);

    fireEvent.click(screen.getByRole("button", { name: "Fechar câmera" }));
    assert.equal(fechou, 1);
  });
});

describe("mensagens de erro da camera", () => {
  test("cada erro conhecido do navegador tem a sua frase", () => {
    assert.match(
      describeCameraError(Object.assign(new Error(), { name: "NotAllowedError" })),
      /Permissão de câmera negada/,
    );
    assert.equal(
      describeCameraError(Object.assign(new Error(), { name: "NotFoundError" })),
      "Nenhuma câmera encontrada neste aparelho.",
    );
    assert.equal(
      describeCameraError(Object.assign(new Error(), { name: "NotReadableError" })),
      "A câmera está sendo usada por outro aplicativo.",
    );
  });

  test("erro desconhecido em pagina segura cai na frase padrao", () => {
    contextoSeguro();
    assert.equal(
      describeCameraError(new Error("outra coisa")),
      "Não consegui abrir a câmera. Você pode colar o link da nota abaixo.",
    );
    assert.equal(
      describeCameraError("nao e erro"),
      "Não consegui abrir a câmera. Você pode colar o link da nota abaixo.",
    );
  });

  test("pagina sem contexto seguro explica que e preciso HTTPS", () => {
    trocar(window, "isSecureContext", false);
    assert.equal(
      describeCameraError(new Error("outra coisa")),
      "A câmera só funciona em HTTPS. Acesse o app pelo endereço seguro.",
    );
  });
});
