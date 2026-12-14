/**
 * ia.vek CRM-592 (Rodrigo, 14/12): "Assumir" só em conversa SEM pessoa dona; a de um colega só muda de mão pelo Transferir.
 * A regra é uma só (podeAssumirConversa), na Entrada, no quadro e no atalho; a rota recusa de qualquer jeito (409).
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { podeAssumirConversa } from "@/lib/inbox/pode-assumir";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined), isServiceRoleConfigured: vi.fn(() => false) }));
vi.mock("@/lib/impersonate/support", async (original) => ({
  ...(await original<typeof import("@/lib/impersonate/support")>()),
  requireSupportWrite: vi.fn(async () => null),
}));

const EU = "11111111-1111-4111-8111-111111111111";
const COLEGA = "33333333-3333-4333-8333-333333333333";
const ORG = "22222222-2222-4222-8222-222222222222";
const CONV = "44444444-4444-4444-8444-444444444444";

describe("podeAssumirConversa", () => {
  it.each([
    ["sem ninguém", { assigned_to_user_id: null, status: "open" }, true],
    ["com a IA (a dona nunca é pessoa)", { assigned_to_user_id: null, status: "ai_handling" }, true],
    ["de um colega, aberta", { assigned_to_user_id: COLEGA, status: "open" }, false],
    ["de um colega, em atendimento", { assigned_to_user_id: COLEGA, status: "claimed" }, false],
    ["sem ninguém, fechada", { assigned_to_user_id: null, status: "closed" }, false],
    ["sem ninguém, arquivada", { assigned_to_user_id: null, status: "archived" }, false],
  ])("%s", (_n, conversa, esperado) => expect(podeAssumirConversa(conversa)).toBe(esperado));
});

describe("POST /claim", () => {
  const rpc = vi.fn();
  beforeEach(() => {
    rpc.mockReset();
    rpc.mockImplementation(async (fn: string) => ({
      data: fn === "fn_conversation_assign" ? [{ id: CONV, organization_id: ORG, assigned_to_user_id: EU }] : null,
      error: null,
    }));
    const cadeia = { select: () => cadeia, eq: () => cadeia, maybeSingle: async () => ({ data: { id: CONV }, error: null }) };
    vi.mocked(createClient).mockResolvedValue({ from: () => cadeia, rpc } as never);
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: { id: EU, idioma: "pt-BR" },
      org: { orgId: ORG, role: "admin" },
    } as never);
  });
  const pedir = async (expected_assignee: string | null) => {
    const { POST } = await import("@/app/api/v1/conversations/[id]/claim/route");
    return POST(
      new NextRequest("http://localhost/x", { method: "POST", body: JSON.stringify({ expected_assignee }) }),
      { params: Promise.resolve({ id: CONV }) },
    );
  };
  const trocas = () => rpc.mock.calls.filter(([fn]) => fn === "fn_conversation_assign").length;

  it("conversa de um colega → 409, e nenhuma troca (nem para o admin)", async () => {
    const res = await pedir(COLEGA);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { message: string } }).error.message).toContain("Transferir");
    expect(trocas()).toBe(0);
  });

  it("sem dono → assume; já é minha → repetir o gesto continua valendo", async () => {
    expect((await pedir(null)).status).toBe(200);
    expect((await pedir(EU)).status).toBe(200);
    expect(trocas()).toBe(2);
  });
});

describe("as telas usam a MESMA regra", () => {
  it.each([
    "components/inbox/ConversationHeader.tsx",
    "components/inbox/InboxLayout.tsx",
    "components/iavek/ConversaNoQuadro.tsx",
  ])("%s", (f) => expect(readFileSync(f, "utf8")).toMatch(/podeAssumirConversa\((conversation|selectedConversation|conversa)\)/));
});
