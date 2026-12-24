/**
 * ia.vek economia de dados (c), desenho 3104248c (verde de desenho da Lupa 010106; Lupa 010018/010023): a rede de
 * segurança do quadro deixa de baixar o quadro INTEIRO a cada 45 s.
 *
 * Os três vão juntos (no mesmo commit):
 *   1. a chave ESTÁVEL do quadro (o timer não recomeça a cada render);
 *   2. a assinatura LEVE no servidor (`?so=assinatura`, a mesma rota, a mesma sessão, os mesmos filtros);
 *   3. o intervalo de minutos (INTERVALO_DA_REDE_DO_QUADRO_MS).
 *
 * O TIMER: com um re-render a cada 30 s (o que a medida zero mediu na /app/pipelines/<funil>), a rede TEM de disparar
 * no intervalo configurado. Controle VERMELHO: o código da base (b24a6a187) não dispara a assinatura (não a tem) e,
 * com a chave instável, o timer de minutos recomeça antes de disparar.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { assinaturaDosLeads, INTERVALO_DA_REDE_DO_QUADRO_MS } from "@/lib/kanban/assinatura-do-quadro";

const get = vi.hoisted(() => vi.fn());
// A ref da última entrega é ESTÁVEL no hook de verdade (useRef); um objeto novo por render recriaria o `verificar`.
const ultimaEntrega = vi.hoisted(() => ({ current: null }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get } }));
vi.mock("@/hooks/realtime/useRealtimeChannel", () => ({
  useRealtimeChannel: () => ({ status: "SUBSCRIBED", ultimaEntrega }),
}));
vi.mock("@/lib/iavek/vez-do-quadro", () => ({ liberarDepoisDoQuadro: () => {} }));

import { useBoard } from "@/hooks/kanban/useBoard";

const LEADS = [
  { id: "l1", contact_id: null, stage_id: "s1", updated_at: "2026-12-24T01:00:00.000Z" },
  { id: "l2", contact_id: null, stage_id: "s1", updated_at: "2026-12-24T02:00:00.000Z" },
];
const QUADRO = { pipeline: { id: "p1", organization_id: "o1", settings: null }, stages: [], leads: LEADS };

/** O que o servidor diz da assinatura; `null` = a rota leve falha. */
let assinaturaDoServidor: string | null = assinaturaDosLeads(LEADS);
const ehAssinatura = (url: unknown) => String(url).includes("so=assinatura");
const quadrosInteiros = () => get.mock.calls.filter(([u]) => !ehAssinatura(u)).length;
const assinaturas = () => get.mock.calls.filter(([u]) => ehAssinatura(u)).length;

function montar(opcoes?: Parameters<typeof useBoard>[1]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return renderHook(({ n }: { n: number }) => (void n, useBoard("p1", opcoes)), { wrapper, initialProps: { n: 0 } });
}

/** Avança `ms` re-renderizando a cada 30 s, como a tela medida (algo redesenha a cada ~30 s). */
async function passarComRedesenho(r: ReturnType<typeof montar>, ms: number) {
  let n = 1;
  for (let t = 0; t < ms; t += 30_000) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(Math.min(30_000, ms - t));
    });
    r.rerender({ n: n++ });
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  assinaturaDoServidor = assinaturaDosLeads(LEADS);
  get.mockImplementation(async (url: string) => {
    if (ehAssinatura(url)) {
      if (assinaturaDoServidor === null) throw new Error("rota leve fora");
      return { data: { assinatura: assinaturaDoServidor } };
    }
    return { data: QUADRO };
  });
});
afterEach(() => {
  vi.useRealTimers();
  get.mockReset();
});

describe("(c) o timer da rede do quadro, com re-render a cada 30 s", () => {
  it("o intervalo é de minutos (2-5 min do desenho)", () => {
    expect(INTERVALO_DA_REDE_DO_QUADRO_MS).toBeGreaterThanOrEqual(120_000);
    expect(INTERVALO_DA_REDE_DO_QUADRO_MS).toBeLessThanOrEqual(300_000);
  });

  it("DISPARA no intervalo: 1 assinatura leve a cada intervalo, e 0 quadro inteiro se nada mudou", async () => {
    const r = montar();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(quadrosInteiros()).toBe(1); // a abertura da tela
    await passarComRedesenho(r, INTERVALO_DA_REDE_DO_QUADRO_MS * 3 + 1_000);
    expect(assinaturas()).toBe(3);
    expect(quadrosInteiros()).toBe(1);
  });

  it("antes do intervalo NÃO pergunta nada (os 45 s de antes acabaram)", async () => {
    const r = montar();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    await passarComRedesenho(r, INTERVALO_DA_REDE_DO_QUADRO_MS - 1_000);
    expect(assinaturas()).toBe(0);
    expect(quadrosInteiros()).toBe(1);
  });

  it("a assinatura do servidor DIVERGE: relê o quadro inteiro UMA vez", async () => {
    const r = montar();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    assinaturaDoServidor = "3:2026-12-24T03:00:00.000Z";
    await passarComRedesenho(r, INTERVALO_DA_REDE_DO_QUADRO_MS + 1_000);
    expect(assinaturas()).toBe(1);
    expect(quadrosInteiros()).toBe(2);
  });

  it("a rota leve FALHA: relê o quadro inteiro, como antes (curar vem antes de economizar)", async () => {
    const r = montar();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    assinaturaDoServidor = null;
    await passarComRedesenho(r, INTERVALO_DA_REDE_DO_QUADRO_MS + 1_000);
    expect(assinaturas()).toBe(1);
    expect(quadrosInteiros()).toBe(2);
  });

  it("a carteira pergunta a assinatura com os MESMOS parâmetros do quadro (escopo e ver como)", async () => {
    const r = montar({ escopo: "carteira", verComo: "vendedor" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    await passarComRedesenho(r, INTERVALO_DA_REDE_DO_QUADRO_MS + 1_000);
    const urls = get.mock.calls.map(([u]) => String(u));
    expect(urls).toContain("/api/v1/pipelines/p1/board?escopo=carteira&ver_como=vendedor");
    expect(urls).toContain("/api/v1/pipelines/p1/board?escopo=carteira&ver_como=vendedor&so=assinatura");
  });

  it("a VOLTA À ABA relê o quadro inteiro, como antes (a assinatura não vê a mudança só da conversa)", async () => {
    let visivel: "visible" | "hidden" = "visible";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visivel });
    montar();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    visivel = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    visivel = "visible";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(assinaturas()).toBe(0);
    expect(quadrosInteiros()).toBe(2);
  });
});
