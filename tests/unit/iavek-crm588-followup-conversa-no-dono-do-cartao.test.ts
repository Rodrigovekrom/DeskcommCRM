/**
 * ia.vek CRM-588 (0665, era a 0660 da v1.9.76 antiga; decisão do Rodrigo de 09/12, Maestro 013910): no FOLLOW-UP também, o cartão e a conversa se juntam
 * no DONO DO CARTÃO (o SDR de follow-up). Estes testes provam o TEXTO da migration e do baseline; a prova de comportamento
 * é a sessão no banco de teste (roteiro à parte).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ler = (p: string) => readFileSync(p, "utf8");
const MIG = "supabase/migrations/20261229160000_0665_iavek_followup_conversa_no_dono_do_cartao.sql";
const MIG_0657 = "supabase/migrations/20261208140000_0657_iavek_cartao_e_conversa_juntos.sql";
const semComentario = (s: string) =>
  s
    .split("\n")
    .filter((l) => !l.trimStart().startsWith("--"))
    .join("\n");
const corpoEm = (sql: string, nome: string, ultima = false) => {
  const marca = `create or replace function public.${nome}()`;
  const i = ultima ? sql.lastIndexOf(marca) : sql.indexOf(marca);
  expect(i).toBeGreaterThanOrEqual(0);
  return sql.slice(i, sql.indexOf("$$;", sql.indexOf("as $$", i)) + 3);
};
const sql = semComentario(ler(MIG));
const b = corpoEm(sql, "fn_iavek_conversa_segue_o_cartao");
const antes = corpoEm(semComentario(ler(MIG_0657)), "fn_iavek_conversa_segue_o_cartao");

describe("0665: no Follow-up também o cartão leva a conversa ao dono do cartão", () => {
  it("a exceção do Follow-up SAI (sem v_fu e sem a leitura do funil Follow-up)", () => {
    expect(b).not.toMatch(/v_fu/);
    expect(b).not.toMatch(/'followup'/);
    expect(antes).toMatch(/if new\.pipeline_id is not distinct from v_fu then/);
  });

  it("o resto é o corpo da 0657: as mesmas guardas, a mesma conversa e a mesma função da tela", () => {
    expect(b).toMatch(/new\.owner_user_id is null\s*\n\s*or new\.owner_user_id is not distinct from old\.owner_user_id\s*\n\s*or new\.status <> 'open'\s*\n\s*or new\.contact_id is null/);
    expect(b).toContain("coalesce(c.is_group, false) = false");
    expect(b).toContain("c.status <> 'archived'");
    expect(b).toContain("order by c.last_message_at desc nulls last");
    expect(b).toMatch(/v_conv\.assigned_to_user_id is null\s*\n\s*or v_conv\.assigned_to_user_id = new\.owner_user_id/);
    expect(b).toContain("perform public.fn_conversation_assign(new.organization_id, v_conv.id, new.owner_user_id, 'transfer');");
    const liga = b.indexOf("set_config('iavek.conversa_segue_o_cartao', 'on', true)");
    const troca = b.indexOf("fn_conversation_assign(");
    const desliga = b.indexOf("set_config('iavek.conversa_segue_o_cartao', '', true)");
    expect(liga).toBeGreaterThan(0);
    expect(troca).toBeGreaterThan(liga);
    expect(desliga).toBeGreaterThan(troca);
    expect(b).toContain("'conversation_transferred'");
    expect(b).toContain("jsonb_build_object('origem', 'gatilho_0665')");
    expect(b).toMatch(/security definer\s*\n\s*set search_path = public, pg_temp/);
  });

  it("só a função muda: o gatilho fica o da 0657, e o outro sentido (a conversa leva o cartão) não é tocado", () => {
    expect(sql).not.toMatch(/create trigger/i);
    expect(sql).not.toMatch(/drop trigger/i);
    expect(sql).not.toMatch(/fn_iavek_lead_segue_a_conversa/);
    expect(sql).toContain("revoke execute on function public.fn_iavek_conversa_segue_o_cartao() from public, anon, authenticated;");
  });

  it("nenhum id nem slug de org fixo", () => {
    expect(sql).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(sql).not.toMatch(/fenomenos|slug\s*=/i);
  });

  it("o baseline termina com o corpo da 0665 (a última definição vence)", () => {
    const base = semComentario(ler("supabase/baseline.sql"));
    const ultima = corpoEm(base, "fn_iavek_conversa_segue_o_cartao", true);
    expect(ultima).toBe(b);
  });
});
