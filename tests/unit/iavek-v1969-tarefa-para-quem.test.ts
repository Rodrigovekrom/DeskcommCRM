/**
 * ia.vek v1.9.69 (P4 = A do Rodrigo, 03/12): cada usuário só cria (ou passa) tarefa PARA SI; o gerente, para quem quiser.
 */
import { describe, expect, it } from "vitest";
import {
  atribuiParaQualquerUm,
  edicaoDeResponsavelPermitida,
  responsavelNaCriacao,
} from "@/lib/iavek/tarefa-para-quem";

const EU = "22222222-2222-4222-8222-222222222222";
const OUTRO = "33333333-3333-4333-8333-333333333333";

describe("P4: tarefa só para si (o gerente, para qualquer um)", () => {
  it("gerente e admin atribuem a qualquer um; vendedor, operador da IA e leitor, não", () => {
    expect(atribuiParaQualquerUm("manager")).toBe(true);
    expect(atribuiParaQualquerUm("admin")).toBe(true);
    expect(atribuiParaQualquerUm("agent")).toBe(false);
    expect(atribuiParaQualquerUm("ai_operator")).toBe(false);
    expect(atribuiParaQualquerUm("viewer")).toBe(false);
  });

  it("criação pelo vendedor: sem dizer ou para si = para si; para outro = recusa", () => {
    expect(responsavelNaCriacao("agent", EU, undefined)).toBe(EU);
    expect(responsavelNaCriacao("agent", EU, null)).toBe(EU);
    expect(responsavelNaCriacao("agent", EU, EU)).toBe(EU);
    expect(responsavelNaCriacao("agent", EU, OUTRO)).toBe("recusa");
  });

  it("criação pelo gerente: fica com o que ele pediu (até sem responsável)", () => {
    expect(responsavelNaCriacao("manager", EU, OUTRO)).toBe(OUTRO);
    expect(responsavelNaCriacao("manager", EU, undefined)).toBeNull();
  });

  it("edição: o vendedor não passa a tarefa para outro nem a deixa sem dono; mexer em outro campo segue livre", () => {
    expect(edicaoDeResponsavelPermitida("agent", EU, undefined)).toBe(true);
    expect(edicaoDeResponsavelPermitida("agent", EU, EU)).toBe(true);
    expect(edicaoDeResponsavelPermitida("agent", EU, OUTRO)).toBe(false);
    expect(edicaoDeResponsavelPermitida("agent", EU, null)).toBe(false);
    expect(edicaoDeResponsavelPermitida("manager", EU, OUTRO)).toBe(true);
  });

  it("as duas rotas usam a regra", async () => {
    const { readFileSync } = await import("node:fs");
    const criar = readFileSync("app/api/v1/tasks/route.ts", "utf8");
    const editar = readFileSync("app/api/v1/tasks/[id]/route.ts", "utf8");
    expect(criar).toMatch(/responsavelNaCriacao\(authz\.org\.role, authz\.user\.id, parsed\.data\.assigned_to\)/);
    expect(criar).toMatch(/assigned_to: responsavel,/);
    expect(editar).toMatch(/edicaoDeResponsavelPermitida\(authz\.org\.role, authz\.user\.id, parsed\.data\.assigned_to\)/);
  });
});
