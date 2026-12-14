import { ROLE_RANK } from "@/lib/auth/types";

/**
 * ia.vek v1.6: a FUNÇÃO de quem trabalha na loja (SDR, vendedor, gerente).
 *
 * Mora em `interface_settings.funcao` do vínculo (sem migration) e decide só o
 * que a pessoa VÊ — menu e tela inicial. Permissão continua sendo do PAPEL
 * (viewer/agent/manager/admin): uma função nunca abre o que o papel não abre.
 * Sem função, nada muda (a interface de sempre).
 */
// ia.vek v1.7.1: "apoio" (Gerente de apoio, o fechador) e "suporte" (SDR de
// suporte, que observa a IA). Só "sdr" vira GUARDIÃO do lead: o gatilho da
// migration 0579 compara a função com 'sdr' exato, e nenhum outro valor dispara.
//
// ia.vek v1.7.5 (decisão do Rodrigo): só existe UM cargo de gerente. "apoio"
// continua no vocabulário GRAVADO (vínculos e convites antigos têm o valor, e
// nada da produção é reescrito), mas na TELA é apelido de "gerente"
// (`funcaoDaTela`) e saiu das listas de escolha (`FUNCOES_DE_ESCOLHA`).
// ia.vek v1.7.8: "analista_ficha" — vê SÓ as fichas (Passar Ficha). Para este
// vínculo o banco fecha o CRM inteiro (migration 0586: fn_user_org_ids e
// fn_user_role_in_org não o contam), e o layout o leva para /fichas.
// v1.9.50 (CRM-254, Rodrigo 11/11 "A sim, B sim, C sim, D sim"): "sdr_followup", o SDR de Follow-up. Dono dos leads do
// funil Follow-up (a passagem das 72h vai para ele; as ligações L3-L7 vão para o dono), VÊ só o Follow-up, e o lead que
// volta a falar fica com ele, que o passa ao vendedor como o guardião. NÃO dispara o guardião da 0579/0591 ('sdr' exato).
export const FUNCOES = ["sdr", "suporte", "vendedor", "apoio", "gerente", "analista_ficha", "sdr_followup"] as const;
export type Funcao = (typeof FUNCOES)[number];

/**
 * O que se ESCOLHE hoje (convite, Equipe, Ver como): sem o "apoio".
 * v1.9.21 (Guardião Leads): função única; "suporte" sai da escolha e, como o "apoio",
 * fica no vocabulário gravado para o vínculo antigo seguir funcionando até ser trocado.
 */
export const FUNCOES_DE_ESCOLHA = [
  "sdr",
  "sdr_followup",
  "vendedor",
  "gerente",
  "analista_ficha",
] as const satisfies readonly Funcao[];

/**
 * A função que a TELA usa: o "apoio" gravado vira "gerente" (mesmo menu, mesmo
 * Meu dia, mesmo Kanban). Valor desconhecido ou ausente: sem função.
 */
export function funcaoDaTela(v: unknown): Funcao | null {
  if (!ehFuncao(v)) return null;
  return v === "apoio" ? "gerente" : v;
}

export const ROTULO_DA_FUNCAO: Record<Funcao, string> = {
  // v1.9.6 (Rodrigo, 30/10): só o TEXTO muda — a chave segue "sdr" (a 0579 compara 'sdr' exato).
  sdr: "Guardião Leads",
  suporte: "Suporte IA",
  vendedor: "Vendedor",
  apoio: "Gerente de apoio",
  gerente: "Gerente",
  analista_ficha: "Analista de ficha",
  sdr_followup: "SDR de Follow-up",
};

/**
 * O que cada função vê no menu (além das portas essenciais: perfil, segurança
 * e, para quem administra, equipe e organização). Item que não existe na
 * instalação, ou que o papel não abre, simplesmente não aparece.
 */
// v1.9.45 (Maestro 213737): + o Radar, depois da Agenda da loja. Consequência da decisão do Rodrigo de 11/11 ("coloque em
// radar ... e transferir manualmente"): o gerente transfere os leads sem dono pelo radar, e precisa achá-lo no menu.
const MENU_GERENTE = ["/app/meu-dia", "/app/agenda", "/app/radar", "/app/pipeline", "/app/inbox"] as const;

