/**
 * ia.vek CRM-560 (0663): o cliente esperando resposta, no banco de verdade.
 *
 * A regra (Rodrigo, 14/12): 5 min só o RESPONSÁVEL; sem responsável, direto a gerência; 15 min a gerência. Ninguém mais da
 * esteira recebe, e o dono antigo nunca. A armadilha do mundo real: a SDR pode ter PAPEL de gerente; a função decide.
 * Cada arquivo roda num banco próprio (scripts/test-db.sh).
 */
import { beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

const id = (g: number, n: number) => `a5600663-${String(g).padStart(4, "0")}-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = id(0, 1);
const ORG_SEM_GERENTE = id(0, 2);
const DONO = id(1, 1);
const NOVO_DONO = id(1, 2);
const GERENTE = id(1, 3);
const APOIO = id(1, 4);
const SDR_COM_PAPEL_DE_GERENTE = id(1, 5);
const SDR_FOLLOWUP = id(1, 6);
const ADMIN_SEM_FUNCAO = id(1, 7);
const GERENTE_SAIU = id(1, 8);
const DONO_SAIU = id(1, 9);
const B_ADMIN = id(1, 10);
const B_SDR_GERENTE = id(1, 11);
const PESSOAS = [DONO, NOVO_DONO, GERENTE, APOIO, SDR_COM_PAPEL_DE_GERENTE, SDR_FOLLOWUP, ADMIN_SEM_FUNCAO, GERENTE_SAIU, DONO_SAIU, B_ADMIN, B_SDR_GERENTE];
const GERENCIA = [GERENTE, APOIO].sort();

const membro = (u: string, org: string, role: string, funcao: string | null, saiu = false) =>
  `insert into public.user_organizations (user_id, organization_id, role, accepted_at, revoked_at, interface_settings)
   values ('${u}', '${org}', '${role}', now(), ${saiu ? "now()" : "null"}, '${JSON.stringify({ preset: "completa", ...(funcao ? { funcao } : {}) })}'::jsonb);`;

const funil = (org: string) => id(3, org === ORG ? 1 : 2);
const etapa = (org: string) => id(4, org === ORG ? 1 : 2);
const sessao = (org: string) => id(2, org === ORG ? 1 : 2);

let proximo = 0;
interface Caso { contato: string; conversa: string; lead: string; org: string }
/** Um cliente que escreveu há `min` minutos e ninguém respondeu. */
function espera(o: { min: number; dono?: string | null; daConversa?: string | null; org?: string; semLead?: boolean; grupo?: boolean; pessoal?: boolean; sdr?: string }): Caso {
  proximo += 1;
  const org = o.org ?? ORG;
  const c = { contato: id(5, proximo), conversa: id(6, proximo), lead: id(7, proximo), org };
  const q = (v?: string | null) => (v ? `'${v}'` : "null");
  sql(`insert into public.contacts (id, organization_id, display_name, is_personal) values ('${c.contato}', '${org}', 'Cliente 0663', ${o.pessoal === true});
    insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, is_group, assigned_to_user_id, last_inbound_at, last_message_at, awaiting_since)
      values ('${c.conversa}', '${org}', '${c.contato}', '${sessao(org)}', 'open', ${o.grupo === true}, ${q(o.daConversa)},
        now() - interval '${o.min} minutes', now() - interval '${o.min} minutes', now() - interval '${o.min} minutes');
    ${o.semLead ? "" : `insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, contact_id, owner_user_id, sdr_user_id, status, last_activity_at)
      values ('${c.lead}', '${org}', '${funil(org)}', '${etapa(org)}', 'Lead 0663', '${c.contato}', ${q(o.dono)}, ${q(o.sdr)}, 'open', now());`}`);
  return c;
}
/** A rodada de uma loja, sempre aberta: os cortes são 5 e 15 min atrás. */
const rodada = (org = ORG, desde = "now() - interval '3 days'") =>
  JSON.parse(lastLine(sql(`select public.fn_iavek_avisar_cliente_esperando('${org}', ${desde}, now() - interval '5 minutes', now() - interval '15 minutes');`))) as Record<string, number>;
const quem = (c: Caso): string[] =>
  lastLine(sql(`select coalesce(string_agg(user_id::text, ',' order by user_id::text), '-') from public.notificacoes where tipo = 'cliente_esperando' and dados->>'conversation_id' = '${c.conversa}';`))
    .split(",").filter((x) => x !== "-");
const dados = (c: Caso, u: string) =>
  JSON.parse(lastLine(sql(`select dados from public.notificacoes where tipo = 'cliente_esperando' and dados->>'conversation_id' = '${c.conversa}' and user_id = '${u}';`))) as Record<string, unknown>;
const passaram = (c: Caso, min: number) => sql(`update public.conversations set awaiting_since = now() - interval '${min} minutes' where id = '${c.conversa}';`);

beforeAll(() => {
  sql(`${PESSOAS.map((p, i) => `insert into auth.users (id, email) values ('${p}', 'c560-${i}@invariant.test');`).join("\n")}
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}', 'c560-a', 'Org 0663', 'A'), ('${ORG_SEM_GERENTE}', 'c560-b', 'Org B 0663', 'B');
    ${membro(DONO, ORG, "agent", "vendedor")}
    ${membro(NOVO_DONO, ORG, "agent", "vendedor")}
    ${membro(GERENTE, ORG, "manager", "gerente")}
    ${membro(APOIO, ORG, "agent", "apoio")}
    ${membro(SDR_COM_PAPEL_DE_GERENTE, ORG, "manager", "sdr")}
    ${membro(SDR_FOLLOWUP, ORG, "agent", "sdr_followup")}
    ${membro(ADMIN_SEM_FUNCAO, ORG, "admin", null)}
    ${membro(GERENTE_SAIU, ORG, "manager", "gerente", true)}
    ${membro(DONO_SAIU, ORG, "agent", "vendedor")}
    ${membro(B_ADMIN, ORG_SEM_GERENTE, "admin", null)}
    ${membro(B_SDR_GERENTE, ORG_SEM_GERENTE, "manager", "sdr")}
    update public.crm_pipelines set is_default = false where organization_id in ('${ORG}', '${ORG_SEM_GERENTE}');
    ${[ORG, ORG_SEM_GERENTE].map((o, i) => `
      insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted) values ('${sessao(o)}', '${o}', 'c560-${i}', '\\x00'::bytea);
      insert into public.crm_pipelines (id, organization_id, name, slug, is_default) values ('${funil(o)}', '${o}', 'Padrão', 'c560-${i}', true);
      insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position) values ('${etapa(o)}', '${o}', '${funil(o)}', 'Novo', 'novo', 1000);`).join("\n")}`);
});

describe("0663: quem recebe", () => {
  it("antes dos 5 min, ninguém", () => {
    const c = espera({ min: 4, dono: DONO });
    rodada();
    expect(quem(c)).toEqual([]);
  });

  it("aos 5 min, SÓ o responsável; a rodada seguinte não repete", () => {
    const c = espera({ min: 6, dono: DONO, sdr: SDR_FOLLOWUP });
    rodada();
    rodada();
    expect(quem(c)).toEqual([DONO]);
    expect(dados(c, DONO)).toEqual({ conversation_id: c.conversa, minutos: 5, para: "responsavel" });
  });

  it("aos 15 min, a gerência pela FUNÇÃO: nem a SDR com papel de gerente, nem o admin, nem quem saiu", () => {
    const c = espera({ min: 6, dono: DONO });
    rodada();
    passaram(c, 16);
    rodada();
    rodada();
    expect(quem(c)).toEqual([DONO, ...GERENCIA].sort());
    expect(dados(c, GERENTE)).toEqual({ conversation_id: c.conversa, minutos: 15, para: "gerencia", sem_responsavel: false });
  });

  it("sem responsável, direto a gerência aos 5 min, e só uma vez (os 15 não repetem)", () => {
    const c = espera({ min: 6, dono: null });
    rodada();
    expect(quem(c)).toEqual(GERENCIA);
    expect(dados(c, GERENTE)).toMatchObject({ minutos: 5, sem_responsavel: true });
    passaram(c, 20);
    rodada();
    expect(quem(c)).toEqual(GERENCIA);
  });

  it("o responsável que saiu da loja não conta: vai à gerência", () => {
    const c = espera({ min: 6, dono: DONO_SAIU });
    sql(`update public.user_organizations set revoked_at = now() where user_id = '${DONO_SAIU}';`);
    rodada();
    expect(quem(c)).toEqual(GERENCIA);
  });

  it("sem negócio aberto, vale a pessoa da conversa; com negócio, o dono dele vence", () => {
    const semLead = espera({ min: 6, semLead: true, daConversa: DONO });
    const comLead = espera({ min: 6, dono: NOVO_DONO, daConversa: DONO });
    rodada();
    expect(quem(semLead)).toEqual([DONO]);
    expect(quem(comLead)).toEqual([NOVO_DONO]);
  });

  it("o responsável que é gerente ganha 1 aviso só, o dele", () => {
    const c = espera({ min: 16, dono: GERENTE });
    rodada();
    expect(quem(c)).toEqual(GERENCIA);
    expect(dados(c, GERENTE)).toMatchObject({ minutos: 5, para: "responsavel" });
  });

  it("trocou o responsável ANTES dos 5 min: o dono antigo não recebe nada; trocou depois: o novo recebe, o antigo não ganha outro", () => {
    const antes = espera({ min: 4, dono: DONO });
    const depois = espera({ min: 6, dono: DONO });
    rodada();
    sql(`update public.crm_leads set owner_user_id = '${NOVO_DONO}' where id in ('${antes.lead}', '${depois.lead}');`);
    passaram(antes, 6);
    rodada();
    expect(quem(antes)).toEqual([NOVO_DONO]);
    expect(quem(depois)).toEqual([DONO, NOVO_DONO].sort());
  });

  it("loja sem ninguém na função gerente: o admin recebe, a SDR com papel de gerente continua fora", () => {
    const c = espera({ min: 16, org: ORG_SEM_GERENTE, dono: null });
    rodada(ORG_SEM_GERENTE);
    expect(quem(c)).toEqual([B_ADMIN]);
  });
});

describe("0663: o que não avisa", () => {
  it("grupo, contato pessoal, conversa fechada e quem já foi respondido", () => {
    const grupo = espera({ min: 20, dono: DONO, grupo: true });
    const pessoal = espera({ min: 20, dono: DONO, pessoal: true });
    const fechada = espera({ min: 20, dono: DONO });
    const respondida = espera({ min: 20, dono: DONO });
    sql(`update public.conversations set status = 'closed' where id = '${fechada.conversa}';
      update public.conversations set ultima_resposta_em = now() where id = '${respondida.conversa}';`);
    rodada();
    for (const c of [grupo, pessoal, fechada, respondida]) expect(quem(c)).toEqual([]);
  });

  it("ligar não despeja o passado: só mensagem que chegou depois de 'desde', e a conta começa ali", () => {
    const velha = espera({ min: 60, dono: DONO });
    const insistiu = espera({ min: 60, dono: DONO });
    sql(`update public.conversations set last_inbound_at = now() - interval '1 minute' where id = '${insistiu.conversa}';`);
    rodada(ORG, "now() - interval '3 minutes'");
    expect(quem(velha)).toEqual([]);
    expect(quem(insistiu)).toEqual([]);
    rodada(ORG, "now() - interval '8 minutes'");
    expect(quem(insistiu)).toEqual([DONO]);
    expect(quem(velha)).toEqual([]);
  });

  it("a rodada de uma loja não toca a outra", () => {
    const c = espera({ min: 20, org: ORG_SEM_GERENTE, dono: null });
    rodada(ORG);
    expect(quem(c)).toEqual([]);
  });
});

describe("0663: uma espera nova avisa de novo", () => {
  it("respondeu e o cliente voltou a esperar", () => {
    const c = espera({ min: 60, dono: DONO });
    rodada();
    const avisos = () => Number(lastLine(sql(`select count(*) from public.notificacoes where tipo = 'cliente_esperando' and user_id = '${DONO}' and dados->>'conversation_id' = '${c.conversa}';`)));
    expect(avisos()).toBe(1);
    sql(`update public.notificacoes set created_at = now() - interval '50 minutes' where dados->>'conversation_id' = '${c.conversa}';
      update public.conversations set ultima_resposta_em = now() - interval '40 minutes', last_inbound_at = now() - interval '6 minutes', awaiting_since = now() - interval '6 minutes' where id = '${c.conversa}';`);
    rodada();
    rodada();
    expect(avisos()).toBe(2);
  });

  it("pela porta de verdade (a mensagem que entra): insistir não recomeça a espera", () => {
    const c = espera({ min: 1, dono: DONO });
    sql(`update public.conversations set last_inbound_at = null, last_message_at = null, awaiting_since = null where id = '${c.conversa}';
      select public.fn_mark_conversation_message('${c.conversa}', 'inbound', 'x', now() - interval '7 minutes');
      select public.fn_mark_conversation_message('${c.conversa}', 'inbound', 'x', now() - interval '1 minute');`);
    rodada();
    expect(quem(c)).toEqual([DONO]);
  });
});

describe("0663: segurança", () => {
  it("uma conversa com problema não cala as outras, e a rodada conta a falha", () => {
    const c = espera({ min: 6, dono: DONO });
    const out = sql(`begin;
      alter table public.notificacoes add constraint c560_quebra check (user_id <> '${NOVO_DONO}') not valid;
      insert into public.contacts (id, organization_id, display_name) values ('${id(5, 900)}', '${ORG}', 'X');
      insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id, last_inbound_at, awaiting_since)
        values ('${id(6, 900)}', '${ORG}', '${id(5, 900)}', '${sessao(ORG)}', 'open', '${NOVO_DONO}', now() - interval '9 minutes', now() - interval '9 minutes');
      select 'R ' || (public.fn_iavek_avisar_cliente_esperando('${ORG}', now() - interval '3 days', now() - interval '5 minutes', now() - interval '15 minutes')->>'falhas');
      select 'N ' || count(*) from public.notificacoes where tipo = 'cliente_esperando' and dados->>'conversation_id' = '${c.conversa}';
      rollback;`);
    expect(out).toContain("R 1");
    expect(out).toContain("N 1");
  });

  it("só o servidor chama; corte trocado é recusado", () => {
    const f = "public.fn_iavek_avisar_cliente_esperando(uuid, timestamptz, timestamptz, timestamptz)";
    expect(lastLine(sql(`select has_function_privilege('anon', '${f}', 'execute')::text || has_function_privilege('authenticated', '${f}', 'execute')::text || has_function_privilege('service_role', '${f}', 'execute')::text;`))).toBe("falsefalsetrue");
    expect(() => sql(`select public.fn_iavek_avisar_cliente_esperando('${ORG}', now(), now() - interval '15 minutes', now());`)).toThrow(/cortes inválidos/);
  });

  it("o aviso não leva nome, telefone nem texto do cliente", () => {
    expect(lastLine(sql(`select string_agg(distinct k, ',' order by k) from public.notificacoes n, jsonb_object_keys(n.dados) k where n.tipo = 'cliente_esperando';`)))
      .toBe("conversation_id,minutos,para,sem_responsavel");
  });
});
