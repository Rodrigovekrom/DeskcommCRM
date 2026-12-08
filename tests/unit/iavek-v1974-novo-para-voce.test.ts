/**
 * ia.vek v1.9.74 (caso de 07/12; pergunta 1 ao Rodrigo SEM resposta): o cartão recebido e ainda não aberto aparece no
 * "Não respondidos" de quem o recebeu, atrás da chave IAVEK_NOVO_PARA_VOCE (desligada por padrão).
 */
import { describe, expect, it } from "vitest";

import { aplicarMostrar, naoRespondido } from "@/lib/iavek/filtro-nao-respondidos";
import { ehNovoParaVoce, novoParaVoceDesde, novosParaVoce } from "@/lib/iavek/novo-para-voce";

const EU = "11111111-1111-4111-8111-111111111111";
const OUTRO = "22222222-2222-4222-8222-222222222222";
const DESDE = Date.parse("2026-12-08T00:00:00Z");
const cartao = (over: Partial<{ id: string; status: string; owner_user_id: string | null; assigned_at: string | null }> = {}) => ({
  id: "l1",
  status: "open",
  owner_user_id: EU,
  assigned_at: "2026-12-08T21:16:24Z",
  ...over,
});

describe("a chave", () => {
  it("ausente, vazia ou inválida = desligada", () => {
    expect(novoParaVoceDesde({})).toBeNull();
    expect(novoParaVoceDesde({ IAVEK_NOVO_PARA_VOCE: "" })).toBeNull();
    expect(novoParaVoceDesde({ IAVEK_NOVO_PARA_VOCE: "sim" })).toBeNull();
  });
  it("um instante ISO liga, a partir dele", () => {
    expect(novoParaVoceDesde({ IAVEK_NOVO_PARA_VOCE: "2026-12-08T00:00:00Z" })).toBe(DESDE);
  });
});

describe("a regra", () => {
  it("o caso de 07/12: recebido e nunca aberto pela dona = novo", () => {
    expect(ehNovoParaVoce(cartao(), EU, DESDE, null)).toBe(true);
  });
  it("aberto DEPOIS de chegar = não é mais novo; aberto ANTES (quando era de outro) = segue novo", () => {
    expect(ehNovoParaVoce(cartao(), EU, DESDE, "2026-12-08T21:20:00Z")).toBe(false);
    expect(ehNovoParaVoce(cartao(), EU, DESDE, "2026-12-08T20:00:00Z")).toBe(true);
  });
  it("só para a DONA, só aberto, só recebido depois da chave", () => {
    expect(ehNovoParaVoce(cartao({ owner_user_id: OUTRO }), EU, DESDE, null)).toBe(false);
    expect(ehNovoParaVoce(cartao({ status: "won" }), EU, DESDE, null)).toBe(false);
    expect(ehNovoParaVoce(cartao({ assigned_at: "2026-12-01T10:00:00Z" }), EU, DESDE, null)).toBe(false);
    expect(ehNovoParaVoce(cartao({ assigned_at: null }), EU, DESDE, null)).toBe(false);
  });
});

describe("o filtro", () => {
  const respondido = {
    status: "open" as const,
    conversa: {
      id: "c1",
      preview: null,
      last_message_at: "2026-12-08T21:06:45Z",
      unread: 0,
      last_inbound_at: "2026-12-08T20:55:41Z",
      ultima_resposta_em: "2026-12-08T21:06:45Z",
    },
  };
  it("sem a marca (chave desligada): o respondido fica fora do 'Não respondidos' (como hoje)", () => {
    expect(naoRespondido(respondido)).toBe(false);
  });
  it("com a marca: entra, e conta no botão", () => {
    expect(naoRespondido({ ...respondido, novo_para_voce: true })).toBe(true);
    const r = aplicarMostrar([respondido, { ...respondido, novo_para_voce: true }], "nao_respondidos");
    expect(r.visiveis).toHaveLength(1);
    expect(r.naoRespondidos).toBe(1);
  });
  it("fechado não entra nem com a marca", () => {
    expect(naoRespondido({ ...respondido, status: "won" as const, novo_para_voce: true })).toBe(false);
  });
});

describe("a leitura das aberturas", () => {
  function falso(linhas: Array<{ lead_id: string; performed_at: string; payload: Record<string, unknown> | null }>) {
    const filtros: Array<[string, unknown]> = [];
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "order"]) q[m] = (...a: unknown[]) => (filtros.push([m, a]), q);
    q.range = async (de: number) => ({ data: de === 0 ? linhas : [], error: null });
    return { cliente: { from: () => q } as never, filtros };
  }
  it("só as aberturas DA PESSOA, do tipo 'Abriu a conversa', e o visto_ate da linha manda", async () => {
    const { cliente, filtros } = falso([{ lead_id: "l2", performed_at: "2026-12-08T21:00:00Z", payload: { visto_ate: "2026-12-08T22:00:00Z" } }]);
    const r = await novosParaVoce(cliente, "org", EU, [cartao(), cartao({ id: "l2" }), cartao({ id: "l3", owner_user_id: OUTRO })], DESDE);
    expect(r.error).toBeNull();
    expect([...r.ids]).toEqual(["l1"]);
    expect(filtros).toContainEqual(["eq", ["type", "conversation_viewed"]]);
    expect(filtros).toContainEqual(["eq", ["performed_by_user_id", EU]]);
    expect(filtros).toContainEqual(["in", ["lead_id", ["l1", "l2"]]]);
  });
  it("nenhum candidato: não vai ao banco", async () => {
    const { cliente, filtros } = falso([]);
    const r = await novosParaVoce(cliente, "org", EU, [cartao({ owner_user_id: OUTRO })], DESDE);
    expect(r.ids.size).toBe(0);
    expect(filtros).toHaveLength(0);
  });
});
