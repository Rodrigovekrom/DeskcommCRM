/**
 * ia.vek v1.9.75 (0659; Maestro 183731): com "só o responsável vê", quem passa o lead a OUTRA pessoa deixa de vê-lo, e o
 * Postgres recusa o UPDATE pela sessão (prova de sessão 08/12, log e0dbe4aa: P2 CONTROLE). A edição do lead passa
 * a trocar o dono pela fn_iavek_trocar_dono_do_lead, chamada NA SESSÃO (o auth.uid de quem pede segue valendo lá dentro). O
 * lote é só do admin (que vê tudo) e segue com o UPDATE direto.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ler = (p: string) => readFileSync(p, "utf8");

describe("a edição do lead (PATCH)", () => {
  const h = ler("app/api/v1/leads/_handler.ts");
  const r = ler("app/api/v1/leads/[id]/route.ts");
  it("a rota marca o pedido que veio pela SESSÃO de uma pessoa", () => {
    expect(r).toContain('...(authz.via === "session" && actor.type === "user" ? { iavekTrocaDonoPelaFuncao: true as const } : {})');
  });
  it("o dono para OUTRA pessoa sai do patch da sessão e vai pela função, DEPOIS do resto", () => {
    expect(h).toMatch(/ctx\.iavekTrocaDonoPelaFuncao && trocouDono && novoDono && ctx\.actor\.type === "user" && novoDono !== ctx\.actor\.id/);
    expect(h).toContain('["owner_user_id", "owner_agent_id", "owner_kind", "assigned_at"].includes(k)');
    expect(h).toContain(".update(patchDaSessao)");
    const update = h.indexOf(".update(patchDaSessao)");
    const rpc = h.indexOf('supabase.rpc("fn_iavek_trocar_dono_do_lead"');
    expect(rpc).toBeGreaterThan(update);
  });
  it("a recusa do banco vira 403 com o motivo; o dono que mudou no meio vira 409", () => {
    expect(h).toMatch(/trocaErr\.code === "42501" \? 403 : trocaErr\.code === "22023" \? 400 : 500/);
    expect(h).toContain('r.motivo === "dono_mudou" ? "dono_mudou" : "not_found"');
  });
});

describe("o lote", () => {
  it("o lote é só do ADMIN (requireRole admin), que segue vendo o lead depois de passar: não precisa da função", () => {
    const b = ler("app/api/v1/leads/bulk/route.ts");
    expect(b).toContain('requireRole("admin", { requestId, resource: "crm_leads" })');
    expect(b).not.toContain("fn_iavek_trocar_dono_do_lead");
  });
});

import { recusaDaTrocaDeDono } from "@/lib/iavek/troca-de-dono";

describe("a regra conferida ANTES de gravar (Lupa 193726, risco 1): a mesma da função 0659", () => {
  const base = { eu: "S", gestao: false, minhaFuncao: "sdr", donoDeAgora: "S", statusDoLead: "open", donoNovo: "V", donoNovoAtivo: true };
  it("o SDR dono passa o próprio lead aberto", () => {
    expect(recusaDaTrocaDeDono(base)).toBeNull();
    expect(recusaDaTrocaDeDono({ ...base, minhaFuncao: "sdr_followup" })).toBeNull();
  });
  it("gestão pode; o dono novo de fora da loja é recusado até para a gestão", () => {
    expect(recusaDaTrocaDeDono({ ...base, gestao: true, minhaFuncao: "gerente", donoDeAgora: "X" })).toBeNull();
    expect(recusaDaTrocaDeDono({ ...base, gestao: true, donoNovoAtivo: false })).toBe("dono_novo_fora_da_loja");
  });
  it("recusas: lead alheio, vendedor, se atribuir, lead fechado", () => {
    expect(recusaDaTrocaDeDono({ ...base, donoDeAgora: "X" })).toBe("so_o_sdr_dono");
    expect(recusaDaTrocaDeDono({ ...base, minhaFuncao: "vendedor" })).toBe("so_o_sdr_dono");
    expect(recusaDaTrocaDeDono({ ...base, donoNovo: "S" })).toBe("so_a_gerencia_se_atribui");
    expect(recusaDaTrocaDeDono({ ...base, statusDoLead: "future" })).toBe("lead_fechado");
  });
  it("no PATCH, a conferência vem ANTES do UPDATE pela sessão; o 22023 vira 400", () => {
    const h = ler("app/api/v1/leads/_handler.ts");
    expect(h.indexOf("const motivo = recusaDaTrocaDeDono({")).toBeGreaterThan(0);
    expect(h.indexOf("const motivo = recusaDaTrocaDeDono({")).toBeLessThan(h.indexOf(".update(patchDaSessao)"));
    expect(h).toMatch(/trocaErr\.code === "22023" \? 400 : 500/);
  });
});