export const DESTINOS_DA_FUNCAO: Record<Funcao, readonly string[]> = {
  // v1.9.6 (Rodrigo, 30/10): "literalmente apenas esses", nesta ordem (`MENU_DA_FUNCAO`).
  // Saem Entrada de leads, Tarefas, Contatos, Chamadas e Respostas rápidas. É
  // apresentação: o sino e os links diretos para a conversa continuam abrindo.
  // v1.9.7: + o Space do guardião, entre Meus leads e Agenda.
  // ia.vek v1.9.75 (Rodrigo 08/12, 'só o responsável vê'): o Space do guardião saiu (o guardião não vê mais o que passou).
  // ia.vek CRM-550 (Rodrigo, 14/12): + "Conversas" logo depois do item de leads (a exceção aprovada aos "apenas esses").
  sdr: ["/app/meu-dia", "/app/pipeline", "/app/inbox", "/app/agenda", "/app/meus-numeros"],
  // v1.9.7 (Rodrigo, 30/10): "exatamente" Meu dia · Meus leads · Agenda · Meus
  // dados. Saem Entrada de leads, Respostas rápidas, Funis, Contatos, Tarefas e
  // os "Ver tudo". Só menu: as rotas seguem abertas (sino, links diretos, a
  // resposta rápida dentro da conversa).
  // CRM-550: + "Conversas"; ele vê só as conversas dele (a RLS decide), sem o que está com a IA.
  vendedor: ["/app/meu-dia", "/app/pipeline", "/app/inbox", "/app/agenda", "/app/meus-numeros"],
  /**
   * Não vira guardião do lead. v1.9.6: o Espaço da IA saiu do menu (a rota
   * segue aberta para ela, ver `veEspacoDaIa`), a Entrada de leads é o
   * "Atendimento da IA" e não há "Meus leads" (ela não tem carteira).
   */
  // v1.9.6b (30/10): sem "Meus leads" — a Daiane humana não tem carteira; trabalha
  // onde a IA atende e passa o lead na mão (Transferir na conversa).
  suporte: ["/app/meu-dia", "/app/inbox", "/app/agenda", "/app/meus-numeros"],
  /**
   * ia.vek v1.7.5 (pedido do Rodrigo): o gerente CONTROLA e ACOMPANHA a equipe,
   * e o menu dele é só isto, em dois grupos com nome próprio
   * (`MENU_DO_GERENTE`). Saem Espaço da IA, Radar, respostas rápidas, contatos,
   * tarefas soltas (viraram um bloco do Meu dia), casos, desempenho, atividades,
   * equipe, distribuição, etiquetas e notificações. É APRESENTAÇÃO: o que ele
   * pode abrir continua decidido pelo papel e pela RLS — o contato aberto a
   * partir do Kanban, por exemplo, segue abrindo.
   */
  gerente: MENU_GERENTE,
  /** v1.7.5: apelido do gerente (ver `funcaoDaTela`). */
  apoio: MENU_GERENTE,
  /** v1.7.8: o analista não usa o /app — o layout o leva para /fichas. */
  analista_ficha: [],
  /** v1.9.50 (CRM-254): o SDR de Follow-up — o dia, os leads do Follow-up, a agenda e os números dele. */
  sdr_followup: ["/app/meu-dia", "/app/pipeline", "/app/inbox", "/app/agenda", "/app/meus-numeros"],
};

export function ehFuncao(v: unknown): v is Funcao {
  return typeof v === "string" && (FUNCOES as readonly string[]).includes(v);
}

/** O destino está no menu desta função? (sem função: tudo) */
export function funcaoMostra(funcao: Funcao | undefined | null, href: string): boolean {
  const f = funcaoDaTela(funcao);
  return !f || DESTINOS_DA_FUNCAO[f].includes(href);
}

/**
 * ia.vek v1.7.5: o menu do gerente, com os grupos e rótulos que o Rodrigo pediu.
 * A ordem aqui é a ordem na barra. Só desenho: quem decide se o destino existe
 * para a pessoa continua sendo `DESTINOS_DA_FUNCAO` + papel.
 */
export const MENU_DO_GERENTE = [
  {
    id: "iavek-controle",
    label: "Controle e análise",
    itens: [
      { href: "/app/meu-dia", label: "Meu dia" },
      { href: "/app/agenda", label: "Agenda da loja" },
      { href: "/app/radar", label: "Radar" },
    ],
  },
  {
    id: "iavek-acompanhamento",
    label: "Acompanhamento",
    itens: [
      // v1.9.8 (CRM-218, ok do Rodrigo 31/10): o "Kanban por vendedor" abre o
      // Pipeline da loja (um funil, botão Novos / Follow-up / Todos, o seletor de
      // vendedor). A lista de funis segue aberta pelo endereço.
      { href: "/app/pipeline", label: "Kanban por vendedor" },
      { href: "/app/inbox", label: "Atendimento do lead" },
    ],
  },
] as const;

