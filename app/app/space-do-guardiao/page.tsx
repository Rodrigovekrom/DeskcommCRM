import { redirect } from "next/navigation";

/**
 * ia.vek v1.9.7: era o Space do guardião (os leads que ele passou aos vendedores, por urgência).
 * ia.vek v1.9.75 (Rodrigo 08/12, 'só o responsável vê'): depois da passagem só o DONO vê o lead, então a tela saiu do
 * menu e a rota leva ao Meu dia. Fica só para não quebrar link salvo.
 */
export default function SpaceDoGuardiaoPage() {
  redirect("/app/meu-dia");
}
