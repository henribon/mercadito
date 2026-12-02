import "./support/dom.ts";
import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { BrowserQRCodeReader } from "@zxing/browser";

import {
  centerSquare,
  createQrDetector,
  photoRegions,
  prefersPhotoCapture,
  readQrFromPhoto,
  requestContinuousFocus,
} from "../src/lib/qr-camera.ts";

/**
 * A camera e a foto, sem camera nem foto de verdade. O que muda entre os
 * aparelhos e trocado por fakes: o BarcodeDetector nativo, o createImageBitmap,
 * o contexto do canvas e o decodificador do ZXing (que so le pixels reais).
 */

const LINK = "https://www.nfce.fazenda.sp.gov.br/qrcode?p=35111";

type Trocado = () => void;
const restauracoes: Trocado[] = [];

/** Troca uma propriedade global e devolve como desfazer. */
function trocar(alvo: object, nome: string, valor: unknown): void {
  const original = Reflect.getOwnPropertyDescriptor(alvo, nome);
  Object.defineProperty(alvo, nome, { configurable: true, writable: true, value: valor });
  restauracoes.push(() => {
    if (original) Object.defineProperty(alvo, nome, original);
    else Reflect.deleteProperty(alvo, nome);
  });
}

afterEach(() => {
  while (restauracoes.length) restauracoes.pop()?.();
});

/** Um BarcodeDetector nativo com as formas e leituras dadas. */
function detectorNativo(opcoes: {
  formatos?: string[] | null;
  leituras?: { rawValue: string }[];
  falha?: boolean;
  construtorFalha?: boolean;
}) {
  const ctor = class {
    constructor() {
      if (opcoes.construtorFalha) throw new Error("nao construi");
    }
    static getSupportedFormats() {
      return opcoes.formatos === null
        ? Promise.reject(new Error("sem lista"))
        : Promise.resolve(opcoes.formatos ?? ["qr_code"]);
    }
    detect() {
      if (opcoes.falha) return Promise.reject(new Error("detector quebrou"));
      return Promise.resolve(opcoes.leituras ?? []);
    }
  };
  trocar(globalThis, "BarcodeDetector", ctor);
}

/** Um canvas que aceita desenho e nao decodifica nada, como o jsdom sem pixels. */
function canvasSemPixels() {
  const proto = Object.getPrototypeOf(document.createElement("canvas"));
  const contexto = { drawImage() {}, imageSmoothingQuality: "low" };
  trocar(proto, "getContext", () => contexto);
}

/** O ZXing responde com este texto, como se tivesse achado o QR no quadro. */
function zxingAcha(texto: string | null) {
  const proto = BrowserQRCodeReader.prototype as unknown as Record<string, unknown>;
  trocar(proto, "decodeFromCanvas", () => {
    if (texto === null) throw new Error("NotFoundException");
    return { getText: () => texto };
  });
}

function foto(largura: number, altura: number, fechada: { value: boolean }) {
  trocar(globalThis, "createImageBitmap", async () => ({
    width: largura,
    height: altura,
    close: () => {
      fechada.value = true;
    },
  }));
}

describe("centerSquare", () => {
  test("recorta o quadrado do meio de um quadro deitado", () => {
    assert.deepEqual(centerSquare(1920, 1080), { x: 420, y: 0, size: 1080 });
  });

  test("recorta o quadrado do meio de um quadro em pe", () => {
    assert.deepEqual(centerSquare(1080, 1920), { x: 0, y: 420, size: 1080 });
  });

  test("um quadro quadrado fica inteiro", () => {
    assert.deepEqual(centerSquare(500, 500), { x: 0, y: 0, size: 500 });
  });

  test("dimensoes invalidas nao tem quadrado", () => {
    assert.equal(centerSquare(0, 1080), null);
    assert.equal(centerSquare(1920, -1), null);
    assert.equal(centerSquare(Number.NaN, 1080), null);
    assert.equal(centerSquare(1920, Number.POSITIVE_INFINITY), null);
  });
});

