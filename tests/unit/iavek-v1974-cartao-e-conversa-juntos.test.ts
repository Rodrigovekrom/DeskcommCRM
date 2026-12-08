/**
 * ia.vek v1.9.74 (0657; decisão do Rodrigo de 08/12, Maestro 123412/140416): o cartão e a conversa andam JUNTOS, nos dois
 * sentidos, por qualquer caminho, fora do funil Follow-up da esteira (que segue como hoje até o Rodrigo decidir).
 * A regra mora no BANCO (dois gatilhos): estes testes provam o texto da migration e que CADA caminho do servidor escreve
 * numa das duas colunas que os gatilhos vigiam. A prova de comportamento é a sessão no banco de teste (roteiro à parte).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ler = (p: string) => readFileSync(p, "utf8");
const MIG = "supabase/migrations/20261208140000_0657_iavek_cartao_e_conversa_juntos.sql";
const semComentario = (s: string) =>
  s
    .split("\n")
    .filter((l) => !l.trimStart().startsWith("--"))
    .join("\n");
const sql = semComentario(ler(MIG));
const corpo = (nome: string) => {
  const i = sql.indexOf(`create or replace function public.${nome}()`);
  expect(i).toBeGreaterThanOrEqual(0);
  return sql.slice(i, sql.indexOf("$$;", sql.indexOf("as $$", i)) + 3);
};

describe("0657: a conversa leva o cartão (fn_iavek_lead_segue_a_conversa)", () => {
  const a = corpo("fn_iavek_lead_segue_a_conversa");

  it("fora do Follow-up: TODO cartão aberto do contato vai a quem recebe a conversa (sem a condição do dono de antes)", () => {
    expect(a).toMatch(/l\.pipeline_id is distinct from v_fu\s*\n\s*or \(l\.owner_user_id is null and l\.owner_agent_id is null\)\s*\n\s*or l\.owner_user_id = old\.assigned_to_user_id/);
    expect(a).toContain("l.status = 'open'");
    expect(a).toContain("l.contact_id = new.contact_id");
    expect(a).toContain("l.organization_id = new.organization_id");
  });

  it("no Follow-up: a regra de antes, igual (só o sem dono e o do dono de antes da conversa)", () => {
    expect(a).toContain("(l.owner_user_id is null and l.owner_agent_id is null)");
    expect(a).toContain("l.owner_user_id = old.assigned_to_user_id");
  });

  it("só quando a conversa vai a uma PESSOA, outra, de contato, não grupo", () => {
    expect(a).toMatch(/new\.assigned_to_user_id is not null\s*\n\s*and new\.assigned_to_user_id is distinct from old\.assigned_to_user_id\s*\n\s*and new\.contact_id is not null\s*\n\s*and coalesce\(new\.is_group, false\) = false/);
    expect(a).toContain("l.owner_user_id is distinct from new.assigned_to_user_id");
  });

  it("cada cartão num bloco próprio: um recusado não derruba a conversa nem os outros", () => {
    expect(a).toMatch(/loop\s*\n\s*begin\s*\n\s*update public\.crm_leads l/);
    expect(a).toMatch(/exception when others then\s*\n\s*raise warning 'iavek 0657: o cartão % não seguiu a conversa %: %'/);
  });

  it("deixa rastro: assigned_at e a linha 'owner_changed' com o dono de antes (pessoa ou agente)", () => {
    expect(a).toContain("assigned_at = now()");
    expect(a).toContain("'owner_changed'");
    expect(a).toContain("'from_user_id', v_lead.owner_user_id, 'from_agent_id', v_lead.owner_agent_id");
    expect(a).toContain("'Trocou o responsável junto com a conversa'");
  });
});

describe("0657: o cartão leva a conversa (fn_iavek_conversa_segue_o_cartao, gatilho novo)", () => {
  const b = corpo("fn_iavek_conversa_segue_o_cartao");

  it("gatilho AFTER UPDATE OF owner_user_id em crm_leads", () => {
    expect(sql).toMatch(/create trigger trg_iavek_conversa_segue_o_cartao\s+after update of owner_user_id on public\.crm_leads\s+for each row execute function public\.fn_iavek_conversa_segue_o_cartao\(\);/);
  });

  it("só o cartão ABERTO que ganha uma PESSOA como dono, fora do Follow-up", () => {
    expect(b).toMatch(/new\.owner_user_id is null\s*\n\s*or new\.owner_user_id is not distinct from old\.owner_user_id\s*\n\s*or new\.status <> 'open'\s*\n\s*or new\.contact_id is null/);
    expect(b).toMatch(/if new\.pipeline_id is not distinct from v_fu then\s*\n\s*return null;/);
  });

  it("a MESMA conversa de passarAConversa: a mais recente, de pessoa, não arquivada", () => {
    expect(b).toContain("coalesce(c.is_group, false) = false");
    expect(b).toContain("c.status <> 'archived'");
    expect(b).toContain("order by c.last_message_at desc nulls last");
  });

  it("só a conversa que JÁ está com uma pessoa, e outra (a da IA/sem dono fica: pergunta 3)", () => {
    expect(b).toMatch(/v_conv\.assigned_to_user_id is null\s*\n\s*or v_conv\.assigned_to_user_id = new\.owner_user_id/);
  });

  it("pela função da tela (fn_conversation_assign, 'transfer'), com o sinal ligado SÓ em volta da troca", () => {
    const liga = b.indexOf("set_config('iavek.conversa_segue_o_cartao', 'on', true)");
    const troca = b.indexOf("public.fn_conversation_assign(new.organization_id, v_conv.id, new.owner_user_id, 'transfer')");
    const desliga = b.indexOf("set_config('iavek.conversa_segue_o_cartao', '', true)");
    expect(liga).toBeGreaterThan(0);
    expect(troca).toBeGreaterThan(liga);
    expect(desliga).toBeGreaterThan(troca);
    expect(b).toContain("'conversation_transferred'");
  });

  it("falha na conversa NÃO desfaz a troca do cartão (bloco com exceção e aviso)", () => {
    expect(b).toMatch(/exception when others then\s*\n\s*perform set_config\('iavek\.conversa_segue_o_cartao', '', true\);\s*\n\s*raise warning/);
  });
});

describe("0657: o alcance deixa passar só a conversa que segue o cartão", () => {
  const c = corpo("fn_iavek_responsavel_no_alcance");
  const vivo = (() => {
    const s = semComentario(ler("supabase/migrations/20261104025000_0606_iavek_ajuste_de_permissoes.sql"));
    const i = s.indexOf("create or replace function public.fn_iavek_responsavel_no_alcance()");
    return s.slice(i, s.indexOf("$$;", s.indexOf("as $$", i)) + 3);
  })();

  it("o corpo é o de antes + SÓ o retorno pelo sinal local", () => {
    const sinal = /  if coalesce\(current_setting\('iavek\.conversa_segue_o_cartao', true\), ''\) = 'on' and pg_trigger_depth\(\) > 1 then\n    return new;\n  end if;\n/;
    expect(c).toMatch(sinal);
    expect(c.replace(sinal, "")).toBe(vivo);
  });
});

describe("0657: produto, não loja; sem permissão a mais", () => {
  it("nenhum id nem slug de org fixo; o Follow-up vem de organizations.settings", () => {
    expect(sql).not.toMatch(/fenomenos/i);
    expect(sql).not.toMatch(/'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'/);
    expect(sql.match(/o\.settings->'esteira'->'followup'->>'pipeline_id'/g)?.length).toBe(2);
  });

  it("as 3 funções saem do alcance de public, anon e authenticated", () => {
    for (const f of ["fn_iavek_lead_segue_a_conversa", "fn_iavek_conversa_segue_o_cartao", "fn_iavek_responsavel_no_alcance"]) {
      expect(sql).toContain(`revoke execute on function public.${f}() from public, anon, authenticated;`);
    }
  });
});

describe("cada caminho do servidor escreve numa das colunas que os gatilhos vigiam", () => {
  // conversations.assigned_to_user_id -> o cartão segue; crm_leads.owner_user_id -> a conversa segue.
  it("painel da conversa (transferir/assumir): fn_conversation_assign", () => {
    expect(ler("app/api/v1/conversations/[id]/transfer/route.ts")).toMatch(/fn_conversation_assign/);
  });
  it("Transferir do cartão: a conversa (fn_conversation_assign) e o dono do cartão", () => {
    const r = ler("app/api/v1/conversations/[id]/transfer/route.ts");
    expect(r).toMatch(/\.update\(\{ owner_user_id: input\.to_user_id/);
  });
  it("trocar dono no cartão (gerente/admin/vendedor) e arrastar: o handler de leads e o move", () => {
    expect(ler("app/api/v1/leads/_handler.ts")).toMatch(/owner_user_id/);
    expect(ler("app/api/v1/leads/[id]/move/route.ts")).toMatch(/owner_user_id/);
  });
  it("lote, Assumir do Pipeline e a passagem: owner_user_id em crm_leads", () => {
    expect(ler("app/api/v1/leads/bulk/route.ts")).toMatch(/owner_user_id/);
    expect(ler("app/api/v1/iavek/pipeline/assumir/route.ts")).toMatch(/\.update\(\{ owner_user_id: eu/);
    expect(ler("supabase/migrations/20261203130000_0656_iavek_passar_lead.sql")).toMatch(/set owner_user_id = p_dono/);
  });
});
