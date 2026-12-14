import { render, screen, fireEvent, act, renderHook } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { filtrosDeConversasDaContagem } from "@/app/api/v1/conversations/counts/route";
import { useEscolhaDeConversas } from "@/hooks/inbox/useEscolhaDeConversas";
import { conversasSimples, filtraHumanosOuIa, FUNCOES } from "@/lib/iavek/funcoes";
import { abaTemFiltrosDeConversas, ESCOLHA_PADRAO, filtroDaEscolha, lerEscolha } from "@/lib/inbox/filtros-de-conversas";
import { listConversationsQuerySchema } from "@/lib/schemas/messaging";

let funcao: string | null = "vendedor";
const pedidos: unknown[] = [];
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ activeOrg: { orgId: "o1", role: "agent", visibility_mode: "own", interface_settings: { funcao } }, user: { id: "u1" } }),
}));
vi.mock("@/hooks/channels/useChannelSessions", () => ({ useChannelSessions: () => ({ data: [] }), channelLabel: () => "" }));
vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({ useContactTagVocabulary: () => ({ data: [] }) }));
vi.mock("@/hooks/inbox/useConversationTags", () => ({ useConversationTagVocabulary: () => ({ data: [] }) }));
vi.mock("@/hooks/inbox/useConversationCounts", () => ({
  useConversationCounts: (_o: string, f: unknown) => (pedidos.push(f), { data: { all: 7, mine: 3, unassigned: 0 } }),
}));
import { InboxFilters } from "@/components/inbox/InboxFilters";

const tela = (aba: "all" | "mine" | "unassigned" | "closed", onEscolha = vi.fn()) => {
  render(
    <InboxFilters
      value={{ tab: aba, search: "", onlyUnread: false }}
      onChange={vi.fn()}
      escolha={ESCOLHA_PADRAO}
      onEscolha={onEscolha}
    />,
  );
  return onEscolha;
};

beforeEach(() => {
  window.localStorage.clear();
  pedidos.length = 0;
});

describe("CRM-550: quem vê o quê em Conversas", () => {
  it("vendedor e SDRs sem as abas técnicas; Humanos × IA do guardião para cima", () => {
    expect(FUNCOES.filter((f) => conversasSimples(f))).toEqual(["sdr", "vendedor", "sdr_followup"]);
    expect(FUNCOES.filter((f) => filtraHumanosOuIa(f))).toEqual(["sdr", "suporte", "apoio", "gerente"]);
    expect([conversasSimples(null), filtraHumanosOuIa(null)]).toEqual([false, true]); // admin sem função
  });

  it("vendedor: só os dois botões, sem abas e sem Humanos × IA, com o número da lista", () => {
    funcao = "vendedor";
    const escolher = tela("all");
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /IA atendendo/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Não respondidas/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /Não respondidas/ })).toHaveTextContent("7");
    fireEvent.click(screen.getByRole("button", { name: "Todas" }));
    expect(escolher).toHaveBeenCalledWith({ mostrar: "todas", quem: "todas" });
  });

  it("SDR: sem abas, com Humanos × IA", () => {
    funcao = "sdr";
    const escolher = tela("all");
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "IA atendendo" }));
    expect(escolher).toHaveBeenCalledWith({ mostrar: "nao_respondidas", quem: "ia" });
  });

  it("gerente: as abas ficam, e os filtros só em Minhas e Todas", () => {
    funcao = "gerente";
    tela("unassigned");
    expect(screen.queryAllByRole("tab").length).toBeGreaterThan(3);
    expect(screen.queryByRole("button", { name: /Não respondidas/ })).toBeNull();
  });

  it("a contagem recebe o MESMO filtro da lista", () => {
    funcao = "vendedor";
    tela("all");
    expect(pedidos.at(-1)).toMatchObject(filtroDaEscolha(ESCOLHA_PADRAO, false));
  });
});

describe("CRM-550: o que a escolha pede ao servidor", () => {
  it("a escolha vira parâmetro; quem não pode filtrar Humanos × IA nunca o manda", () => {
    expect(filtroDaEscolha({ mostrar: "nao_respondidas", quem: "ia" }, true)).toEqual({ sem_resposta: true, comando: ["automatico"] });
    expect(filtroDaEscolha({ mostrar: "todas", quem: "humanos" }, true)).toEqual({ comando: ["humano"] });
    expect(filtroDaEscolha({ mostrar: "todas", quem: "ia" }, false)).toEqual({});
    expect(["unassigned", "ai", "closed", "archived"].some(abaTemFiltrosDeConversas)).toBe(false);
  });

  it("a rota aceita sem_resposta=true, recusa outro valor, e a contagem lê os dois", () => {
    expect(listConversationsQuerySchema.safeParse({ sem_resposta: "true" }).success).toBe(true);
    expect(listConversationsQuerySchema.safeParse({ sem_resposta: "xou" }).success).toBe(false);
    expect(filtrosDeConversasDaContagem(new URLSearchParams("sem_resposta=true&comando=humano,xou"))).toEqual({ semResposta: true, comando: ["humano"] });
    expect(filtrosDeConversasDaContagem(new URLSearchParams(""))).toEqual({ semResposta: false, comando: [] });
    // no banco, e não na página já lida: senão o cursor devolveria páginas curtas
    expect(readFileSync("app/api/v1/conversations/_handler.ts", "utf8")).toMatch(/q\.sem_resposta\) query = query\.eq\("aguardando_resposta", true\)/);
  });
});

describe("CRM-550: a escolha é de cada pessoa", () => {
  it("começa em Não respondidas, guarda a troca e não passa para outra pessoa", () => {
    const um = renderHook(() => useEscolhaDeConversas("u1"));
    expect(um.result.current.escolha).toEqual(ESCOLHA_PADRAO);
    act(() => um.result.current.escolher({ mostrar: "todas", quem: "ia" }));
    expect(um.result.current.escolha).toEqual({ mostrar: "todas", quem: "ia" });
    expect(renderHook(() => useEscolhaDeConversas("u1")).result.current.escolha.mostrar).toBe("todas");
    expect(renderHook(() => useEscolhaDeConversas("u2")).result.current.escolha).toEqual(ESCOLHA_PADRAO);
  });
  it("valor estranho guardado volta ao padrão", () => {
    for (const v of [null, "{", "3", '{"mostrar":"x","quem":1}']) expect(lerEscolha(v)).toEqual(ESCOLHA_PADRAO);
  });
});
