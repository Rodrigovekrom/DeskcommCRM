import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { abreFunis } from "@/lib/iavek/funcoes";
import { recusaDeMotivoDaPerdaPeloBanco } from "@/lib/leads/motivo-da-perda";

const ler = (f: string) => readFileSync(f, "utf8");

describe("v1.9.19: ajuste de permissões", () => {
  it("só a função vendedor sai de Funis", () => {
    expect(abreFunis("vendedor")).toBe(false);
    for (const f of ["sdr", "suporte", "gerente", "apoio", "analista_ficha", null, undefined]) {
      expect(abreFunis(f)).toBe(true);
    }
  });
  it.each(["app/app/kanban/page.tsx", "app/app/pipelines/[id]/page.tsx"])(
    "%s confere a função no servidor",
    (f) => expect(ler(f)).toMatch(/abreFunis\(activeOrg\.interface_settings\?\.funcao\)/),
  );
  // CRM-550 (Rodrigo, 14/12): a Entrada é "Conversas" e abre para todos.
  it("a Entrada não desvia ninguém", () => expect(ler("app/app/inbox/page.tsx")).not.toMatch(/destinoDoVendedor|abreFunis/));
  it.each(["claim", "transfer"])("a rota %s confere o alcance antes de trocar", (r) => {
    const s = ler(`app/api/v1/conversations/[id]/${r}/route.ts`);
    expect(s.indexOf('.from("conversations")')).toBeGreaterThan(-1);
    expect(s.indexOf('.from("conversations")')).toBeLessThan(s.indexOf('.rpc("fn_conversation_assign"'));
  });
  it("o Composer decide sozinho, então vale em toda tela", () => {
    expect(ler("components/inbox/Composer.tsx")).toMatch(/useFuncaoVistaOpcional\(\)\) === "vendedor"/);
  });
  it("a recusa do banco vira recusa de negócio", () => {
    expect(
      recusaDeMotivoDaPerdaPeloBanco({ code: "PT403", message: "vendedor_fora_da_coluna_da_ia: x" })?.codigo,
    ).toBe("vendedor_fora_da_coluna_da_ia");
  });
});
