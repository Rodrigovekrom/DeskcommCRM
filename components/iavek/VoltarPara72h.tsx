"use client";
/**
 * ia.vek v1.9.72 (Rodrigo, 05/12): o botão "Voltar para 72h".
 *
 * O lead do FOLLOW-UP volta para o funil de 72h: o MESMO cartão (a regra de um cartão por cliente, v1.9.71, segue
 * valendo: nada nasce), na etapa de entrada do funil, com 72 h novas. O dono, o guardião e a conversa FICAM com quem já
 * atende. A volta fica na linha do tempo do lead. Quem pode é o servidor que diz (`pode.voltar_72h` do GET da
 * passagem: dono ou gestão, lead aberto no Follow-up, só na loja; ia.vek v1.9.75, Rodrigo 08/12, 'só o responsável vê':
 * o guardião saiu).
 *
 * Aparece no painel do lead (o dossiê do quadro) e no cartão "Passagem" do painel da conversa.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { usePerfilDaEmpresa } from "@/hooks/iavek/usePerfilDaEmpresa";
import { apiClient } from "@/lib/api/client";

interface PodeDaPassagem {
  loja: boolean;
  pode: { voltar_72h?: boolean };
}

export function VoltarPara72h({ leadId, aoVoltar }: { leadId: string | null | undefined; aoVoltar?: () => void }) {
  const { lojaDeCarros, modo_agendamento } = usePerfilDaEmpresa();
  if (!leadId || !lojaDeCarros || modo_agendamento) return null;
  return <BotaoVoltarPara72h leadId={leadId} aoVoltar={aoVoltar} />;
}

function BotaoVoltarPara72h({ leadId, aoVoltar }: { leadId: string; aoVoltar?: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  // A MESMA chave do cartão "Passagem": o react-query faz uma leitura só quando os dois estão na tela.
  const { data } = useQuery({
    queryKey: ["iavek", "passagem", leadId],
    queryFn: () => apiClient.get<{ data: PodeDaPassagem }>(`/api/v1/iavek/passagem?lead_id=${leadId}`).then((r) => r.data),
  });
  const [aberto, setAberto] = useState(false);
  const [motivo, setMotivo] = useState("");

  const enviar = useMutation({
    mutationFn: () =>
      apiClient.post("/api/v1/iavek/passagem", {
        lead_id: leadId,
        tipo: "voltar_72h",
        ...(motivo.trim().length >= 3 ? { motivo: motivo.trim() } : {}),
      }),
    onSuccess: () => {
      toast.success(t("O lead voltou para o funil de 72h."));
      setAberto(false);
      void qc.invalidateQueries({ queryKey: ["iavek"] });
      void qc.invalidateQueries({ queryKey: ["board"] });
      aoVoltar?.();
    },
    onError: showApiError,
  });

  if (!data?.loja || !data.pode.voltar_72h) return null;
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className="h-7 px-2 text-xs"
        onClick={(e) => {
          e.stopPropagation();
          setMotivo("");
          setAberto(true);
        }}
        data-testid="voltar-para-72h"
      >
        {t("Voltar para 72h")}
      </Button>
      <Dialog open={aberto} onOpenChange={setAberto}>
        <DialogContent className="sm:max-w-md" onClick={(e) => e.stopPropagation()}>
          <DialogHeader>
            <DialogTitle>{t("Voltar para 72h")}</DialogTitle>
            <DialogDescription>
              {t("O lead sai do follow-up e volta para o funil de 72h, com 72 horas novas. O dono e a conversa continuam com quem já atende.")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label htmlFor="voltar-72h-motivo">{t("Por que voltar (opcional)")}</Label>
            <Input id="voltar-72h-motivo" value={motivo} maxLength={300} onChange={(e) => setMotivo(e.target.value)} data-testid="voltar-72h-motivo" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAberto(false)}>
              {t("Cancelar")}
            </Button>
            <Button onClick={() => enviar.mutate()} disabled={enviar.isPending} data-testid="voltar-72h-confirmar">
              {t("Confirmar")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
