/**
 * ia.vek economia de dados (c), desenho 3104248c: a ASSINATURA do quadro, num ponto só.
 *
 * A rede de segurança do quadro compara a assinatura da tela com a do servidor. As duas pontas TÊM de calcular igual:
 * a rota (`GET /api/v1/pipelines/:id/board?so=assinatura`) e o navegador (`useBoard`) importam esta função. Se uma
 * delas mudar sozinha, a rede diverge sempre (recarga inútil do quadro inteiro) ou nunca (quadro congelado).
 *
 * A assinatura é a contagem de cartões e o maior `updated_at`: sensível ao que o tempo real deveria ter trazido (lead
 * novo, movido, editado, saído da vista). Não vê a mudança só da CONVERSA: essa segue pelo evento de conversations.
 */
export function assinaturaDosLeads(leads: ReadonlyArray<{ updated_at?: string | null }> | null | undefined): string {
  const lista = leads ?? [];
  let maior = "";
  for (const l of lista) {
    const u = l.updated_at ?? "";
    if (u > maior) maior = u;
  }
  return assinaturaDeContagem(lista.length, maior);
}

/** O mesmo formato, quando a contagem e o maior updated_at vêm do banco (a rota leve, de tamanho fixo). */
export function assinaturaDeContagem(contagem: number, maiorUpdatedAt: string | null | undefined): string {
  return `${contagem}:${maiorUpdatedAt ?? ""}`;
}

/**
 * De quanto em quanto tempo a rede de segurança do quadro confere (o desenho pede 2-5 min; era 45 s, com o quadro
 * INTEIRO, ~8 MB puxados pelo app a cada vez). O tempo real cobre o dia a dia; isto só cura o canal que morreu calado.
 */
export const INTERVALO_DA_REDE_DO_QUADRO_MS = 180_000;
