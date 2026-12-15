/**
 * ia.vek CRM-440 (0661; Rodrigo 17/11, "proposta: liberar"): o vendedor envia a proposta direto ao cliente e a gerência é
 * avisada no sino. O comportamento da rota está em app/api/v1/proposals/[id]/send/route.test.ts; aqui, a frase do sino e
 * o texto do banco (migration, baseline e volta dizendo a mesma lista).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { fraseDaNotificacao, type NotificacaoDoSino } from "@/components/shell/SinoPessoal";

const ler = (p: string) => readFileSync(p, "utf8");
const NOVO = "proposta_enviada_pelo_vendedor";

/** Os tipos da ÚLTIMA vez que o arquivo recria o check do sino (sem os comentários). */
function tipos(arquivo: string): string[] {
  const s = ler(arquivo);
  const i = s.lastIndexOf("add constraint notificacoes_tipo_check");
  expect(i, arquivo).toBeGreaterThan(0);
  const bloco = s
    .slice(i, s.indexOf("));", i))
    .split("\n")
    .filter((l) => !l.trimStart().startsWith("--"))
    .join("\n");
  return [...bloco.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
}

describe("CRM-440: o aviso à gerência", () => {
  it("diz quem enviou e de qual cliente", () => {
    const n = {
      id: "n-1",
      tipo: NOVO,
      lida: false,
      created_at: "2026-12-13T20:00:00Z",
      dados: { proposta_id: "p-1" },
      lead_id: "l-1",
      lead_titulo: "Lead",
      contato_nome: "Cliente Teste",
      tarefa_titulo: null,
      ator_nome: "Vendedor Teste",
      conversation_id: null,
    } satisfies NotificacaoDoSino;
    expect(fraseDaNotificacao(n, (s) => s)).toBe("Vendedor Teste enviou a proposta de Cliente Teste ao cliente");
  });

  it("a 0661 só ACRESCENTA: os 24 tipos da 0652, na ordem, mais o novo e a UNIÃO com a 0662 e a 0663 (Maestro 133859)", () => {
    const antes = tipos("supabase/migrations/20261123140000_0652_iavek_resposta_de_outro.sql");
    expect(antes).toHaveLength(24);
    const depois = tipos("supabase/migrations/20261213200000_0661_iavek_proposta_enviada_pelo_vendedor.sql");
    expect(depois).toEqual([...antes, NOVO, "venda_desfeita", "cliente_esperando"]);
    expect(tipos("supabase/baseline.sql")).toEqual(expect.arrayContaining(depois));
  });

  it("a volta tira SÓ o tipo novo (a lista da 0652 mais os da união), e apaga os avisos do tipo ANTES de recriar o check", () => {
    const volta = ler("tests/invariants/fixtures/voltar-0661.sql");
    expect(tipos("tests/invariants/fixtures/voltar-0661.sql")).toEqual([
      ...tipos("supabase/migrations/20261123140000_0652_iavek_resposta_de_outro.sql"),
      "venda_desfeita",
      "cliente_esperando",
    ]);
    const apaga = volta.indexOf(`delete from public.notificacoes where tipo = '${NOVO}'`);
    expect(apaga).toBeGreaterThan(0);
    expect(apaga).toBeLessThan(volta.indexOf("add constraint notificacoes_tipo_check"));
  });
});
