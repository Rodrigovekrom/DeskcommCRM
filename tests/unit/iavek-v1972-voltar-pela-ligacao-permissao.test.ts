/**
 * ia.vek v1.9.72: a volta pela ligação ("agendou" no Follow-up) só age com a MESMA permissão do botão
 * "Voltar para 72h": o dono, o guardião ou a gestão (gerente/administrador ativo). Os outros: nada muda.
 * ia.vek v1.9.75 (Rodrigo 08/12, 'só o responsável vê'): o guardião saiu; só o dono ou a gestão.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "11111111-1111-4111-8111-111111111111";
const LEAD = "22222222-2222-4222-8222-222222222222";
const DONO = "33333333-3333-4333-8333-333333333333";
const GUARDIAO = "44444444-4444-4444-8444-444444444444";
const OUTRO = "55555555-5555-4555-8555-555555555555";

const espioes = vi.hoisted(() => ({
  reativarLead: vi.fn(async (): Promise<{ ok: true; novoLeadId: string; para: string | null } | { ok: false; erro: string }> => ({
    ok: true,
    novoLeadId: "22222222-2222-4222-8222-222222222222",
    para: "33333333-3333-4333-8333-333333333333",
  })),
  lead: { atual: null as Record<string, unknown> | null },
  vinculo: { atual: null as Record<string, unknown> | null },
}));

vi.mock("@/lib/iavek/passagem-servidor", () => ({
  reativarLead: espioes.reativarLead,
  lerLeadDaPassagem: async () => espioes.lead.atual,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from() {
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = () => q;
      q.maybeSingle = async () => ({ data: espioes.vinculo.atual, error: null });
      return q;
    },
  }),
}));

import { voltarPara72hPelaLigacao } from "@/lib/iavek/voltar-72h-pela-ligacao";

const ctx = { organization_id: ORG, actor: { type: "user", id: OUTRO }, requestId: "r" } as never;
const voltar = (userId: string) => voltarPara72hPelaLigacao(ctx, { orgId: ORG, leadId: LEAD, userId, motivo: "Ligação: vem sábado" });

beforeEach(() => {
  espioes.reativarLead.mockClear();
  espioes.lead.atual = { id: LEAD, organization_id: ORG, owner_user_id: DONO, sdr_user_id: GUARDIAO, status: "open" };
  espioes.vinculo.atual = { role: "agent", revoked_at: null };
});

describe("v1.9.72: a volta pela ligação confere a permissão do botão", () => {
  it("o dono volta (manterDono)", async () => {
    expect(await voltar(DONO)).toEqual({ ok: true });
    expect(espioes.reativarLead).toHaveBeenCalledTimes(1);
    expect((espioes.reativarLead.mock.calls[0] as unknown[])[3]).toMatchObject({ atorId: DONO, manterDono: true, motivo: "Ligação: vem sábado" });
  });

  it("v1.9.75: o guardião (sdr_user_id) que passou o lead NÃO volta: nada muda", async () => {
    expect(await voltar(GUARDIAO)).toEqual({ ok: false, erro: "sem_permissao" });
    expect(espioes.reativarLead).not.toHaveBeenCalled();
  });

  it("a gestão (gerente ativo) volta", async () => {
    espioes.vinculo.atual = { role: "manager", revoked_at: null };
    expect(await voltar(OUTRO)).toEqual({ ok: true });
  });

  it("outra pessoa, ou gerente que saiu: nada muda", async () => {
    expect(await voltar(OUTRO)).toEqual({ ok: false, erro: "sem_permissao" });
    espioes.vinculo.atual = { role: "manager", revoked_at: "2026-12-01T00:00:00Z" };
    expect(await voltar(OUTRO)).toEqual({ ok: false, erro: "sem_permissao" });
    expect(espioes.reativarLead).not.toHaveBeenCalled();
  });

  it("lead que não existe: nada muda", async () => {
    espioes.lead.atual = null;
    expect(await voltar(DONO)).toEqual({ ok: false, erro: "lead_nao_encontrado" });
    expect(espioes.reativarLead).not.toHaveBeenCalled();
  });
});
