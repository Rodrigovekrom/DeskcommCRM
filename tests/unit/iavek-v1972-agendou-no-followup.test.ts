/**
 * ia.vek v1.9.72 (Maestro 192407, achado 1 da Lupa 192343): a 3ª porta para "Reengajou".
 *
 * Registrar uma ligação com próximo passo "agendou" num lead do FOLLOW-UP movia o lead para "Reengajou", onde ele
 * ficava preso (a rodada só reativa quem está nas fases). Agora o registrar chama a MESMA volta do botão
 * "Voltar para 72h" (`reativarLead` com `manterDono`), e NUNCA move para "Reengajou".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const E = "00000000-0000-4000-8000-0000000000e1";
const F = "00000000-0000-4000-8000-0000000000f1";
const F3 = "00000000-0000-4000-8000-000000000201";
const VOLTOU = "00000000-0000-4000-8000-000000000205";
const AG = "00000000-0000-4000-8000-000000000301";
const ORG = "11111111-1111-4111-8111-111111111111";
const LEAD = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";

const espioes = vi.hoisted(() => ({
  moveLeadHandler: vi.fn(async () => ({})),
  voltar: vi.fn(async (): Promise<{ ok: true } | { ok: false; erro: string }> => ({ ok: true })),
}));

vi.mock("@/app/api/v1/leads/_handler", () => ({ moveLeadHandler: espioes.moveLeadHandler }));
vi.mock("@/lib/iavek/voltar-72h-pela-ligacao", () => ({ voltarPara72hPelaLigacao: espioes.voltar }));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
vi.mock("@/lib/leads/activity-emitter", () => ({ emitLeadActivity: async () => ({ ok: true }) }));
vi.mock("@/lib/tarefas/atividade", () => ({ registraAtividadeDaTarefa: async () => undefined }));
vi.mock("@/lib/tarefas/criar-tarefa", () => ({ criarTarefaInterna: async () => ({ ok: true, tarefa_id: "t" }) }));
vi.mock("@/lib/leads/encerramento", () => ({ encerraDemanda: async () => undefined }));

import { registrarLigacao } from "@/app/api/v1/_ligacao/registrar";

const SETTINGS = {
  esteira: {
    ativa: true,
    entrada: { pipeline_id: E, horas: 72, etapas_de_compromisso: [AG] },
    followup: { pipeline_id: F, fases: [{ ate_dia: 90, etapa_id: F3 }], etapa_reengajou: VOLTOU },
  },
};

/** A sessão: a org com a esteira; o resto responde vazio (as pendentes canceladas: nenhuma). */
function sessao() {
  return {
    from(tabela: string) {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "in", "like", "update", "order", "limit", "is", "neq"]) q[m] = () => q;
      q.maybeSingle = async () => (tabela === "organizations" ? { data: { settings: SETTINGS }, error: null } : { data: null, error: null });
      q.then = (ok: (r: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok);
      return q;
    },
  };
}

function registrar(pipelineId: string, status = "open") {
  return registrarLigacao({
    supabase: sessao() as never,
    orgId: ORG,
    user: { id: USER, idioma: "pt-BR" } as never,
    requestId: "r",
    registro: { atendeu: true, resumo: "Vem sábado", proximo: { tipo: "agendou", data: "2026-12-06T14:00:00.000Z" } } as never,
    tarefa: null,
    negocio: { id: LEAD, pipeline_id: pipelineId, status, contact_id: "c" } as never,
    origem: "ligar",
  });
}

beforeEach(() => {
  espioes.moveLeadHandler.mockClear();
  espioes.voltar.mockClear();
});

describe("v1.9.72: 'agendou' num lead do Follow-up volta para as 72h (nunca Reengajou)", () => {
  it("chama a volta do botão (manterDono) e não move para Reengajou", async () => {
    const res = await registrar(F);
    expect(res.status).toBe(201);
    expect(espioes.voltar).toHaveBeenCalledTimes(1);
    const args = (espioes.voltar.mock.calls[0] as unknown[])[1] as Record<string, unknown>;
    expect(args).toMatchObject({ orgId: ORG, leadId: LEAD, userId: USER });
    expect(String(args.motivo)).toContain("Vem sábado");
    expect(espioes.moveLeadHandler).not.toHaveBeenCalled();
    const corpo = (await res.json()) as { data?: { aplicados?: string[] } };
    expect(corpo.data?.aplicados).toContain("voltar_72h");
  });

  it("a volta que falha: a ligação segue registrada (201), o lead NÃO vai para Reengajou, e a falha aparece", async () => {
    espioes.voltar.mockResolvedValueOnce({ ok: false, erro: "lead_mudou" });
    const res = await registrar(F);
    expect(res.status).toBe(201);
    expect(espioes.moveLeadHandler).not.toHaveBeenCalled();
    const corpo = (await res.json()) as { data?: { aplicados?: string[] } };
    expect(corpo.data?.aplicados).toContain("voltar_72h_falhou");
  });

  it("CONTROLE: no funil de entrada, 'agendou' segue movendo para a coluna de compromisso", async () => {
    await registrar(E);
    expect(espioes.voltar).not.toHaveBeenCalled();
    expect(espioes.moveLeadHandler).toHaveBeenCalledWith(expect.anything(), expect.anything(), LEAD, expect.objectContaining({ to_stage_id: AG }));
  });

  it("lead fechado no Follow-up: nem volta nem move", async () => {
    await registrar(F, "lost");
    expect(espioes.voltar).not.toHaveBeenCalled();
    expect(espioes.moveLeadHandler).not.toHaveBeenCalled();
  });
});
