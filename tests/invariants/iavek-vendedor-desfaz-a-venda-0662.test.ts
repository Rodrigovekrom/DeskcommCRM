/**
 * ia.vek CRM-492/526 (0662): no banco de verdade, o dono tira do Vendido o lead dele com motivo; a data e o valor ficam no
 * histórico por qualquer caminho; só a gerência é avisada, e só quando é o vendedor; o pop-up não se repete; a volta
 * devolve a 0608.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { GOV_AGENT_A, GOV_AGENT_B, GOV_CONTACT_1, GOV_MANAGER, GOV_ORG, lastLine, seedGov, sql, writeCountAs } from "./gov-helpers";

const N = "eeeeeeee-0662-4000-8000-000000000";
const CARRO = `${N}001`;
const FUNIL = `${N}002`;
const ABERTA = `${N}003`;
const VENDIDO = `${N}004`;
const FUTURA = `${N}005`;
const LEAD = `${N}006`;
const DATA = "2026-11-14T15:00:00Z";
const VALOR = 7_500_000;

const um = (q: string) => lastLine(sql(q));
const n = (q: string) => Number(um(q));
const tentar = (u: string, set: string): string => {
  try {
    return String(writeCountAs(u, `update public.crm_leads set ${set} where id='${LEAD}'`));
  } catch (e) {
    return String((e as Error).message + String((e as { stderr?: unknown }).stderr ?? ""));
  }
};
const motivo = (texto: string, em: string) =>
  `source_metadata = coalesce(source_metadata,'{}'::jsonb) || '{"motivo_reabertura":{"texto":"${texto}","em":"${em}"}}'::jsonb`;
/** Põe o lead vendido, do AGENT_A, com a data e o valor da prova, e sem histórico nem avisos. */
const vender = () =>
  sql(`update public.crm_leads set stage_id='${ABERTA}' where id='${LEAD}';
    delete from public.crm_lead_activities where lead_id='${LEAD}' and type='venda_desfeita';
    update public.crm_leads set owner_user_id='${GOV_AGENT_A}', owner_kind='user', source_metadata='{}'::jsonb where id='${LEAD}';
    update public.crm_leads set stage_id='${VENDIDO}', value_cents=${VALOR}, closed_at='${DATA}' where id='${LEAD}';
    delete from public.notificacoes where organization_id='${GOV_ORG}';`);
const desfeitas = () => n(`select count(*) from public.crm_lead_activities where lead_id='${LEAD}' and type='venda_desfeita';`);
const campo = (c: string) =>
  um(`select payload->>'${c}' from public.crm_lead_activities where lead_id='${LEAD}' and type='venda_desfeita' order by performed_at desc limit 1;`);
const avisos = () => n(`select count(*) from public.notificacoes where organization_id='${GOV_ORG}' and tipo='venda_desfeita';`);
const popups = () => n(`select count(*) from public.notificacoes where organization_id='${GOV_ORG}' and tipo='aviso_da_loja' and dados->>'evento'='venda';`);
const status = () => um(`select status from public.crm_leads where id='${LEAD}';`);

beforeAll(() => {
  seedGov();
  sql(`
    update public.organizations set settings = jsonb_set(coalesce(settings,'{}'::jsonb), '{iavek}', '{"perfil":{"nicho":"loja_de_carros"}}'::jsonb) where id='${GOV_ORG}';
    update public.user_organizations set role='agent', interface_settings=coalesce(interface_settings,'{}'::jsonb) || '{"funcao":"vendedor"}'::jsonb
      where organization_id='${GOV_ORG}' and user_id in ('${GOV_AGENT_A}','${GOV_AGENT_B}');
    insert into public.catalog_products (id, organization_id, codigo, nome, preco_cents, moeda, origem)
      values ('${CARRO}', '${GOV_ORG}', 'ALT-0662', 'Carro da prova 0662', 8000000, 'BRL', 'altimus') on conflict (id) do nothing;
    insert into public.crm_pipelines (id, organization_id, name, slug) values ('${FUNIL}', '${GOV_ORG}', 'Funil 0662', 'funil-0662') on conflict (id) do nothing;
    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position) values
      ('${ABERTA}', '${GOV_ORG}', '${FUNIL}', 'Aberta', 'aberta-0662', 1) on conflict (id) do nothing;
    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position, is_won) values
      ('${VENDIDO}', '${GOV_ORG}', '${FUNIL}', 'Vendido', 'vendido-0662', 2, true) on conflict (id) do nothing;
    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position, is_compra_futura) values
      ('${FUTURA}', '${GOV_ORG}', '${FUNIL}', 'Compra futura', 'futura-0662', 3, true) on conflict (id) do nothing;
    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, position_in_stage, contact_id, owner_user_id, owner_kind, custom_fields)
      values ('${LEAD}', '${GOV_ORG}', '${FUNIL}', '${ABERTA}', 'Lead 0662', 1, '${GOV_CONTACT_1}', '${GOV_AGENT_A}', 'user', '{"carro_interesse": "${CARRO}"}')
      on conflict (id) do nothing;`);
});

