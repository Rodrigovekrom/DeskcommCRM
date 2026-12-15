/**
 * ia.vek CRM-560: o lado do app no aviso de cliente esperando: desligado por padrão, os minutos no horário da loja, quais
 * lojas a rotina chama e a frase do sino. Quem recebe é provado no banco (tests/invariants/iavek-cliente-esperando-0663).
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  orgs: [] as Array<{ id: string; settings: unknown }>,
  paradas: [] as string[],
  autoriza: true,
  rpc: vi.fn(),
  audit: vi.fn(),
  filtro: vi.fn(),
  veem: [] as string[],
  push: vi.fn(),
}));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: () => ({}) }));
vi.mock("@/lib/notifications/quem-ve", () => ({ inscritosQueVeem: async () => m.veem }));
vi.mock("@/lib/notifications/web_push", () => ({ enviarPushAoUsuario: m.push }));
vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => m.autoriza }));
vi.mock("@/lib/organizacao/operante", () => ({ idsDeOrgsParadas: async () => m.paradas }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => ({ select: () => ({ eq: async (...a: unknown[]) => { m.filtro(...a); return { data: m.orgs, error: null }; } }) }),
    rpc: m.rpc,
  }),
}));

import { GET } from "@/app/api/v1/cron/cliente-esperando/route";
import { fraseDaNotificacao, type NotificacaoDoSino } from "@/components/shell/SinoPessoal";
import { HORARIO_PADRAO, horasUteisEntre, inicioDoExpediente, instanteHaMinutosUteis } from "@/lib/esteira/horas-uteis";
import { clienteEsperandoLigado, cortesDaEspera, pushDoClienteEsperando } from "@/lib/iavek/cliente-esperando";

const ligada = { iavek: { cliente_esperando: { ativo: true, desde: "2026-12-15T12:00:00Z" } } };

describe("CRM-560: nasce desligado", () => {
  it.each([null, {}, { iavek: {} }, { iavek: { cliente_esperando: { ativo: false, desde: "2026-12-15T12:00:00Z" } } },
    { iavek: { cliente_esperando: { ativo: true } } }, { iavek: { cliente_esperando: { ativo: "true", desde: "2026-12-15T12:00:00Z" } } },
    { iavek: { cliente_esperando: { ativo: true, desde: "ontem" } } }])("%j: desligado", (s) => {
    expect(clienteEsperandoLigado(s)).toBeNull();
  });
  it("só liga com ativo e desde", () => {
    expect(clienteEsperandoLigado(ligada)).toEqual({ desde: "2026-12-15T12:00:00Z" });
  });
});

describe("CRM-560: os minutos são do horário da loja (SP, 9h às 18h; sábado até 14h)", () => {
  const ha = (agora: string, min: number) => instanteHaMinutosUteis(new Date(agora), min, HORARIO_PADRAO)?.toISOString();
  it("no meio do dia, são minutos corridos", () => {
    expect(ha("2026-12-15T15:00:00Z", 5)).toBe("2026-12-15T14:55:00.000Z");
  });
  it("às 9h05, a mensagem da noite acaba de completar 5 min; às 9h04, ainda não", () => {
    expect(ha("2026-12-15T12:05:00Z", 5)).toBe("2026-12-15T12:00:00.000Z");
    expect(ha("2026-12-15T12:04:00Z", 5)).toBe("2026-12-14T20:59:00.000Z");
  });
  it("segunda cedo soma com o fim do sábado, pulando o domingo", () => {
    expect(ha("2026-12-14T12:04:00Z", 15)).toBe("2026-12-12T16:49:00.000Z");
  });
  it("bate com a conta das horas úteis em qualquer hora do dia, e loja sem horário dá null", () => {
    for (let i = 0; i < 400; i += 7) {
      const agora = new Date(Date.parse("2026-12-11T08:00:00Z") + i * 13 * 60_000);
      const corte = instanteHaMinutosUteis(agora, 15, HORARIO_PADRAO)!;
      expect(horasUteisEntre(corte, agora) * 60).toBeCloseTo(15, 5);
    }
    expect(instanteHaMinutosUteis(new Date(), 5, { fuso: "America/Sao_Paulo", dias: {} })).toBeNull();
  });
  it("com a loja fechada não há rodada", () => {
    expect(cortesDaEspera(new Date("2026-12-15T21:00:00Z"), HORARIO_PADRAO)).toBeNull(); // 18h em ponto
    expect(cortesDaEspera(new Date("2026-12-13T15:00:00Z"), HORARIO_PADRAO)).toBeNull(); // domingo
    expect(cortesDaEspera(new Date("2026-12-15T20:59:00Z"), HORARIO_PADRAO)).toEqual({
      corte5: "2026-12-15T20:54:00.000Z", corte15: "2026-12-15T20:44:00.000Z", abertura: "2026-12-15T12:00:00.000Z" });
  });
  it("a abertura de hoje: 9h de SP na semana, 9h no sábado; fora do horário, nenhuma", () => {
    expect(inicioDoExpediente(new Date("2026-12-15T12:00:00Z"), HORARIO_PADRAO)?.toISOString()).toBe("2026-12-15T12:00:00.000Z");
    expect(inicioDoExpediente(new Date("2026-12-12T16:59:00Z"), HORARIO_PADRAO)?.toISOString()).toBe("2026-12-12T12:00:00.000Z");
    expect(inicioDoExpediente(new Date("2026-12-15T11:59:00Z"), HORARIO_PADRAO)).toBeNull();
    expect(inicioDoExpediente(new Date("2026-12-12T17:00:00Z"), HORARIO_PADRAO)).toBeNull();
  });
});

describe("CRM-560: a rotina", () => {
  const rodar = async () => { const r = await GET(new NextRequest("http://localhost/api/v1/cron/cliente-esperando")); return { status: r.status, corpo: await r.json() }; };
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: new Date("2026-12-15T15:00:00Z"), toFake: ["Date"] });
    m.paradas = []; m.autoriza = true; m.veem = [];
    m.push.mockResolvedValue({ sent: 1, gone: 0 });
    m.rpc.mockResolvedValue({ data: { esperando: 1, ao_responsavel: 1, a_gerencia: 0, falhas: 0 }, error: null });
    return () => vi.useRealTimers();
  });
  it("sem o segredo, 403 e nada roda", async () => {
    m.autoriza = false;
    expect((await rodar()).status).toBe(403);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it("chama só a loja ligada e de pé, com os dois cortes; audita porque avisou", async () => {
    m.orgs = [{ id: "a", settings: ligada }, { id: "b", settings: { iavek: { cliente_esperando: { ativo: true } } } }, { id: "c", settings: ligada }];
    m.paradas = ["c"];
    const { corpo } = await rodar();
    expect(m.filtro).toHaveBeenCalledWith("settings->iavek->cliente_esperando->>ativo", "true");
    expect(m.rpc.mock.calls).toEqual([["fn_iavek_avisar_cliente_esperando",
      { p_org: "a", p_desde: "2026-12-15T12:00:00Z", p_corte_5: "2026-12-15T14:55:00.000Z", p_corte_15: "2026-12-15T14:45:00.000Z",
        p_abertura: "2026-12-15T12:00:00.000Z" }]]);
    expect(corpo.data).toEqual({ lojas: 1, avisos: 1, push: 0 });
    expect(m.audit).toHaveBeenCalledTimes(1);
  });
  it("sem aviso não audita; o erro de uma loja não para a outra, e a rodada responde 500", async () => {
    m.orgs = [{ id: "a", settings: ligada }, { id: "b", settings: ligada }];
    m.rpc.mockResolvedValueOnce({ data: null, error: { message: "x" } }).mockResolvedValueOnce({ data: { ao_responsavel: 0, a_gerencia: 0 }, error: null });
    expect((await rodar()).status).toBe(500);
    expect(m.rpc).toHaveBeenCalledTimes(2);
    expect(m.audit).not.toHaveBeenCalled();
  });
});

describe("CRM-560: o push", () => {
  const rodar = async () => (await (await GET(new NextRequest("http://localhost/api/v1/cron/cliente-esperando"))).json()) as { data: Record<string, number> };
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: new Date("2026-12-15T15:00:00Z"), toFake: ["Date"] });
    m.paradas = []; m.autoriza = true;
    m.orgs = [{ id: "a", settings: ligada }];
    m.push.mockResolvedValue({ sent: 1, gone: 0 });
    return () => vi.useRealTimers();
  });
  it("o aviso de uma conversa só vai a quem a vê; o da abertura, a quem o ganhou", async () => {
    m.veem = ["u1"];
    m.rpc.mockResolvedValue({ data: { ao_responsavel: 2, a_gerencia: 1, avisos: [
      { user_id: "u1", conversation_id: "c1", minutos: 5, para: "responsavel" },
      { user_id: "u2", conversation_id: "c1", minutos: 15, para: "gerencia" },
      { user_id: "u3", quantidade: 4, minutos: 5, para: "responsavel" },
    ] }, error: null });
    const r = await rodar();
    expect(m.push.mock.calls.map((c) => [c[1], c[2].href])).toEqual([["u1", "/app/inbox?id=c1"], ["u3", "/app/inbox"]]);
    expect(r.data.push).toBe(2);
  });
  it("push que falha não derruba a rodada nem os outros", async () => {
    m.veem = ["u1", "u2"];
    m.push.mockRejectedValueOnce(new Error("x")).mockResolvedValueOnce({ sent: 1, gone: 0 });
    m.rpc.mockResolvedValue({ data: { ao_responsavel: 1, a_gerencia: 1, avisos: [
      { user_id: "u1", conversation_id: "c1", minutos: 5, para: "responsavel" },
      { user_id: "u2", conversation_id: "c1", minutos: 15, para: "gerencia" },
    ] }, error: null });
    const res = await GET(new NextRequest("http://localhost/api/v1/cron/cliente-esperando"));
    expect(res.status).toBe(200);
    expect(m.push).toHaveBeenCalledTimes(2);
  });
  it("o texto do push não leva nome nem texto do cliente, e segue o idioma da loja", () => {
    expect(pushDoClienteEsperando({ user_id: "u", conversation_id: "c", minutos: 5, para: "responsavel" }, "pt-BR")).toEqual({
      title: "Cliente esperando a sua resposta", body: "Há mais de 5 min sem resposta. Toque para abrir a conversa.", tag: "cliente-esperando:c", href: "/app/inbox?id=c" });
    expect(pushDoClienteEsperando({ user_id: "u", quantidade: 3, minutos: 15, para: "gerencia" }, "pt-BR")).toEqual({
      title: "3 clientes esperando resposta", body: "Desde antes da abertura. Toque para ver as não respondidas.", tag: "cliente-esperando:abertura", href: "/app/inbox" });
    expect(pushDoClienteEsperando({ user_id: "u", conversation_id: "c", minutos: 15, para: "gerencia" }, "es").title).toBe("Cliente esperando respuesta");
  });
});

describe("CRM-560: a frase do sino", () => {
  const frase = (dados: Record<string, unknown>) =>
    fraseDaNotificacao({ id: "n", tipo: "cliente_esperando", lead_id: "l", lida: false, created_at: "2026-12-15T12:00:00Z", contato_nome: "Cliente Teste", dados } as unknown as NotificacaoDoSino, (s) => s);
  it("ao responsável, à gerência, e à gerência sem responsável", () => {
    expect(frase({ minutos: 5, para: "responsavel" })).toBe("Cliente Teste espera a sua resposta há mais de 5 min");
    expect(frase({ minutos: 15, para: "gerencia", sem_responsavel: false })).toBe("Cliente Teste espera resposta há mais de 15 min");
    expect(frase({ minutos: 5, para: "gerencia", sem_responsavel: true })).toBe("Cliente Teste espera resposta há mais de 5 min e está sem responsável");
  });
  it("o da abertura: quantos, sem nome", () => {
    expect(frase({ conversas: ["a", "b", "c"], quantidade: 3, minutos: 5, para: "responsavel" })).toBe("3 clientes esperam a sua resposta desde antes da abertura");
    expect(frase({ conversas: ["a", "b"], quantidade: 2, minutos: 15, para: "gerencia" })).toBe("2 clientes esperam resposta desde antes da abertura");
  });
});
