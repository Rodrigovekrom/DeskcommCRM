/**
 * ia.vek v1.9.74 (Rodrigo 08/12 ~17:20Z, Maestro 171147): o cartão RECEBIDO fica nos "Não respondidos" do NOVO dono até
 * ELE responder. Ligado por padrão ("desde" = o marco da 0658); IAVEK_NOVO_PARA_VOCE=desligado é o disjuntor.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { aplicarMostrar, naoRespondido } from "@/lib/iavek/filtro-nao-respondidos";
import {
  ehNovoParaVoce,
  ehRespostaDaDona,
  lerChave,
  novoParaVoceDesde,
  novosParaVoce,
  RESPOSTA_PELO_CELULAR_CONTA,
} from "@/lib/iavek/novo-para-voce";

const EU = "11111111-1111-4111-8111-111111111111";
const OUTRO = "22222222-2222-4222-8222-222222222222";
const DESDE = Date.parse("2026-12-08T00:00:00Z");
const CHEGOU = "2026-12-08T21:16:24Z";
const cartao = (over: Record<string, unknown> = {}) => ({
  id: "l1",
  status: "open",
  owner_user_id: EU,
  assigned_at: CHEGOU,
  conversa: { id: "c1" },
  ...over,
});

function falsoDeMarco(em: string | null) {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq"]) q[m] = () => q;
  q.maybeSingle = async () => ({ data: em ? { em } : null, error: null });
  return { from: () => q } as never;
}

describe("a chave é o DISJUNTOR; o padrão é LIGADO pelo marco da 0658", () => {
  it("sem a variável: vale o marco do banco", async () => {
    expect(lerChave({})).toBeNull();
    expect(await novoParaVoceDesde(falsoDeMarco("2026-12-09T03:00:00Z"), {})).toBe(Date.parse("2026-12-09T03:00:00Z"));
  });
  it("sem o marco (banco sem a 0658) e sem a variável: desligado", async () => {
    expect(await novoParaVoceDesde(falsoDeMarco(null), {})).toBeNull();
    expect(await novoParaVoceDesde(null, {})).toBeNull();
  });
  it("'desligado' desliga, mesmo com o marco; um valor inválido também desliga", async () => {
    expect(await novoParaVoceDesde(falsoDeMarco("2026-12-09T03:00:00Z"), { IAVEK_NOVO_PARA_VOCE: "desligado" })).toBeNull();
    expect(await novoParaVoceDesde(falsoDeMarco("2026-12-09T03:00:00Z"), { IAVEK_NOVO_PARA_VOCE: "sim" })).toBeNull();
  });
  it("um instante ISO troca o 'desde' (o canário)", async () => {
    expect(await novoParaVoceDesde(falsoDeMarco("2026-12-09T03:00:00Z"), { IAVEK_NOVO_PARA_VOCE: "2026-12-08T00:00:00Z" })).toBe(DESDE);
  });
});

describe("o que conta como resposta DA DONA", () => {
  it("a saída com o nome dela conta; a de OUTRA pessoa (o guardião) não", () => {
    expect(ehRespostaDaDona({ sent_by_user_id: EU, sent_via: "user" }, EU)).toBe(true);
    expect(ehRespostaDaDona({ sent_by_user_id: OUTRO, sent_via: "user" }, EU)).toBe(false);
  });
  it("IA e mensagem automática não contam", () => {
    for (const via of ["ai", "system", "automation"]) expect(ehRespostaDaDona({ sent_by_user_id: null, sent_via: via }, EU)).toBe(false);
  });
  it("o CELULAR (sem pessoa): (A) conta, (B) não conta; o padrão é (A), decidido pelo Rodrigo em 08/12", () => {
    expect(ehRespostaDaDona({ sent_by_user_id: null, sent_via: "external_device" }, EU, true)).toBe(true);
    expect(ehRespostaDaDona({ sent_by_user_id: null, sent_via: "external_device" }, EU, false)).toBe(false);
    expect(RESPOSTA_PELO_CELULAR_CONTA).toBe(true);
  });
  it("a mensagem 'em nome' da dona (sent_on_behalf_of) não tira: quem enviou é outra pessoa", () => {
    expect(ehRespostaDaDona({ sent_by_user_id: OUTRO, sent_via: "user" }, EU)).toBe(false);
  });
});

describe("a regra", () => {
  it("o caso de 07/12: recebido e sem resposta da dona = novo", () => {
    expect(ehNovoParaVoce(cartao(), EU, DESDE, null)).toBe(true);
  });
  it("resposta da dona DEPOIS de receber tira; a de ANTES não", () => {
    expect(ehNovoParaVoce(cartao(), EU, DESDE, "2026-12-08T21:20:00Z")).toBe(false);
    expect(ehNovoParaVoce(cartao(), EU, DESDE, "2026-12-08T20:00:00Z")).toBe(true);
  });
  it("só para a DONA, só aberto, só com conversa, só recebido depois do 'desde'", () => {
    expect(ehNovoParaVoce(cartao({ owner_user_id: OUTRO }), EU, DESDE, null)).toBe(false);
    expect(ehNovoParaVoce(cartao({ status: "won" }), EU, DESDE, null)).toBe(false);
    expect(ehNovoParaVoce(cartao({ conversa: null }), EU, DESDE, null)).toBe(false);
    expect(ehNovoParaVoce(cartao({ assigned_at: "2026-12-01T10:00:00Z" }), EU, DESDE, null)).toBe(false);
    expect(ehNovoParaVoce(cartao({ assigned_at: null }), EU, DESDE, null)).toBe(false);
  });
  it("3º dono: o assigned_at novo faz o cartão ser novo para ele, mesmo que o 2º tenha respondido antes", () => {
    expect(ehNovoParaVoce(cartao({ assigned_at: "2026-12-08T22:00:00Z" }), EU, DESDE, null)).toBe(true);
  });
});

describe("a leitura das saídas", () => {
  function falso(linhas: Array<{ conversation_id: string; created_at: string; sent_by_user_id: string | null; sent_via: string | null }>) {
    const filtros: Array<[string, unknown]> = [];
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "gt", "order"]) q[m] = (...a: unknown[]) => (filtros.push([m, a]), q);
    q.range = async (de: number) => ({ data: de === 0 ? linhas : [], error: null });
    return { cliente: { from: () => q } as never, filtros };
  }
  it("só saídas das conversas dos cartões dela; resposta do guardião não tira, a dela tira, abrir não existe aqui", async () => {
    const { cliente, filtros } = falso([
      { conversation_id: "c1", created_at: "2026-12-08T21:30:00Z", sent_by_user_id: OUTRO, sent_via: "user" },
      { conversation_id: "c2", created_at: "2026-12-08T21:40:00Z", sent_by_user_id: EU, sent_via: "user" },
      { conversation_id: "c3", created_at: "2026-12-08T21:41:00Z", sent_by_user_id: null, sent_via: "ai" },
    ]);
    const r = await novosParaVoce(cliente, "org", EU, [
      cartao(),
      cartao({ id: "l2", conversa: { id: "c2" } }),
      cartao({ id: "l3", conversa: { id: "c3" } }),
      cartao({ id: "l4", owner_user_id: OUTRO, conversa: { id: "c4" } }),
    ], DESDE);
    expect(r.error).toBeNull();
    expect([...r.ids].sort()).toEqual(["l1", "l3"]);
    expect(filtros).toContainEqual(["eq", ["direction", "outbound"]]);
    expect(filtros).toContainEqual(["eq", ["organization_id", "org"]]);
    expect(filtros).toContainEqual(["in", ["conversation_id", ["c1", "c2", "c3"]]]);
    expect(filtros).toContainEqual(["gt", ["created_at", "2026-12-08T21:16:24.000Z"]]);
  });
  it("nenhum candidato: não vai ao banco", async () => {
    const { cliente, filtros } = falso([]);
    const r = await novosParaVoce(cliente, "org", EU, [cartao({ owner_user_id: OUTRO })], DESDE);
    expect(r.ids.size).toBe(0);
    expect(filtros).toHaveLength(0);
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
  it("sem a marca: o respondido fica fora do 'Não respondidos' (como antes)", () => {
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

describe("a 0658: o marco nasce uma vez e não se move", () => {
  const m = readFileSync("supabase/migrations/20261208170000_0658_iavek_marcos.sql", "utf8")
    .split("\n").filter((l) => !l.trimStart().startsWith("--")).join("\n");
  it("insere 'novo_para_voce_desde' com now() e 'on conflict do nothing' (reaplicar não move a hora)", () => {
    expect(m).toContain("insert into public.iavek_marcos (chave, em) values ('novo_para_voce_desde', now()) on conflict (chave) do nothing;");
  });
  it("só do servidor: RLS ligada, grants revogados de anon/authenticated; sem org fixa", () => {
    expect(m).toContain("alter table public.iavek_marcos enable row level security;");
    expect(m).toContain("revoke all on public.iavek_marcos from public, anon, authenticated;");
    expect(m).not.toMatch(/fenomenos|'[0-9a-f]{8}-[0-9a-f]{4}-/i);
  });
});
