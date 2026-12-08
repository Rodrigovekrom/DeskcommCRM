/**
 * ia.vek v1.9.75 (0659; regra do Rodrigo de 08/12 "só o responsável vê"): o guardião (sdr_user_id) sai da visão do cartão, da
 * conversa e das tarefas, e dos avisos; a SDR de follow-up deixa de ver o funil Follow-up inteiro. Estes testes provam o TEXTO
 * da migration; o comportamento é provado na sessão do banco de teste (roteiro à parte, com controle vermelho).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ler = (p: string) => readFileSync(p, "utf8");
const sql = ler("supabase/migrations/20261208190000_0659_iavek_so_o_responsavel_ve.sql")
  .split("\n")
  .filter((l) => !l.trimStart().startsWith("--"))
  .join("\n");
const trecho = (de: string, ate: string) => {
  const i = sql.indexOf(de);
  expect(i).toBeGreaterThanOrEqual(0);
  return sql.slice(i, sql.indexOf(ate, i + de.length));
};

describe("0659: as políticas de visão perdem o guardião e o Follow-up inteiro", () => {
  const sel = trecho('create policy "crm_leads_select"', ");\n");
  const conv = trecho('create policy "conversations_select"', ");\n");
  const tar = trecho('create policy "crm_tasks_select"', ");\n");

  it("crm_leads_select: sem sdr_user_id e sem followups_que_cuido; com o dono, o sem dono e quem vê tudo", () => {
    expect(sel).not.toMatch(/sdr_user_id/);
    expect(sel).not.toMatch(/fn_iavek_followups_que_cuido/);
    expect(sel).toContain("owner_user_id = (select auth.uid())");
    expect(sel).toContain("owner_user_id is null");
    expect(sel).toContain("where v.ve_tudo");
    expect(sel).toContain("fn_iavek_corte_sem_dono()");
  });

  it("conversations_select: sem contatos_que_guardo e sem contatos_do_followup; com a do responsável e a sem dono", () => {
    expect(conv).not.toMatch(/fn_iavek_contatos_que_guardo|fn_iavek_contatos_do_followup/);
    expect(conv).toContain("assigned_to_user_id = (select auth.uid())");
    expect(conv).toContain("fn_iavek_contatos_escondidos_da_sdr()");
  });

  it("crm_tasks_select: sem o Follow-up inteiro; e as tarefas dos meus leads sem o guardião", () => {
    expect(tar).not.toMatch(/fn_iavek_followups_que_cuido/);
    const f = trecho("create or replace function public.fn_iavek_leads_das_minhas_tarefas()", "$$;");
    expect(f).not.toMatch(/sdr_user_id/);
    expect(f).toContain("l.owner_user_id = auth.uid()");
  });
});

describe("0659: mexer no cartão", () => {
  const upd = trecho('create policy "crm_leads_update"', "with check");
  const chk = trecho("with check", ";\n");
  it("o USING (quais posso mexer) perde o guardião e o Follow-up inteiro", () => {
    expect(upd).not.toMatch(/sdr_user_id|fn_iavek_followups_que_cuido/);
    expect(upd).toContain("fn_can_view_lead(organization_id, owner_user_id)");
  });
  it("o WITH CHECK fica o VIVO (com o guardião): é ele que deixa a SDR PASSAR o lead pela sessão", () => {
    expect(chk).toContain("(sdr_user_id = auth.uid())");
    expect(chk).toContain("fn_iavek_followups_que_cuido()");
  });
});

describe("0659: o alcance e os avisos", () => {
  it("responsavel_no_alcance: sem o guardião, com o sinal da 0657", () => {
    const f = trecho("create or replace function public.fn_iavek_responsavel_no_alcance()", "$$;");
    expect(f).not.toMatch(/fn_iavek_contatos_que_guardo/);
    expect(f).toContain("'iavek.conversa_segue_o_cartao'");
    expect(f).toContain("pg_trigger_depth() > 1");
  });
  it("os avisos ao guardião saem; lead_passado e tarefa_vencida ficam", () => {
    const m = trecho("create or replace function public.fn_iavek_notifica_mudanca_do_lead()", "$$;");
    const t = trecho("create or replace function public.fn_iavek_notifica_tarefa_vencida()", "$$;");
    expect(m).not.toMatch(/'guardiao_(ganho|perda|etapa)'|sdr_user_id|insert into public\.notificacoes[^;]*new\.sdr_user_id/);
    expect(m.match(/insert into public\.notificacoes/g)?.length).toBe(1);
    expect(m).toContain("'lead_passado'");
    expect(m).toContain("iavek.mudanca_administrativa");
    expect(t).not.toMatch(/'guardiao_tarefa_vencida'|sdr_user_id|v_sdr/);
    expect(t.match(/insert into public\.notificacoes/g)?.length).toBe(1);
    expect(t).toContain("'tarefa_vencida'");
  });
});

describe("0659: a troca de dono pela tela (fn_iavek_trocar_dono_do_lead, Maestro 183731)", () => {
  const f = trecho("create or replace function public.fn_iavek_trocar_dono_do_lead(", "$$;");
  it("SECURITY DEFINER com search_path fixo e sem SQL montado por texto", () => {
    expect(f).toContain("security definer");
    expect(f).toContain("set search_path = public, pg_temp");
    expect(f).not.toMatch(/\bexecute\b|format\(/i);
  });
  it("confere quem pede: sem sessão recusa; gestão pode; o SDR dono passando o PRÓPRIO pode; o resto recusa", () => {
    expect(f).toMatch(/if v_eu is null then\s*\n\s*raise exception/);
    expect(f).toContain("public.fn_is_platform_admin_full() or public.fn_role_at_least(p_org, 'manager')");
    expect(f).toMatch(/if p_dono = v_eu then\s*\n\s*raise exception/);
    expect(f).toMatch(/v_lead\.owner_user_id is distinct from v_eu\s*\n\s*or coalesce\(public\.fn_iavek_funcao_do_membro\(p_org, v_eu\), ''\) not in \('sdr', 'sdr_followup'\)/);
  });
  it("o dono novo tem de ser membro ATIVO da loja; fora da gestão, só lead aberto", () => {
    expect(f).toMatch(/uo\.user_id = p_dono and uo\.revoked_at is null\s*\n\s*and uo\.role in \('agent', 'manager', 'admin'\)/);
    expect(f).toContain("if v_lead.status is distinct from 'open' then");
  });
  it("trava otimista e trava de linha; só authenticated/service_role executam", () => {
    expect(f).toContain("for update");
    expect(f).toContain("v_lead.owner_user_id is distinct from p_dono_anterior");
    expect(sql).toContain("revoke execute on function public.fn_iavek_trocar_dono_do_lead(uuid, uuid, uuid, uuid) from public, anon;");
    expect(sql).toContain("grant execute on function public.fn_iavek_trocar_dono_do_lead(uuid, uuid, uuid, uuid) to authenticated, service_role;");
  });
});

describe("0659: produto, não loja", () => {
  it("sem org fixa", () => {
    expect(sql).not.toMatch(/fenomenos/i);
    expect(sql).not.toMatch(/'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'/);
  });
});
