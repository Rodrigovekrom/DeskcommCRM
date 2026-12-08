/**
 * ia.vek v1.9.75 (Rodrigo 08/12, 'só o responsável vê') — o lado do APP.
 *
 * Depois que o lead passa a outra pessoa, só o DONO (crm_leads.owner_user_id) vê e responde. O guardião
 * (crm_leads.sdr_user_id, o SDR que passou) deixa de ver o lead, não recebe mais aviso dele e não usa mais Reativar,
 * "Voltar para 72h", Manter nem trocar o vendedor. Gerente e admin seguem vendo tudo. A coluna sdr_user_id fica como
 * rastro (a esteira e a reativação do servidor seguem lendo, sem mudança aqui).
 *
 * Cercas de texto nas rotas (o padrão deste repositório para rota que depende de sessão e banco) e, onde dá, o
 * comportamento de verdade com dublês. O lado do banco (RLS e avisos de gatilho) tem o teste próprio da migration.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { DESTINOS_DA_FUNCAO, FUNCOES } from "@/lib/iavek/funcoes";
import { podePassarOLead } from "@/lib/iavek/sdr-marca-direto";
import { NAV_DESTINATIONS, sidebarGroups } from "@/lib/navigation/registry";

const ler = (p: string) => readFileSync(p, "utf8");
/** O código sem os comentários (as notas de versão citam o sdr_user_id de propósito). */
const codigo = (p: string) =>
  ler(p)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

describe("1. a carteira do SDR no Pipeline é só a de DONO", () => {
  it("o quadro (board) recorta pelo dono para os dois lados, sem o OU guardião", () => {
    const b = codigo("app/api/v1/pipelines/[id]/board/route.ts");
    expect(b).not.toMatch(/sdr_user_id/);
    expect(b).toContain('consultaDeLeads = consultaDeLeads.eq("owner_user_id", user.id);');
  });

  it("os contadores do Pipeline (painel) usam o MESMO recorte de dono", () => {
    const p = codigo("app/api/v1/iavek/pipeline/painel/route.ts");
    expect(p).not.toMatch(/sdr_user_id/);
    expect(p).toContain('const recortada = recorte.tipo === "carteira" ? consulta.eq("owner_user_id", eu) : consulta;');
  });
});