describe("0662: quem tira do Vendido", () => {
  it("o dono sem motivo: recusado; com um motivo ANTIGO que não mudou agora: recusado também", () => {
    vender();
    expect(tentar(GOV_AGENT_A, `stage_id='${ABERTA}'`)).toMatch(/vendido_sem_motivo/);
    sql(`update public.crm_leads set ${motivo("motivo de outra vez", "2026-11-01")} where id='${LEAD}';`);
    expect(tentar(GOV_AGENT_A, `stage_id='${ABERTA}'`)).toMatch(/vendido_sem_motivo/);
    expect(status()).toBe("won");
    expect(desfeitas()).toBe(0);
  });

  it("o dono com motivo: sai, a data e o valor de antes ficam no histórico, e só a gerência é avisada", () => {
    vender();
    expect(tentar(GOV_AGENT_A, `stage_id='${ABERTA}', ${motivo("Financiamento negado", "a")}`)).toBe("1");
    expect(status()).toBe("open");
    // a lacuna que a linha cobre: no lead, a data sumiu e o valor voltou ao preço do estoque
    expect(um(`select closed_at is null and value_cents = 8000000 from public.crm_leads where id='${LEAD}';`)).toBe("t");
    expect(desfeitas()).toBe(1);
    expect(campo("valor_cents")).toBe(String(VALOR));
    expect(Date.parse(campo("vendido_em"))).toBe(Date.parse(DATA));
    expect(campo("motivo")).toBe("Financiamento negado");
    expect(campo("papel")).toBe("dono");
    expect(um(`select reason from public.crm_lead_activities where lead_id='${LEAD}' and type='venda_desfeita';`)).toBe(
      "Venda desfeita: era de R$ 75.000,00, em 14/11/2026. Motivo: Financiamento negado",
    );
    const gerencia = n(`select count(*) from public.user_organizations where organization_id='${GOV_ORG}' and revoked_at is null
      and (role in ('manager','admin') or interface_settings->>'funcao' in ('gerente','apoio'));`);
    expect(gerencia).toBeGreaterThan(0);
    expect(avisos()).toBe(gerencia);
    expect(n(`select count(*) from public.notificacoes where tipo='venda_desfeita' and user_id in ('${GOV_AGENT_A}','${GOV_AGENT_B}');`)).toBe(0);
  });

  it("o dono, direto para a Compra futura: com o motivo e o mês na mesma escrita passa; sem o motivo, não", () => {
    vender();
    const mes = um("select to_char(now() + interval '3 months', 'YYYY-MM') || '-01';");
    expect(tentar(GOV_AGENT_A, `stage_id='${FUTURA}', compra_futura_mes='${mes}'`)).toMatch(/vendido_sem_motivo/);
    expect(status()).toBe("won");
    expect(tentar(GOV_AGENT_A, `stage_id='${FUTURA}', compra_futura_mes='${mes}', ${motivo("Vai trocar em março", "g")}`)).toBe("1");
    expect(status()).not.toBe("won");
    expect(desfeitas()).toBe(1);
    expect(campo("motivo")).toBe("Vai trocar em março");
  });

  it("outro vendedor não tira, nem passando o lead vendido para si antes", () => {
    vender();
    // o RLS pode esconder a linha (0) ou a trava recusar: nos dois casos, nada muda
    expect(tentar(GOV_AGENT_B, `stage_id='${ABERTA}', ${motivo("quero este", "b")}`)).toMatch(/^0$|vendido_so_dono_tira/);
    expect(tentar(GOV_AGENT_B, `owner_user_id='${GOV_AGENT_B}'`)).toMatch(/^0$|vendido_dono_so_gerente/);
    // o próprio dono também não passa o lead vendido a outro
    expect(tentar(GOV_AGENT_A, `owner_user_id='${GOV_AGENT_B}'`)).toMatch(/vendido_dono_so_gerente/);
    expect(um(`select owner_user_id from public.crm_leads where id='${LEAD}';`)).toBe(GOV_AGENT_A);
    expect(status()).toBe("won");
  });

  it("o dono segue sem corrigir o valor nem a data da venda", () => {
    vender();
    expect(tentar(GOV_AGENT_A, "value_cents=1")).toMatch(/venda_so_gerente/);
    expect(tentar(GOV_AGENT_A, "closed_at=now()")).toMatch(/venda_so_gerente/);
  });

  it("o gerente: troca o dono, corrige e tira do Vendido; fica no histórico e não avisa ninguém", () => {
    vender();
    expect(tentar(GOV_MANAGER, `owner_user_id='${GOV_AGENT_B}'`)).toBe("1");
    expect(tentar(GOV_MANAGER, "value_cents=7000000")).toBe("1");
    expect(tentar(GOV_MANAGER, `stage_id='${ABERTA}', ${motivo("Venda lançada errada", "c")}`)).toBe("1");
    expect(desfeitas()).toBe(1);
    expect(campo("valor_cents")).toBe("7000000");
    expect(campo("papel")).toBe("gerente");
    expect(avisos()).toBe(0);
  });

  it("pelo sistema (sem pessoa): passa e também deixa rastro", () => {
    vender();
    sql(`update public.crm_leads set stage_id='${ABERTA}' where id='${LEAD}';`);
    expect(desfeitas()).toBe(1);
    expect(campo("papel")).toBe("sistema");
    expect(avisos()).toBe(0);
  });
});