/**
 * ia.vek v1.9.6: o menu do guardião e do Suporte IA (v1.9.7: e do vendedor), com os rótulos que o
 * Rodrigo pediu, na ordem da barra. Mesmo princípio do `MENU_DO_GERENTE`.
 * v1.9.7: o "Space do guardião" entra entre Meus leads e Agenda.
 */
export const MENU_DA_FUNCAO: Partial<
  Record<Funcao, ReadonlyArray<{ id: string; label: string; itens: ReadonlyArray<{ href: string; label: string }> }>>
> = {
  gerente: MENU_DO_GERENTE,
  apoio: MENU_DO_GERENTE,
  // v1.9.50 (CRM-254): o SDR de Follow-up.
  sdr_followup: [
    {
      id: "iavek-sdr-followup",
      label: "Meu trabalho",
      itens: [
        { href: "/app/meu-dia", label: "Meu dia" },
        { href: "/app/pipeline", label: "Leads do Follow-up" },
        { href: "/app/inbox", label: "Conversas" },
        { href: "/app/agenda", label: "Agenda" },
        { href: "/app/meus-numeros", label: "Meus dados" },
      ],
    },
  ],
  sdr: [
    {
      id: "iavek-guardiao",
      label: "Meu trabalho",
      itens: [
        { href: "/app/meu-dia", label: "Meu dia" },
        { href: "/app/pipeline", label: "Meus leads" },
        { href: "/app/inbox", label: "Conversas" },
        { href: "/app/agenda", label: "Agenda" },
        { href: "/app/meus-numeros", label: "Meus dados" },
      ],
    },
  ],
  vendedor: [
    {
      id: "iavek-vendedor",
      label: "Meu trabalho",
      itens: [
        { href: "/app/meu-dia", label: "Meu dia" },
        { href: "/app/pipeline", label: "Meus leads" },
        { href: "/app/inbox", label: "Conversas" },
        { href: "/app/agenda", label: "Agenda" },
        { href: "/app/meus-numeros", label: "Meus dados" },
      ],
    },
  ],
  suporte: [
    {
      id: "iavek-suporte-ia",
      label: "Meu trabalho",
      itens: [
        { href: "/app/meu-dia", label: "Meu dia" },
        { href: "/app/inbox", label: "Atendimento da IA" },
        { href: "/app/agenda", label: "Agenda" },
        { href: "/app/meus-numeros", label: "Meus dados" },
      ],
    },
  ],
};

export const ESPACO_DA_IA = "/app/espaco-ia";

/**
 * ia.vek v1.7.5: quem vê o Espaço da IA — o admin (sem função) e a função
 * "suporte". Com função, a função decide (por isso o "Ver como gerente" de um
 * admin mostra o que o gerente vê, sem o Espaço). Vale para o menu E para a rota.
 */
export function veEspacoDaIa(
  funcao: Funcao | undefined | null,
  role: string | null | undefined,
  platform = false,
): boolean {
  if (funcaoDaTela(funcao)) return funcao === "suporte";
  return platform || role === "admin";
}

/** O dia que é da própria pessoa: o da função gravada; sem função, conforme o papel. */
export function funcaoDoDia(funcao: unknown, role: string | null | undefined): Funcao {
  const daTela = funcaoDaTela(funcao); // "apoio" → "gerente" (v1.7.5)
  if (daTela) return daTela;
  const rank = role ? (ROLE_RANK as Record<string, number>)[role] : undefined;
  return rank !== undefined && rank >= ROLE_RANK.manager ? "gerente" : "vendedor";
}

/**
 * ia.vek v1.9.52.5 (CRM-410, Rodrigo 15/11): o Meu dia PESSOAL (os meus leads, as minhas ligações de hoje, os
 * meus próximos passos, as minhas propostas). O SDR de Follow-up caía no dia do GERENTE, que só tem contagens da
 * loja: ele ficava sem a fila de ligações. Agora ele tem o dia do vendedor (o desenho do SDR, sem a fila das 72h
 * e sem a meta de agendamentos, que são do SDR de entrada).
 */