describe("2. Meu dia: os meus leads são os de que sou dono; a lista 'que eu guardo' acabou", () => {
  const r = codigo("app/api/v1/iavek/meu-dia/route.ts");
  it("a consulta dos meus leads filtra o dono e não lê o guardião", () => {
    expect(r).not.toMatch(/sdr_user_id/);
    expect(r).toMatch(/\.eq\("status", "open"\)\s*\.eq\("owner_user_id", eu\)\s*\.order\("updated_at"/);
  });
  it("sem 'guardados' nem o próximo passo do dono de outra pessoa", () => {
    expect(r).not.toMatch(/guardados|passosDosGuardados|nomesDosDonos/);
    expect(r).toContain('papel: "dono" as const,');
    expect(r).toContain("comConversa({ ...l, dono_nome: null, proximo_passo_do_dono: null })");
  });
  it("a tela não tem mais o selo 'Você é o guardião'", () => {
    const tela = codigo("components/iavek/MeuDia.tsx");
    expect(tela).not.toContain("selo-guardiao");
    expect(tela).not.toContain("Você é o guardião");
  });
});

describe("3. o Space do guardião saiu", () => {
  it("de nenhum menu de função e do catálogo", () => {
    for (const f of FUNCOES) expect(DESTINOS_DA_FUNCAO[f]).not.toContain("/app/space-do-guardiao");
    expect(NAV_DESTINATIONS.map((d) => d.href)).not.toContain("/app/space-do-guardiao");
    for (const f of FUNCOES) {
      const hrefs = sidebarGroups(false, "agent", { preset: "completa", funcao: f }).flatMap((g) => g.items.map((i) => i.href));
      expect(hrefs).not.toContain("/app/space-do-guardiao");
    }
  });
  it("a página só redireciona ao Meu dia; a rota responde vazia sem ler o banco", () => {
    expect(codigo("app/app/space-do-guardiao/page.tsx")).toMatch(/redirect\("\/app\/meu-dia"\)/);
    const rota = codigo("app/api/v1/iavek/space-do-guardiao/route.ts");
    expect(rota).not.toMatch(/\.from\(|createAdminClient|sdr_user_id/);
    expect(rota).toContain("ok({ horas: null, linhas, vendedores: [] }, { requestId })");
  });
});

describe("4. Meus números: 'leads comigo' é só o que sou dono", () => {
  it("o contador de abertos filtra o dono; o OU guardião fica só no 'vendidos' (crédito, não acesso)", () => {
    const r = codigo("app/api/v1/iavek/meus-numeros/route.ts");
    expect(r).toContain('contar(leads().eq("status", "open").eq("owner_user_id", eu)),');
    expect(r).not.toMatch(/eq\("status", "open"\)\.or\(meus\)/);
    expect(r).toMatch(/eq\("status", "won"\)\.or\(meus\)/);
  });
});

describe("5. os avisos do app não vão mais ao guardião", () => {
  it("o aviso do grupo (lead com dono) vai ao GERENTE (Maestro 190352), nunca ao vendedor nem ao guardião", () => {
    const h = codigo("lib/iavek/aviso-de-ajuda.handler.ts");
    expect(h).not.toMatch(/sdr_user_id|owner_user_id/);
    expect(h).toContain('.eq("interface_settings->>funcao", "gerente")');
    expect(h).toContain('return { destinos: ids, por: "gerente" };');
  });
  it("a Compra futura: o push vai ao dono, e a reserva da ligação dos 7 dias é o dono", () => {
    expect(codigo("lib/iavek/compra-futura/rodada.ts")).not.toMatch(/sdr_user_id/);
    expect(codigo("lib/iavek/compra-futura/avisar-guardiao.ts")).not.toMatch(/guardiaoId|sdr_user_id/);
    expect(codigo("app/api/v1/leads/[id]/move/route.ts")).toContain(
      "donoId: (lead as { owner_user_id?: string | null }).owner_user_id ?? null,",
    );
  });
});

describe("6. botões e permissões: o dono ou a gestão, nunca o guardião", () => {
  const p = codigo("app/api/v1/iavek/passagem/route.ts");
  it("Reativar e 'Voltar para 72h': dono ou gestão", () => {
    expect(p).toContain("reativar: c.loja && aberto && c.noFollowup && (souDono || c.souGestor),");
    expect(p).toContain("voltar_72h: c.loja && aberto && c.noFollowup && (souDono || c.souGestor),");
  });
  it("Negociar: o SDR dono ou a gestão; trocar o vendedor: só a gestão", () => {
    expect(p).toContain("(c.souGestor || (sdr && souDono))");
    expect(p).toContain("podeTrocarVendedor({ souGuardiao: false, souGestor: c.souGestor, dentroDas72h: c.dentroDas72h })");
    expect(p).toContain('return proibido("Só a gerência troca o vendedor.");');
  });
  it("as tarefas da passagem, o Manter (rota e painel) e a volta pela ligação não aceitam mais o guardião", () => {
    expect(codigo("app/api/v1/iavek/passagem/tarefas/route.ts")).not.toMatch(/sdr_user_id/);
    expect(codigo("app/api/v1/iavek/esteira/manter/route.ts")).not.toMatch(/sdr_user_id/);
    expect(codigo("app/api/v1/contacts/[id]/painel-iavek/route.ts")).not.toMatch(/sdr_user_id/);
    expect(codigo("lib/iavek/voltar-72h-pela-ligacao.ts")).toContain("const podeVoltar = lead.owner_user_id === args.userId || gestao;");
  });
});

describe("7. o resto do app que dava acesso pelo guardião", () => {
  it("a primeira mensagem e o 'contato próprio' (ligar) contam só o dono", () => {
    const pm = codigo("app/api/v1/iavek/primeira-mensagem/route.ts");
    expect(pm).not.toMatch(/sdr_user_id/);
    expect(pm).toContain('.eq("owner_user_id", eu)');
    expect(codigo("lib/iavek/contato-proprio.ts")).not.toMatch(/sdr_user_id/);
  });

  it("o SDR não passa mais o lead que só guarda (já com outro dono)", () => {
    expect(podePassarOLead({ owner_user_id: "vendedor", sdr_user_id: "eu" }, "eu")).toBe(false);
    expect(podePassarOLead({ owner_user_id: null, sdr_user_id: "eu" }, "eu")).toBe(true);
    expect(podePassarOLead({ owner_user_id: "eu", sdr_user_id: "eu" }, "eu")).toBe(true);
  });

  it("varredura: nenhuma comparação/filtro pelo guardião fora dos 3 usos conhecidos", () => {
    // Os 3 que ficam: o 'vendidos' dos Meus números (crédito), o Devolver (não devolver a quem já tem o lead) e o
    // rodízio do agendamento (só grava o guardião quando o lead não tem dono nem guardião).
    const arquivos = [
      "app/api/v1/pipelines/[id]/board/route.ts",
      "app/api/v1/iavek/pipeline/painel/route.ts",
      "app/api/v1/iavek/meu-dia/route.ts",
      "app/api/v1/iavek/meus-numeros/route.ts",
      "app/api/v1/iavek/passagem/route.ts",
      "app/api/v1/iavek/passagem/tarefas/route.ts",
      "app/api/v1/iavek/esteira/manter/route.ts",
      "app/api/v1/iavek/primeira-mensagem/route.ts",
      "app/api/v1/iavek/space-do-guardiao/route.ts",
      "app/api/v1/iavek/pedidos-de-agendamento/route.ts",
      "app/api/v1/contacts/[id]/painel-iavek/route.ts",
      "lib/iavek/contato-proprio.ts",
      "lib/iavek/sdr-marca-direto.ts",
      "lib/iavek/voltar-72h-pela-ligacao.ts",
      "lib/iavek/aviso-de-ajuda.handler.ts",
    ];
    const achados = arquivos.flatMap((a) =>
      (codigo(a).match(/sdr_user_id\.eq\.|sdr_user_id ===|\.eq\("sdr_user_id"/g) ?? []).map((m) => `${a}: ${m}`),
    );
    expect(achados).toEqual([
      "app/api/v1/iavek/meus-numeros/route.ts: sdr_user_id.eq.",
      "app/api/v1/iavek/passagem/route.ts: sdr_user_id ===",
      "app/api/v1/iavek/pedidos-de-agendamento/route.ts: sdr_user_id ===",
    ]);
  });
});
