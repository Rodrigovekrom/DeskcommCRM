import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn(async (_url: string) => ({ data: { ativo: true, leads: {} } }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: (u: string) => get(u) } }));
import { ASSENTAR_MS, useCamposQueFaltam } from "@/components/iavek/CamposObrigatorios";
import { apiTranscriptionProvider } from "@/lib/messaging/media/transcription";

describe("CRM-531: o Assumir pede os obrigatórios uma vez só", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    get.mockClear();
  });
  afterEach(() => vi.useRealTimers());
  const montar = () => {
    const qc = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    return renderHook(({ id, v }) => useCamposQueFaltam([id], v), { wrapper, initialProps: { id: "a", v: "1" } });
  };
  const passar = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it("três mudanças seguidas do lead = 1 pedido, e a última versão é a pedida", async () => {
    const h = montar();
    await passar(0);
    expect(get).toHaveBeenCalledTimes(1);
    for (const v of ["2", "3", "4"]) {
      h.rerender({ id: "a", v });
      await passar(300);
    }
    expect(get).toHaveBeenCalledTimes(1);
    await passar(ASSENTAR_MS);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("trocar de lead pede na hora, uma vez", async () => {
    const h = montar();
    await passar(0);
    h.rerender({ id: "b", v: "9" });
    await passar(0);
    expect(get).toHaveBeenCalledTimes(2);
    expect(get.mock.calls.at(-1)?.[0]).toContain("ids=b");
    await passar(ASSENTAR_MS * 2);
    expect(get).toHaveBeenCalledTimes(2);
  });
});

describe("CRM-496: a transcrição espera quando o provedor pede calma", () => {
  const r = (status: number, retry?: string) =>
    new Response(JSON.stringify({ text: "oi" }), { status, headers: retry ? { "retry-after": retry } : {} });
  const rodar = async (respostas: Response[]) => {
    const f = vi.fn(async () => respostas.shift()!);
    const esperas: number[] = [];
    const p = apiTranscriptionProvider({ apiKey: "chave-da-prova" }, f as unknown as typeof fetch, async (ms) => void esperas.push(ms));
    const saida = await p.transcribe(Buffer.from([1]), "audio/ogg").catch((e: Error) => e.message);
    return { saida, esperas, pedidos: f.mock.calls.length };
  };
  it("429 e depois 200: espera o Retry-After (com teto) ou o padrão, e devolve o texto", async () => {
    expect(await rodar([r(429, "3"), r(200)])).toEqual({ saida: "oi", esperas: [3000], pedidos: 2 });
    expect(await rodar([r(429, "600"), r(429), r(200)])).toEqual({ saida: "oi", esperas: [8000, 5000], pedidos: 3 });
  });
  it("sempre 429: desiste depois de 3 pedidos, e o erro sobe para a fila tentar mais tarde", async () => {
    expect(await rodar([r(429), r(429), r(429)])).toEqual({ saida: "transcription_429", esperas: [2000, 5000], pedidos: 3 });
  });
  it("outro erro não espera", async () => {
    expect(await rodar([r(401)])).toEqual({ saida: "transcription_401", esperas: [], pedidos: 1 });
  });
});