export function temDiaPessoal(funcao: Funcao): boolean {
  return funcao === "sdr" || funcao === "suporte" || funcao === "vendedor" || funcao === "sdr_followup";
}

/** A fila dos leads novos das 72h e a meta do dia: só o SDR de entrada (e o Suporte IA). */
export function temFilaDoSdr(funcao: Funcao): boolean {
  return funcao === "sdr" || funcao === "suporte";
}

/**
 * ia.vek v1.9.17: quem pode pedir o dia de qual função. Quem administra escolhe qualquer
 * uma (o "Ver como"); os demais, a própria.
 */
export function podePedirODia(
  pedida: unknown,
  quem: { funcao: unknown; role: string | null | undefined; administra: boolean },
): boolean {
  const alvo = funcaoDaTela(pedida);
  if (!alvo) return false;
  return quem.administra || alvo === funcaoDoDia(quem.funcao, quem.role);
}

/** ia.vek v1.9.17: a tela de Tarefas segue o menu da função, para quem atende. */
export function abreATelaDeTarefas(
  funcao: unknown,
  role: string | null | undefined,
  administra: boolean,
  /** ia.vek (decisão do Rodrigo 17/11): a lista PRÓPRIA da pessoa (só quando `personalizada`) também abre a tela. */
  interfaceDaPessoa?: { personalizada?: boolean; destinos?: readonly string[] } | null,
): boolean {
  if (administra || role !== "agent") return true;
  const f = funcaoDaTela(funcao);
  if (!f || DESTINOS_DA_FUNCAO[f].includes("/app/tasks")) return true;
  // a privacidade fica com a RLS de crm_tasks (o agent vê só as dele): abrir a tela não abre dados de ninguém
  return interfaceDaPessoa?.personalizada === true && (interfaceDaPessoa.destinos ?? []).includes("/app/tasks");
}

/**
 * ia.vek v1.9.18: na loja, o primeiro envio de quem atende assume a conversa sem dono.
 * O vendedor não: ele nunca pega lead sem dono.
 */
export function primeiroEnvioAssume(funcao: unknown, role: string | null | undefined): boolean {
  const f = funcaoDaTela(funcao);
  if (f === "vendedor" || f === "analista_ficha") return false;
  return f !== null || role === "admin" || role === "manager";
}

/**
 * ia.vek v1.9.19: Funis não fazem parte da tela do vendedor, nem pelo endereço. O guardião e as
 * demais funções seguem com eles. CRM-550 (Rodrigo, 14/12): a Entrada saiu daqui, virou "Conversas" para todos.
 */
export function abreFunis(funcao: unknown): boolean {
  return funcaoDaTela(funcao) !== "vendedor";
}

/**
 * ia.vek CRM-244 (Fase 1, decisão do Rodrigo, 06/11): trocar o responsável é SÓ de guardião,
 * gerente e admin (o admin é o vínculo sem função: a interface de sempre). Vendedor, Suporte IA
 * e Analista de ficha não veem a opção e o servidor recusa (confirmado pelo Maestro, 06/11).
 */
export function trocaResponsavel(funcao: unknown): boolean {
  const f = funcaoDaTela(funcao);
  return f === null || f === "sdr" || f === "gerente";
}

/** ia.vek v1.9.20: depois de vendido, só gerente e admin corrigem valor e data (0608). */
export function corrigeVenda(funcao: unknown, papel: string | null | undefined): boolean {
  return papel === "admin" || papel === "manager" || funcao === "gerente" || funcao === "apoio";
}

/**
 * ia.vek CRM-550: quem usa "Conversas" só com os filtros simples (Não respondidas × Todas), sem as abas Fila, Minhas,
 * Fechadas, Arquivadas e Automático. Gerente, admin e Suporte IA seguem com as abas.
 */
export function conversasSimples(funcao: unknown): boolean {
  const f = funcaoDaTela(funcao);
  return f === "vendedor" || f === "sdr" || f === "sdr_followup";
}

/** CRM-550 (27/11): o filtro Humanos × IA é do guardião para cima; vendedor e SDR de Follow-up não têm. */
export function filtraHumanosOuIa(funcao: unknown): boolean {
  const f = funcaoDaTela(funcao);
  return f !== "vendedor" && f !== "sdr_followup" && f !== "analista_ficha";
}
