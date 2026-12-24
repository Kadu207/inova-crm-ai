import { BadRequestException } from '@nestjs/common';

/**
 * Áreas de atendimento e checklist de qualidade do modelo v2 de OS.
 * A lista é validada no backend; o frontend só apresenta as opções.
 */
export const SERVICE_ORDER_AREAS = [
  'TI / Informática',
  'Redes estruturadas',
  'Servidores',
  'Firewall / Internet',
  'CFTV',
  'Controle de acesso',
  'Interfonia',
  'Telefonia / PABX',
  'Alarme',
  'Rastreador veicular',
  'Manutenção de notebook',
  'Outro',
] as const;

export function assertValidAreas(areas: string[] | undefined): string[] {
  if (!areas) return [];
  const allowed = new Set<string>(SERVICE_ORDER_AREAS);
  for (const area of areas) {
    if (!allowed.has(area)) {
      throw new BadRequestException(`Área de atendimento inválida: ${area}`);
    }
  }
  return [...new Set(areas)];
}

export interface ServiceOrderChecklist {
  testesComCliente?: boolean;
  fotosAntesDepois?: boolean;
  backupConfiguracaoDocumentada?: boolean;
  localLimpoOrganizado?: boolean;
  clienteOrientado?: boolean;
  garantiaExplicada?: boolean;
}

export const EMPTY_CHECKLIST: Required<ServiceOrderChecklist> = {
  testesComCliente: false,
  fotosAntesDepois: false,
  backupConfiguracaoDocumentada: false,
  localLimpoOrganizado: false,
  clienteOrientado: false,
  garantiaExplicada: false,
};
