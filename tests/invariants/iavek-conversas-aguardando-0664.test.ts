/**
 * ia.vek CRM-550 (0664): o filtro "Não respondidas" de Conversas, no banco de verdade.
 *
 * A régua vive em dois lugares (o quadro, em TypeScript; a lista paginada, no banco). Este arquivo é o que os mantém iguais.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ultimaEhDoCliente } from "@/lib/iavek/filtro-nao-respondidos";

import { columnExists, countAs, GOV_AGENT_A, GOV_AGENT_B, GOV_MANAGER, GOV_ORG, GOV_SESSION, indexExists, lastLine, seedGov, sql } from "./gov-helpers";

const INDICE = "conversations_aguardando_resposta_idx";
const HORAS = [null, "2026-12-14T10:00:00.000Z", "2026-12-14T10:00:00.001Z"] as const;
const lit = (v: string | null) => (v ? `'${v}'` : "null");
const um = (q: string) => lastLine(sql(q));
const ABERTAS = ["open", "pending", "claimed", "ai_handling"];
const TERMINADAS = ["closed", "archived", "resolved"];
const CONV = "eeeeeeee-0664-4000-8000-000000000001";
const CONTATO = "eeeeeeee-0664-4000-8000-00000000000c";

beforeAll(() => {
  seedGov();
  sql(`update public.user_organizations set role='agent', interface_settings=coalesce(interface_settings,'{}'::jsonb) || '{"funcao":"vendedor"}'::jsonb
      where organization_id='${GOV_ORG}' and user_id in ('${GOV_AGENT_A}','${GOV_AGENT_B}');
    insert into public.contacts (id, organization_id, display_name) values ('${CONTATO}', '${GOV_ORG}', 'Contato 0664') on conflict (id) do nothing;
    insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id, last_message_at, last_inbound_at, ultima_resposta_em)
    values
      ('${CONV}', '${GOV_ORG}', '${CONTATO}', '${GOV_SESSION}', 'claimed', '${GOV_AGENT_A}', '2026-12-14T10:00Z', '2026-12-14T10:00Z', null)
    on conflict (id) do nothing;`);
});
afterAll(() => {
  sql(`delete from public.conversations where id = '${CONV}'; delete from public.contacts where id = '${CONTATO}';`);
});

/** A régua numa cópia vazia da tabela, com a MESMA coluna calculada: sem gatilho no meio, a linha é a que a prova escreveu. */
const naCopia = (linhas: string[]) =>
  um(`begin; create temp table copia (n int, like public.conversations including generated) on commit drop;
    do $$ declare c text; begin for c in select attname from pg_attribute where attrelid = 'copia'::regclass and attnotnull and attnum > 0
      loop execute format('alter table copia alter column %I drop not null', c); end loop; end $$;
    insert into copia (n, status, last_inbound_at, ultima_resposta_em, ultima_resposta_humana_em) values ${linhas.join(", ")};
    select string_agg(aguardando_resposta::text, ',' order by n) from copia;`).split(",");

describe("0664: a régua", () => {
  it("o banco responde o MESMO que o quadro em todas as combinações de horas, com a conversa aberta", () => {
    const casos = HORAS.flatMap((e) => HORAS.flatMap((r) => HORAS.map((h) => [e, r, h] as const)));
    const tela = casos.map(([e, r, h]) => String(ultimaEhDoCliente({ last_inbound_at: e, ultima_resposta_em: r, ultima_resposta_humana_em: h })));
    expect(naCopia(casos.map(([e, r, h], i) => `(${i}, 'open', ${lit(e)}, ${lit(r)}, ${lit(h)})`))).toEqual(tela);
    expect(new Set(tela).size).toBe(2); // controle: o corpus tem sim e não
  });

  it("conversa terminada nunca espera resposta; as abertas, sim", () => {
    const todos = [...TERMINADAS, ...ABERTAS];
    expect(naCopia(todos.map((s, i) => `(${i}, '${s}', '2026-12-14T10:00:00Z', null, null)`))).toEqual(todos.map((s) => String(ABERTAS.includes(s))));
  });
});

describe("0664: quem lê e como", () => {
  it("a pessoa logada lê pelo índice parcial, na ordem da lista, sem ordenar a tabela", () => {
    const plano = sql(`begin; set local enable_seqscan = off; set local enable_bitmapscan = off;
      select set_config('request.jwt.claims', '{"sub":"${GOV_MANAGER}","role":"authenticated"}', true);
      set local role authenticated;
      explain (costs off) select id from public.conversations c where organization_id = '${GOV_ORG}' and aguardando_resposta = 'true'
        order by last_message_at desc nulls last, id desc limit 51;
      rollback;`);
    expect(plano).toContain(INDICE);
    expect(plano).not.toMatch(/\bSort\b/);
  });

  it("o filtro não alarga a visão: cada vendedor conta só as dele", () => {
    expect(um(`select assigned_to_user_id from public.conversations where id = '${CONV}';`)).toBe(GOV_AGENT_A);
    const semFiltro = `select count(*) from public.conversations c where id = '${CONV}'`;
    const q = `${semFiltro} and aguardando_resposta`;
    const quem = [GOV_AGENT_A, GOV_AGENT_B, GOV_MANAGER];
    expect(quem.map((u) => countAs(u, semFiltro))).toEqual([1, 0, 1]); // a visão de hoje, sem o filtro
    expect(quem.map((u) => countAs(u, q))).toEqual([1, 0, 1]);
  });

  it("a volta tira os dois, e a migration os devolve (e roda duas vezes)", () => {
    const dir = join(__dirname, "..", "..");
    const migration = readFileSync(join(dir, "supabase/migrations/20261214160000_0664_iavek_conversas_aguardando_resposta.sql"), "utf8");
    try {
      sql(readFileSync(join(__dirname, "fixtures/voltar-0664.sql"), "utf8"));
      expect(indexExists(INDICE)).toBe(false);
      expect(columnExists("conversations", "aguardando_resposta")).toBe(false);
    } finally {
      sql(migration);
      sql(migration);
    }
    expect([indexExists(INDICE), columnExists("conversations", "aguardando_resposta")]).toEqual([true, true]);
  });
});
