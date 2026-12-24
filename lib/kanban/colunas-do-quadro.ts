/**
 * ia.vek economia de dados (a1), desenho 3104248c: as colunas de `crm_leads` que o QUADRO lê, num ponto só.
 *
 * Era `select("*")`: todo cartão trazia do banco o rastro interno do lead (o `source_metadata`, JSON da passagem, da
 * volta e do lote, que a rota já tirava da resposta, mas o app puxava do Supabase) e colunas que nenhuma tela do
 * quadro lê. A lista abaixo é o `*` de hoje MENOS as de `FORA_DO_QUADRO`, conferidas no código (o teste
 * iavek-economia-a1-colunas-do-quadro cobra que nenhuma tela do quadro as lê, e que a resposta só muda nelas).
 *
 * Coluna nova em `crm_leads` que o cartão precise: entra AQUI, senão o selo ou o filtro some calado.
 * A ficha do lead (dossiê) lê o lead à parte e não muda.
 */
export const COLUNAS_DO_QUADRO = [
  "id",
  "organization_id",
  "pipeline_id",
  "stage_id",
  "contact_id",
  "title",
  "description",
  "status",
  "lost_reason",
  "won_reason",
  "position_in_stage",
  "value_cents",
  "currency",
  "owner_user_id",
  "owner_kind",
  "owner_agent_id",
  // o guardião: o CartaoIavek ainda o passa adiante (guardiaoId)
  "sdr_user_id",
  "assigned_at",
  "last_activity_at",
  "stage_changed_at",
  "expected_close_date",
  "closed_at",
  "source",
  "custom_fields",
  "tags",
  "created_at",
  "updated_at",
] as const;

/** As colunas de `crm_leads` que o quadro deixou de ler (nenhuma tela do quadro as usa). */
export const FORA_DO_QUADRO = [
  "source_metadata",
  "external_id",
  "created_by_user_id",
  "retomado_de_lead_id",
  "preco_estoque_na_venda_cents",
  "esteira_passou_em",
  "lost_from_stage_id",
  "compra_futura_mes",
  "compra_futura_tarefa_em",
  "compra_futura_vendedor_id",
] as const;

export const SELECT_DO_QUADRO = COLUNAS_DO_QUADRO.join(", ");