describe("photoRegions", () => {
  test("foto sem dimensao nao tem tentativa", () => {
    assert.deepEqual(photoRegions(0, 0), []);
  });

  test("foto pequena basta com a imagem inteira", () => {
    assert.deepEqual(photoRegions(800, 600), [
      { x: 0, y: 0, width: 800, height: 600, outWidth: 800, outHeight: 600 },
    ]);
  });

  test("foto grande tenta a imagem inteira, o quadrado do meio e a metade central, cada vez com mais detalhe", () => {
    const regioes = photoRegions(4032, 3024);

    assert.equal(regioes.length, 3);
    assert.deepEqual(regioes[0], {
      x: 0,
      y: 0,
      width: 4032,
      height: 3024,
      outWidth: 1600,
      outHeight: 1200,
    });
    assert.deepEqual(regioes[1], {
      x: 504,
      y: 0,
      width: 3024,
      height: 3024,
      outWidth: 1600,
      outHeight: 1600,
    });
    assert.deepEqual(regioes[2], {
      x: 1260,
      y: 756,
      width: 1512,
      height: 1512,
      outWidth: 1512,
      outHeight: 1512,
    });
  });
});

describe("prefersPhotoCapture", () => {
  test("iPhone, iPad e iPod usam a foto", () => {
    assert.equal(prefersPhotoCapture({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)" }), true);
    assert.equal(prefersPhotoCapture({ userAgent: "Mozilla/5.0 (iPad; CPU OS 18_0)" }), true);
    assert.equal(prefersPhotoCapture({ userAgent: "Mozilla/5.0 (iPod touch)" }), true);
  });

  test("iPadOS que se apresenta como Mac e reconhecido pelo toque", () => {
    const ipados = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
    assert.equal(prefersPhotoCapture({ userAgent: ipados, maxTouchPoints: 5 }), true);
    assert.equal(prefersPhotoCapture({ userAgent: ipados, maxTouchPoints: 0 }), false);
    assert.equal(prefersPhotoCapture({ userAgent: ipados, maxTouchPoints: 1 }), false);
    assert.equal(prefersPhotoCapture({ userAgent: ipados }), false);
  });

  test("Android e computador comum usam a camera ao vivo", () => {
    assert.equal(prefersPhotoCapture({ userAgent: "Mozilla/5.0 (Linux; Android 14)" }), false);
  });
});

describe("requestContinuousFocus", () => {
  function track(capacidades: unknown, aplicar?: () => Promise<void>) {
    const chamadas: unknown[] = [];
    const faixa = {
      getCapabilities: capacidades === undefined ? undefined : () => capacidades,
      applyConstraints: async (restricoes: unknown) => {
        chamadas.push(restricoes);
        if (aplicar) await aplicar();
      },
    };
    return { faixa: faixa as unknown as MediaStreamTrack, chamadas };
  }

  test("pede foco continuo quando o aparelho oferece", async () => {
    const { faixa, chamadas } = track({ focusMode: ["manual", "continuous"] });

    await requestContinuousFocus(faixa);

    assert.deepEqual(chamadas, [{ advanced: [{ focusMode: "continuous" }] }]);
  });

  test("sem foco continuo, nao pede nada", async () => {
    const { faixa, chamadas } = track({ focusMode: ["manual"] });

    await requestContinuousFocus(faixa);

    assert.equal(chamadas.length, 0);
  });

  test("sem getCapabilities ou sem focusMode, nao pede nada", async () => {
    const semCapacidades = track(undefined);
    await requestContinuousFocus(semCapacidades.faixa);
    assert.equal(semCapacidades.chamadas.length, 0);

    const semFoco = track({});
    await requestContinuousFocus(semFoco.faixa);
    assert.equal(semFoco.chamadas.length, 0);
  });

  test("constraint recusada ou capacidade que quebra nao derruba a camera", async () => {
    const recusada = track({ focusMode: ["continuous"] }, async () => {
      throw new Error("OverconstrainedError");
    });
    await requestContinuousFocus(recusada.faixa);
    assert.equal(recusada.chamadas.length, 1);

    const quebrada = {
      getCapabilities: () => {
        throw new Error("track encerrada");
      },
    } as unknown as MediaStreamTrack;
    await requestContinuousFocus(quebrada);
  });
});

describe("createQrDetector", () => {
  test("usa o BarcodeDetector nativo quando o aparelho tem um", async () => {
    detectorNativo({ leituras: [{ rawValue: `  ${LINK}  ` }] });

    const detector = await createQrDetector();

    assert.equal(detector.kind, "native");
    assert.equal(await detector.detect({} as HTMLVideoElement), LINK);
  });

  test("leitura nativa sem texto devolve null", async () => {
    detectorNativo({ leituras: [{ rawValue: "   " }] });

    const detector = await createQrDetector();

    assert.equal(await detector.detect({} as HTMLVideoElement), null);
  });

  test("detector nativo sem QR Code entre os formatos cai no ZXing", async () => {
    detectorNativo({ formatos: ["aztec"] });

    assert.equal((await createQrDetector()).kind, "zxing");
  });

  test("detector que nao consegue listar os formatos cai no ZXing", async () => {
    detectorNativo({ formatos: null });

    assert.equal((await createQrDetector()).kind, "zxing");
  });

  test("detector que nao constroi cai no ZXing", async () => {
    detectorNativo({ construtorFalha: true });

    assert.equal((await createQrDetector()).kind, "zxing");
  });

  test("sem detector nativo, o ZXing le o quadrado central do video", async () => {
    canvasSemPixels();
    zxingAcha(LINK);

    const detector = await createQrDetector();
    assert.equal(detector.kind, "zxing");
    assert.equal(
      await detector.detect({ videoWidth: 1920, videoHeight: 1080 } as HTMLVideoElement),
      LINK,
    );
  });

  test("video sem dimensao ainda nao tem o que ler", async () => {
    const detector = await createQrDetector();

    assert.equal(await detector.detect({ videoWidth: 0, videoHeight: 0 } as HTMLVideoElement), null);
  });

  test("sem contexto de canvas, o ZXing devolve null em vez de quebrar", async () => {
    const proto = Object.getPrototypeOf(document.createElement("canvas"));
    trocar(proto, "getContext", () => null);
    zxingAcha(LINK);

    const detector = await createQrDetector();

    assert.equal(
      await detector.detect({ videoWidth: 640, videoHeight: 480 } as HTMLVideoElement),
      null,
    );
  });

  test("video grande demais e reduzido antes de ir para o ZXing", async () => {
    canvasSemPixels();
    const tamanhos: number[] = [];
    const proto = BrowserQRCodeReader.prototype as unknown as Record<string, unknown>;
    trocar(proto, "decodeFromCanvas", (canvas: HTMLCanvasElement) => {
      tamanhos.push(canvas.width);
      throw new Error("NotFoundException");
    });

    const detector = await createQrDetector();
    await detector.detect({ videoWidth: 3840, videoHeight: 2160 } as HTMLVideoElement);

    assert.deepEqual(tamanhos, [1080]);
  });
});

describe("readQrFromPhoto", () => {
  test("le o QR com o detector nativo e fecha a imagem", async () => {
    const fechada = { value: false };
    foto(800, 600, fechada);
    detectorNativo({ leituras: [{ rawValue: LINK }] });

    assert.equal(await readQrFromPhoto(new Blob(["x"])), LINK);
    assert.equal(fechada.value, true);
  });

  test("sem QR no nativo, o ZXing procura nas tentativas da foto", async () => {
    const fechada = { value: false };
    foto(4032, 3024, fechada);
    canvasSemPixels();
    zxingAcha(null);

    assert.equal(await readQrFromPhoto(new Blob(["x"])), null);
    assert.equal(fechada.value, true);
  });

  test("o ZXing acha o QR numa das tentativas", async () => {
    const fechada = { value: false };
    foto(4032, 3024, fechada);
    canvasSemPixels();
    zxingAcha(LINK);

    assert.equal(await readQrFromPhoto(new Blob(["x"])), LINK);
    assert.equal(fechada.value, true);
  });

  test("detector nativo que quebra nao impede a leitura pelo ZXing", async () => {
    foto(800, 600, { value: false });
    detectorNativo({ falha: true });
    canvasSemPixels();
    zxingAcha(LINK);

    assert.equal(await readQrFromPhoto(new Blob(["x"])), LINK);
  });

  test("foto que o navegador nao abre e um erro para quem chamou", async () => {
    trocar(globalThis, "createImageBitmap", async () => {
      throw new Error("formato nao suportado");
    });

    await assert.rejects(readQrFromPhoto(new Blob(["x"])), /formato nao suportado/);
  });
});
