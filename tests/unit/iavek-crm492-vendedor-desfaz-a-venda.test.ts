/**
 * ia.vek CRM-492/526 (0662; Rodrigo 17/11, "vendido B" e "vendido: as recomendadas"): o vendedor tira do Vendido o lead
 * DELE, com motivo; a data e o valor ficam no histórico; a gerência é avisada. O comportamento do banco está em
 * tests/invariants/iavek-vendedor-desfaz-a-venda-0662.test.ts; aqui, a frase, os códigos e o texto do SQL.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { fraseDaNotificacao, type NotificacaoDoSino } from "@/components/shell/SinoPessoal";
import { ACTIVITY_LABELS } from "@/lib/leads/activity-vocabulary";
import { recusaDeMotivoDaPerdaPeloBanco, statusDaRecusaPeloBanco } from "@/lib/leads/motivo-da-perda";

const ler = (p: string) => readFileSync(p, "utf8");
const MIG = "supabase/migrations/20261213210000_0662_iavek_vendedor_desfaz_a_venda.sql";
const VOLTA = "tests/invariants/fixtures/voltar-0662.sql";
const M0608 = "supabase/migrations/20261105020000_0608_iavek_aviso_de_venda_e_agendado.sql";

function corpo(arquivo: string, nome: string): string {
  const s = ler(arquivo);
  const i = s.lastIndexOf(`create or replace function public.${nome}()`);
  expect(i, `${nome} em ${arquivo}`).toBeGreaterThanOrEqual(0);
  return s.slice(i, s.indexOf("$$;", s.indexOf("as $$", i)) + 3);
}
function tipos(arquivo: string): string[] {
  const s = ler(arquivo);
  const i = s.lastIndexOf("add constraint notificacoes_tipo_check");
  const bloco = s
    .slice(i, s.indexOf("));", i))
    .split("\n")
    .filter((l) => !l.trimStart().startsWith("--"))
    .join("\n");
  return [...bloco.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
}

describe("CRM-492: as telas", () => {
  it("o sino diz quem desfez, de qual cliente e por quê", () => {
    const n = {
      id: "n-1",
      tipo: "venda_desfeita",
      lida: false,
      created_at: "2026-12-13T20:00:00Z",
      dados: { motivo: "O financiamento foi negado", valor_cents: 8_500_000 },
      lead_id: "l-1",
      lead_titulo: "Lead",
      contato_nome: "Cliente Teste",
      tarefa_titulo: null,
      ator_nome: "Vendedor Teste",
      conversation_id: null,
    } satisfies NotificacaoDoSino;
    expect(fraseDaNotificacao(n, (s) => s)).toBe(
      "Vendedor Teste desfez a venda de Cliente Teste: O financiamento foi negado",
    );
    expect(ACTIVITY_LABELS.venda_desfeita).toBe("Venda desfeita");
  });

  it("lead de outro é 403 com frase própria; sem motivo é 422 com o código que a tela já conhece", () => {
    const outro = recusaDeMotivoDaPerdaPeloBanco({ code: "PT403", message: "vendido_so_dono_tira: x" })!;
    expect(outro.mensagem).toBe("Só o responsável pelo lead ou um gerente tira do Vendido.");
    expect(statusDaRecusaPeloBanco(outro.codigo)).toBe(403);
    const sem = recusaDeMotivoDaPerdaPeloBanco({ code: "PT422", message: "vendido_sem_motivo: x" })!;
    expect(sem.codigo).toBe("motivo_da_reabertura_obrigatorio");
    expect(statusDaRecusaPeloBanco(sem.codigo)).toBe(422);
  });
});

describe("0662: migration, baseline e volta dizem a mesma coisa", () => {
  const FUNCOES = [
    "fn_iavek_venda_so_gerente_corrige",
    "fn_iavek_registra_venda_desfeita",
    "fn_iavek_aviso_de_venda",
  ];
  it.each(FUNCOES)("%s: o corpo da migration é o último do baseline", (f) => {
    expect(corpo("supabase/baseline.sql", f)).toBe(corpo(MIG, f));
  });

  it("a volta devolve as 2 funções da 0608 (sem os comentários) e tira a função nova", () => {
    const limpo = (s: string) => s.replace(/--[^\n]*/g, "").replace(/\s+/g, " ").trim();
    for (const f of ["fn_iavek_venda_so_gerente_corrige", "fn_iavek_aviso_de_venda"]) {
      expect(limpo(corpo(VOLTA, f))).toBe(limpo(corpo(M0608, f)));
    }
    expect(ler(VOLTA)).toContain("drop function if exists public.fn_iavek_registra_venda_desfeita();");
    // os avisos saem ANTES do check; o histórico fica
    const volta = ler(VOLTA);
    expect(volta.indexOf("delete from public.notificacoes where tipo = 'venda_desfeita'")).toBeLessThan(
      volta.indexOf("add constraint notificacoes_tipo_check"),
    );
    expect(volta).not.toMatch(/delete from public\.crm_lead_activities/);
  });

  it("o check do sino é a UNIÃO (Maestro 133859): a 0662 repete a lista da 0661, com 'venda_desfeita' e 'cliente_esperando'", () => {
    const antes = tipos("supabase/migrations/20261213200000_0661_iavek_proposta_enviada_pelo_vendedor.sql");
    expect(tipos(MIG)).toEqual(antes);
    expect(tipos(MIG)).toEqual(expect.arrayContaining(["venda_desfeita", "cliente_esperando", "proposta_enviada_pelo_vendedor"]));
    expect(tipos("supabase/baseline.sql")).toEqual(expect.arrayContaining(tipos(MIG)));
    expect(tipos(VOLTA)).toEqual(antes.filter((t) => t !== "venda_desfeita"));
  });

  it("o registro no histórico não está num bloco que engole erro; o aviso do sino está", () => {
    const f = corpo(MIG, "fn_iavek_registra_venda_desfeita");
    const registro = f.indexOf("insert into public.crm_lead_activities");
    const bloco = f.indexOf("if v_papel = 'dono' then");
    expect(registro).toBeGreaterThan(0);
    expect(registro).toBeLessThan(bloco);
    expect(f.slice(0, bloco)).not.toContain("exception when");
    expect(f.slice(bloco)).toContain("exception when others then");
  });
});
