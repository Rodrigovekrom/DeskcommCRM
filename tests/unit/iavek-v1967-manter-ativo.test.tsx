/**
 * ia.vek v1.9.67 (Rodrigo 03/12, Maestro 034233/034324/035348): o botão que segura o lead nas 72h se chama "MANTER ATIVO"
 * (maiúsculas SÓ nos rótulos de botão; a dica, a pergunta e o "Mantido ativo" em caixa normal).
 * Só o NOME muda: a rota, a coluna e o TEMPO (as mesmas 72h) ficam. Estes testes garantem:
 *   1. os textos moram num ponto só (lib/iavek/manter-ativo.ts) e têm tradução en/es;
 *   2. o botão da inbox clássica diz "MANTER ATIVO" (texto literal, sem CSS uppercase) e chama a MESMA rota de antes;
 *   3. NENHUM texto de tela (dentro de t("...") ou entre tags) diz mais "Manter por mais" / "Manter em negociação" /
 *      "Mantido em negociação" — comentários podem citar o nome antigo (história), a tela não.
 */
import { readFileSync } from "node:fs";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

import { DICIONARIO } from "@/lib/i18n/dicionario";
import { TEXTOS_MANTER_ATIVO } from "@/lib/iavek/manter-ativo";

import { arquivosDeCodigo, caminhoRelativo } from "./helpers/varrer-codigo";

const post = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/iavek/usePainelIavek", () => ({
  usePainelIavek: () => ({
    data: { cronometro: { fim_em: new Date(Date.now() + 3_600_000).toISOString(), horas: 72 }, pode_manter: true, lead: { id: "lead-1" } },
  }),
  chaveDoPainelIavek: (id: string) => ["painel-iavek", id],
}));
vi.mock("@/lib/api/client", () => ({ apiClient: { post } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

import { BotaoManterEmNegociacao } from "@/components/inbox/BotaoManterEmNegociacao";

const EN = JSON.parse(readFileSync("lib/i18n/traducoes/en.json", "utf8")) as Record<string, string>;

describe("v1.9.67: os textos do 'Manter ativo' num ponto só", () => {
  it("os 4 textos são os combinados", () => {
    expect(TEXTOS_MANTER_ATIVO).toEqual({
      botao: "MANTER ATIVO",
      pergunta: "Manter ativo?",
      dica: "Toque para manter ativo.",
      mantido: "Mantido ativo: {tempo}",
    });
  });
  it("cada texto tem espanhol (dicionário) e inglês (en.json)", () => {
    for (const texto of Object.values(TEXTOS_MANTER_ATIVO)) {
      expect(DICIONARIO[texto]?.es, `es de "${texto}"`).toBeTruthy();
      expect(EN[texto], `en de "${texto}"`).toBeTruthy();
    }
  });
});

describe("v1.9.67: o botão da inbox clássica", () => {
  it("diz 'MANTER ATIVO' e chama a MESMA rota de antes (/api/v1/iavek/esteira/manter)", async () => {
    post.mockResolvedValue({ data: {} });
    const qc = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    render(<BotaoManterEmNegociacao contactId="c-1" />, { wrapper });
    const botao = screen.getByTestId("manter-em-negociacao");
    expect(botao.textContent).toBe("MANTER ATIVO");
    expect(botao.className).not.toMatch(/uppercase/); // texto literal, nenhum CSS de caixa alta
    fireEvent.click(botao);
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/iavek/esteira/manter", { lead_id: "lead-1" }));
  });
});

describe("v1.9.67: nenhuma tela diz mais o nome antigo", () => {
  // (Lupa 040403 o1) + o erro 403 da rota ("… mantêm em negociação.")
  const ANTIGOS = /Manter por mais|Manter em negocia|Mantido em negocia|mantêm em negocia|keep it in negotiation/i;
  it("nem em t(\"...\"), nem em texto entre tags, nem em string de componente (comentários não contam)", () => {
    const achados: string[] = [];
    const arquivos = arquivosDeCodigo(["app", "components", "hooks", "lib"]).filter(
      (f) => /\.(tsx?|jsx?)$/.test(f) && !/\.test\.|\.spec\./.test(f),
    );
    expect(arquivos.length).toBeGreaterThan(100); // a varredura não pode sair vazia
    expect(readFileSync("app/api/v1/iavek/esteira/manter/route.ts", "utf8")).toContain("podem manter ativo."); // o 403 com o nome novo
    for (const arquivo of arquivos) {
      const fonte = readFileSync(arquivo, "utf8");
      if (!ANTIGOS.test(fonte)) continue;
      const sf = ts.createSourceFile(arquivo, fonte, ts.ScriptTarget.Latest, true, arquivo.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
      const visitar = (no: ts.Node) => {
        const texto = ts.isStringLiteralLike(no) || ts.isJsxText(no) ? no.text : null;
        if (texto && ANTIGOS.test(texto)) achados.push(`${caminhoRelativo(arquivo)}: ${texto.trim()}`);
        ts.forEachChild(no, visitar);
      };
      visitar(sf);
    }
    expect(achados).toEqual([]);
  });
  it("o dicionário e o en.json não guardam mais as chaves antigas", () => {
    for (const k of Object.keys(DICIONARIO)) expect(k).not.toMatch(ANTIGOS);
    for (const k of Object.keys(EN)) expect(k).not.toMatch(ANTIGOS);
  });
});