describe("0662: o pop-up da loja", () => {
  it("vendido de novo pelo mesmo lead, o mesmo carro: sem pop-up repetido", () => {
    vender();
    expect(tentar(GOV_AGENT_A, `stage_id='${ABERTA}', ${motivo("Errei o lead", "d")}`)).toBe("1");
    const antes = popups();
    sql(`update public.crm_leads set stage_id='${VENDIDO}', value_cents=${VALOR}, closed_at='${DATA}' where id='${LEAD}';`);
    expect(popups()).toBe(antes);
  });

  it("controle: sem venda desfeita antes, o pop-up sai", () => {
    sql(`update public.crm_leads set stage_id='${ABERTA}' where id='${LEAD}';
      delete from public.crm_lead_activities where lead_id='${LEAD}' and type='venda_desfeita';`);
    const antes = popups();
    sql(`update public.crm_leads set stage_id='${VENDIDO}', value_cents=${VALOR}, closed_at='${DATA}' where id='${LEAD}';`);
    expect(popups()).toBeGreaterThan(antes);
  });
});

describe("0662: clínica e volta", () => {
  it("na clínica nada muda: sem trava, sem linha, sem aviso", () => {
    vender();
    sql(`update public.organizations set settings = jsonb_set(settings, '{iavek,perfil,nicho}', '"clinica"') where id='${GOV_ORG}';`);
    expect(tentar(GOV_AGENT_A, `stage_id='${ABERTA}'`)).toBe("1");
    expect(desfeitas()).toBe(0);
    expect(avisos()).toBe(0);
    sql(`update public.organizations set settings = jsonb_set(settings, '{iavek,perfil,nicho}', '"loja_de_carros"') where id='${GOV_ORG}';`);
  });

  it("a volta: o dono é recusado como na 0608, os avisos saem e o histórico fica", () => {
    vender();
    expect(tentar(GOV_AGENT_A, `stage_id='${ABERTA}', ${motivo("Antes da volta", "e")}`)).toBe("1");
    expect(avisos()).toBeGreaterThan(0);
    sql(readFileSync(join(__dirname, "fixtures", "voltar-0662.sql"), "utf8"));
    expect(avisos()).toBe(0);
    expect(desfeitas()).toBe(1);
    sql(`update public.crm_leads set stage_id='${VENDIDO}', value_cents=${VALOR}, closed_at='${DATA}' where id='${LEAD}';`);
    expect(tentar(GOV_AGENT_A, `stage_id='${ABERTA}', ${motivo("Depois da volta", "f")}`)).toMatch(/venda_so_gerente/);
    expect(desfeitas()).toBe(1);
  });
});
