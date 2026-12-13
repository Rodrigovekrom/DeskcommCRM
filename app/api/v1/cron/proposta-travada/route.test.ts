import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/propostas/aviso-de-revisao", () => ({ resolverAvisoDeRevisaoSeProntaOuEncerrada: vi.fn(async () => undefined) }));

import { recuperarPropostasTravadas } from "./route";

type Linha = Record<string, unknown>;
type Filtro = (l: Linha) => boolean;

const AGORA = new Date("2026-12-13T20:00:00.000Z");
const ha = (min: number) => new Date(AGORA.getTime() - min * 60_000).toISOString();
const DESCONECTADO = "O WhatsApp está desconectado. Conecte e envie de novo.";
const SEM_CONFIRMACAO =
  "Não foi possível confirmar o envio. Confira na conversa se o PDF já chegou antes de enviar de novo.";

/** Banco falso que HONRA os filtros, no SELECT e no UPDATE: é a trava do UPDATE que protege quem confirmou no meio. */
function banco(tabelas: Record<string, Linha[]>, gancho?: { antesDoUpdate?: (t: string) => void; erroEm?: (id: unknown) => boolean }) {
  const campo = (l: Linha, c: string) => {
    const [a, b] = c.split("->>");
    return b ? ((l[a!] as Linha | undefined)?.[b] ?? null) : (l[c] ?? null);
  };
  const consulta = (t: string, patch?: Linha) => {
    const filtros: Filtro[] = [];
    let idPedido: unknown;
    let ordem: string | null = null;
    const rodar = () => {
      if (patch) gancho?.antesDoUpdate?.(t);
      if (t === "messages" && gancho?.erroEm?.(idPedido)) return { data: null, error: { message: "banco fora" } };
      let achadas = (tabelas[t] ?? []).filter((l) => filtros.every((f) => f(l)));
      if (ordem) achadas = [...achadas].sort((a, b) => (String(a[ordem!]) < String(b[ordem!]) ? 1 : -1));
      if (patch) for (const l of achadas) Object.assign(l, patch);
      return { data: achadas.map((l) => ({ ...l })), error: null };
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c: any = {
      select: () => c,
      eq: (k: string, v: unknown) => { if (k === "id") idPedido = v; filtros.push((l) => campo(l, k) === v); return c; },
      lt: (k: string, v: string) => { filtros.push((l) => String(campo(l, k)) < v); return c; },
      gte: (k: string, v: string) => { filtros.push((l) => String(campo(l, k)) >= v); return c; },
      not: (k: string) => { filtros.push((l) => campo(l, k) !== null); return c; },
      order: (k: string) => { ordem = k; return c; },
      limit: () => c,
      maybeSingle: async () => { const r = rodar(); return { data: r.data?.[0] ?? null, error: r.error }; },
      then: (ok: (r: unknown) => unknown) => Promise.resolve(rodar()).then(ok),
    };
    return c;
  };
  const admin = {
    from: (t: string) => ({
      select: () => consulta(t),
      update: (patch: Linha) => consulta(t, patch),
      insert: async (l: Linha) => { (tabelas[t] ??= []).push(l); return { error: null }; },
    }),
  };
  return { admin: admin as never, t: tabelas };
}

const proposta = (o: Linha = {}): Linha => ({
  id: "prop-1", organization_id: "org-1", status: "enviando", message_id: "msg-1", contact_id: "c-1", lead_id: "lead-1",
  substitui_id: null, numero: 7, ano: 2026, destinatario_nome: "Cliente", updated_at: ha(10), ...o,
});
const mensagem = (status: string, o: Linha = {}): Linha => ({
  id: "msg-1", organization_id: "org-1", contact_id: "c-1", status, metadata: { proposal_id: "prop-1" },
  sent_at: ha(9), sent_by_user_id: "vendedor-1", created_at: ha(9), ...o,
});
const SEGURADA = { metadata: { proposal_id: "prop-1", queued_reason: "channel_session_not_working" } };

let t: Record<string, Linha[]>;
const rodar = (g?: Parameters<typeof banco>[1]) => recuperarPropostasTravadas(banco(t, g).admin, AGORA, "req-1");

describe("recuperarPropostasTravadas", () => {
  beforeEach(() => {
    t = { crm_proposals: [proposta()], messages: [], agent_inbox_items: [], crm_lead_activities: [], contacts: [] };
  });

  it("nada preso, ou preso há menos de 5 min: nada é tocado", async () => {
    t.crm_proposals = [proposta({ updated_at: ha(4) })];
    expect(await rodar()).toEqual({ scanned: 0, revertidas: 0, confirmadas: 0, organizations: 0 });
    expect(t.crm_proposals[0]!.status).toBe("enviando");
  });

  it("o servidor caiu antes de criar a mensagem: rascunho, dizendo que não saiu", async () => {
    t.crm_proposals = [proposta({ message_id: null })];
    expect(await rodar()).toEqual({ scanned: 1, revertidas: 1, confirmadas: 0, organizations: 1 });
    expect(t.crm_proposals[0]).toMatchObject({
      status: "rascunho", numero: 7, ultima_falha_envio: "O envio foi interrompido antes de a proposta sair. Envie de novo.",
    });
  });

  it("duas da mesma organização: UM aviso", async () => {
    t.crm_proposals = [proposta({ message_id: null }), proposta({ id: "prop-2", message_id: null })];
    expect(await rodar()).toEqual({ scanned: 2, revertidas: 2, confirmadas: 0, organizations: 1 });
    expect(t.agent_inbox_items).toHaveLength(1);
  });

  it("⭐ presa antiga, segurada na fila: a mensagem vira falha e só então a proposta é liberada", async () => {
    t.messages = [mensagem("queued", SEGURADA)];
    expect(await rodar()).toMatchObject({ revertidas: 1, confirmadas: 0 });
    expect(t.messages[0]).toMatchObject({ status: "failed", error_code: "proposal_not_sent" });
    expect(t.crm_proposals![0]).toMatchObject({ status: "rascunho", ultima_falha_envio: DESCONECTADO });
  });

  it("⭐ segurada na fila que saiu antes da marca: não é mexida, e a proposta conclui como enviada", async () => {
    t.messages = [mensagem("queued", SEGURADA)];
    const r = await rodar({ antesDoUpdate: (tab) => { if (tab === "messages") t.messages![0]!.status = "sent"; } });
    expect(r).toMatchObject({ revertidas: 0, confirmadas: 1 });
    expect(t.messages[0]!.status).toBe("sent");
    expect(t.crm_proposals![0]!.status).toBe("enviada");
  });

  it("⭐ 'queued' SEM motivo: a mensagem fica como está, e o texto manda conferir a conversa", async () => {
    t.messages = [mensagem("queued")];
    expect(await rodar()).toMatchObject({ revertidas: 1 });
    expect(t.messages[0]!.status).toBe("queued");
    expect(t.crm_proposals![0]!.ultima_falha_envio).toBe(SEM_CONFIRMACAO);
  });

  it("'sending': não mexe e espera a próxima rodada", async () => {
    t.messages = [mensagem("sending")];
    expect(await rodar()).toEqual({ scanned: 1, revertidas: 0, confirmadas: 0, organizations: 0 });
    expect(t.crm_proposals![0]!.status).toBe("enviando");
  });

  const COMUM = "waha_send_failed";
  it.each([
    // pode ter saído: manda conferir a conversa
    [COMUM, "waha_timeout: o WAHA não respondeu em 15000ms", SEM_CONFIRMACAO],
    [COMUM, "waha_500", SEM_CONFIRMACAO],
    [COMUM, "waha_408", SEM_CONFIRMACAO],
    [COMUM, "fetch failed", SEM_CONFIRMACAO],
    [COMUM, "zernio_send_failed: 502 Bad Gateway", SEM_CONFIRMACAO],
    [COMUM, "meta_4001: código do canal, não é HTTP", SEM_CONFIRMACAO],
    ["send_timeout", "A confirmação do canal não chegou.", SEM_CONFIRMACAO],
    [null, null, SEM_CONFIRMACAO],
    // com certeza não saiu: o motivo fica
    [COMUM, "waha_400", "waha_400"],
    [COMUM, "datafy_422: número inválido", "datafy_422: número inválido"],
    [COMUM, "zernio_send_failed: 403 sem permissão", "zernio_send_failed: 403 sem permissão"],
    ["missing_phone_number", "Contato sem telefone para envio WhatsApp.", "Contato sem telefone para envio WhatsApp."],
    ["storage_sign_failed", "storage_sign_failed: timeout", "storage_sign_failed: timeout"],
    ["proposal_not_sent", DESCONECTADO, DESCONECTADO],
  ])(
    "'failed' %s / %s: rascunho com o motivo certo",
    async (error_code, error_message, esperado) => {
      t.messages = [mensagem("failed", { error_code, error_message })];
      await rodar();
      expect(t.crm_proposals![0]).toMatchObject({ status: "rascunho", ultima_falha_envio: esperado });
    },
  );

  it.each(["sent", "delivered", "read"])("⭐ a mensagem está %s: conclui como a rota concluiria", async (status) => {
    t.crm_proposals = [
      proposta({ id: "prop-2", substitui_id: "prop-v1", message_id: "msg-1", destinatario_nome: null }),
      proposta({ id: "prop-v1", status: "enviada", retorno_id: "ret-1" }),
    ];
    t.contacts = [{ id: "c-1", organization_id: "org-1", name: "Fulano", display_name: "Fulano" }];
    t.messages = [mensagem(status)];
    expect(await rodar()).toEqual({ scanned: 1, revertidas: 0, confirmadas: 1, organizations: 0 });
    expect(t.crm_proposals[0]).toMatchObject({
      status: "enviada", sent_at: ha(9), sent_by_user_id: "vendedor-1", destinatario_nome: "Fulano", retorno_id: "ret-1",
    });
    expect(t.crm_proposals[1]!.status).toBe("substituida");
    expect(t.crm_lead_activities).toHaveLength(1);
    expect(t.crm_lead_activities![0]).toMatchObject({ type: "proposal_sent", lead_id: "lead-1" });
    expect(t.agent_inbox_items).toHaveLength(1);
    expect(t.agent_inbox_items![0]).toMatchObject({ kind: "proposta_travada", severity: "warn", ref_id: "prop-2" });
    expect(String(t.agent_inbox_items![0]!.body)).toContain("valor do negócio");
  });

  it("⭐ o cliente decidiu a versão anterior no meio: a decisão dele não é sobrescrita", async () => {
    t.crm_proposals = [proposta({ substitui_id: "prop-v1" }), proposta({ id: "prop-v1", status: "aceita" })];
    t.messages = [mensagem("sent")];
    await rodar();
    expect(t.crm_proposals.map((p) => p.status)).toEqual(["enviada", "aceita"]);
  });

  it("⭐ sem a mensagem gravada na proposta: acha a desta tentativa pela marca, e ignora a de uma tentativa anterior", async () => {
    t.crm_proposals = [proposta({ message_id: null })];
    t.messages = [mensagem("sent", { id: "velha", created_at: ha(60) })];
    expect(await rodar()).toMatchObject({ revertidas: 1, confirmadas: 0 });

    t.crm_proposals = [proposta({ message_id: null })];
    t.messages.push(mensagem("sent", { id: "nova" }));
    expect(await rodar()).toMatchObject({ revertidas: 0, confirmadas: 1 });
    expect(t.crm_proposals[0]!.message_id).toBe("nova");
  });

  it("a mensagem sem remetente não apaga quem enviou, gravado na entrada", async () => {
    t.crm_proposals = [proposta({ sent_by_user_id: "vendedor-1" })];
    t.messages = [mensagem("sent", { sent_by_user_id: null })];
    await rodar();
    expect(t.crm_proposals[0]).toMatchObject({ status: "enviada", sent_by_user_id: "vendedor-1" });
  });

  it("a mensagem de outra organização nunca decide", async () => {
    t.crm_proposals = [proposta({ message_id: null })];
    t.messages = [mensagem("sent", { organization_id: "org-2" })];
    expect(await rodar()).toMatchObject({ confirmadas: 0, revertidas: 1 });
  });

  it.each(["sent", "failed"])("a rota concluiu no meio da rodada (mensagem %s): a trava não deixa mexer", async (status) => {
    t.messages = [mensagem(status)];
    const r = await rodar({ antesDoUpdate: (tab) => { if (tab === "crm_proposals") t.crm_proposals![0]!.status = "aceita"; } });
    expect(r).toMatchObject({ revertidas: 0, confirmadas: 0 });
    expect(t.crm_proposals![0]!.status).toBe("aceita");
    expect(t.agent_inbox_items).toEqual([]);
  });

  it("não deu para ler a mensagem: aquela proposta não é mexida, e as outras seguem", async () => {
    t.crm_proposals = [proposta({ message_id: "ruim" }), proposta({ id: "prop-2", message_id: null })];
    expect(await rodar({ erroEm: (id) => id === "ruim" })).toMatchObject({ scanned: 2, revertidas: 1 });
    expect(t.crm_proposals.map((p) => p.status)).toEqual(["enviando", "rascunho"]);
  });
});
