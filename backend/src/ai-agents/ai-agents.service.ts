import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditAction, Prisma, UserRole } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EventsService } from '../events/events.service';

/**
 * Spec 039 — Agentes de IA.
 * A IA sugere; o backend decide; o humano aprova.
 * Nenhum agente envia mensagem, define preço/desconto ou altera registro
 * de negócio: a saída é sempre uma sugestão pendente de aprovação humana.
 */

export type AgentId = 'atendimento' | 'comercial' | 'tecnico' | 'gestor';

export interface AgentDefinition {
  id: AgentId;
  name: string;
  description: string;
  roles: UserRole[];
  actions: string[];
}

const ADMIN = [UserRole.SUPER_ADMIN, UserRole.ADMIN];

export const AGENTS: AgentDefinition[] = [
  {
    id: 'atendimento',
    name: 'Agente de atendimento',
    description: 'Classifica o primeiro contato e rascunha a resposta para o humano enviar.',
    roles: [...ADMIN, UserRole.MANAGER, UserRole.SALES, UserRole.SUPPORT],
    actions: ['draft_reply', 'suggest_schedule', 'handoff_human'],
  },
  {
    id: 'comercial',
    name: 'Agente comercial',
    description: 'Monta o esqueleto da proposta a partir do pedido, sem preço nem desconto.',
    roles: [...ADMIN, UserRole.MANAGER, UserRole.SALES],
    actions: ['draft_proposal_outline', 'suggest_followup'],
  },
  {
    id: 'tecnico',
    name: 'Agente técnico',
    description: 'Sugere checklist e rascunho de diagnóstico para a ordem de serviço.',
    roles: [...ADMIN, UserRole.MANAGER, UserRole.SUPPORT],
    actions: ['suggest_checklist', 'draft_diagnosis'],
  },
  {
    id: 'gestor',
    name: 'Agente gestor',
    description: 'Resumo do dia e itens parados, só com números do próprio tenant.',
    roles: [...ADMIN, UserRole.MANAGER],
    actions: ['daily_summary', 'flag_stale_items'],
  },
];

const SECRET_PATTERN =
  /(senha|password|token|secret|api[_-]?key|chave\s*(pix|ssh|privada)?)\s*[:=]\s*\S+/i;
const PRICE_PATTERN = /R\$\s?\d/;

export interface RunInput {
  context: string;
  conversationId?: string;
}

export interface AgentRunResult {
  id: string;
  agentId: AgentId;
  action: string;
  status: string;
  content: string;
  createdAt?: Date;
}

@Injectable()
export class AiAgentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
  ) {}

  catalog(role: UserRole): AgentDefinition[] {
    return AGENTS.filter((agent) => agent.roles.includes(role));
  }

  private agentOrThrow(agentId: string, role: UserRole): AgentDefinition {
    const agent = AGENTS.find((item) => item.id === agentId);
    if (!agent) throw new NotFoundException(`Agente ${agentId} não existe`);
    if (!agent.roles.includes(role)) {
      throw new ForbiddenException(`Papel ${role} não pode usar o agente ${agentId}`);
    }
    return agent;
  }

  async run(
    tenantId: string,
    role: UserRole,
    userId: string,
    agentId: string,
    input: RunInput,
  ): Promise<AgentRunResult> {
    const agent = this.agentOrThrow(agentId, role);
    const context = (input.context ?? '').trim();
    if (context.length < 2 || context.length > 4000) {
      throw new BadRequestException('Contexto deve ter entre 2 e 4000 caracteres');
    }
    if (SECRET_PATTERN.test(context)) {
      throw new BadRequestException(
        'Contexto parece conter segredo; remova senha/token/chave e tente de novo',
      );
    }

    const suggestion = await this.suggest(tenantId, agent, context);
    if (!agent.actions.includes(suggestion.action)) {
      throw new BadRequestException(`Ação ${suggestion.action} fora da allowlist do agente`);
    }
    if (PRICE_PATTERN.test(suggestion.content)) {
      throw new BadRequestException('Sugestão com preço é recusada pelo backend');
    }

    const row = await this.prisma.aiSuggestion.create({
      data: {
        tenantId,
        conversationId: input.conversationId ?? null,
        kind: `agent:${agent.id}`,
        content: suggestion.content,
        metadata: {
          agentId: agent.id,
          action: suggestion.action,
          status: 'pending_approval',
          requestedBy: userId,
          requiresHumanApproval: true,
        } as Prisma.InputJsonValue,
      },
    });
    await this.audit(tenantId, userId, AuditAction.CREATE, row.id, {
      agentId: agent.id,
      action: suggestion.action,
    });
    await this.events.publish(tenantId, 'ai.agent.run.created', {
      runId: row.id,
      agentId: agent.id,
      action: suggestion.action,
    });
    return {
      id: row.id,
      agentId: agent.id,
      action: suggestion.action,
      status: 'pending_approval',
      content: suggestion.content,
      createdAt: row.createdAt,
    };
  }

  async listRuns(tenantId: string, role: UserRole) {
    const allowed = this.catalog(role).map((agent) => `agent:${agent.id}`);
    if (allowed.length === 0) throw new ForbiddenException(`Papel ${role} sem agentes`);
    const rows = await this.prisma.aiSuggestion.findMany({
      where: { tenantId, kind: { in: allowed } },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return rows.map((row) => this.toResult(row));
  }

  async decide(
    tenantId: string,
    role: UserRole,
    userId: string,
    runId: string,
    decision: 'approve' | 'reject',
  ): Promise<AgentRunResult> {
    const row = await this.prisma.aiSuggestion.findFirst({
      where: { id: runId, tenantId, kind: { startsWith: 'agent:' } },
    });
    if (!row) throw new NotFoundException(`Execução ${runId} não encontrada`);
    const metadata = (row.metadata ?? {}) as Record<string, unknown>;
    const agent = this.agentOrThrow(String(metadata.agentId ?? ''), role);
    if (metadata.status !== 'pending_approval') {
      throw new ConflictException('Execução já decidida; decisão humana é única');
    }
    const status = decision === 'approve' ? 'approved_for_human_execution' : 'rejected';
    const updated = await this.prisma.aiSuggestion.update({
      where: { id: row.id },
      data: {
        metadata: {
          ...metadata,
          status,
          decidedBy: userId,
          decidedAt: new Date().toISOString(),
        } as Prisma.InputJsonValue,
      },
    });
    await this.audit(tenantId, userId, AuditAction.UPDATE, row.id, {
      agentId: agent.id,
      decision,
    });
    await this.events.publish(tenantId, 'ai.agent.run.decided', {
      runId: row.id,
      agentId: agent.id,
      decision,
    });
    return this.toResult(updated);
  }

  private toResult(row: {
    id: string;
    kind: string;
    content: string;
    metadata: unknown;
    createdAt?: Date;
  }): AgentRunResult {
    const metadata = (row.metadata ?? {}) as Record<string, unknown>;
    return {
      id: row.id,
      agentId: String(metadata.agentId ?? row.kind.replace('agent:', '')) as AgentId,
      action: String(metadata.action ?? ''),
      status: String(metadata.status ?? 'pending_approval'),
      content: row.content,
      createdAt: row.createdAt,
    };
  }

  private async audit(
    tenantId: string,
    userId: string,
    action: AuditAction,
    entityId: string,
    metadata: Record<string, unknown>,
  ) {
    await this.prisma.auditLog.create({
      data: {
        tenantId,
        userId,
        action,
        entityType: 'ai_agent_run',
        entityId,
        metadata: metadata as Prisma.InputJsonValue,
      },
    });
  }

  /** Motor determinístico: funciona sem provedor externo; LLM futuro entra atrás desta política. */
  private async suggest(
    tenantId: string,
    agent: AgentDefinition,
    context: string,
  ): Promise<{ action: string; content: string }> {
    const text = context.toLowerCase();
    switch (agent.id) {
      case 'atendimento': {
        if (/agendar|hor[aá]rio|visita|marcar/.test(text)) {
          return {
            action: 'suggest_schedule',
            content:
              'Rascunho: Olá! Posso te ajudar a agendar. Me passa o melhor dia e período que confirmo os horários livres da equipe. (Envio só após sua aprovação, pelo canal do cliente.)',
          };
        }
        if (/reclama|urgente|parou|fora do ar|emerg/.test(text)) {
          return {
            action: 'handoff_human',
            content:
              'Classificação: urgência detectada. Recomendado assumir a conversa agora e registrar ordem de serviço prioritária.',
          };
        }
        return {
          action: 'draft_reply',
          content:
            'Rascunho: Olá! Obrigado pelo contato. Para montar seu orçamento certinho, me conta o local, o que precisa e se já tem algum equipamento instalado? (Envio só após sua aprovação.)',
        };
      }
      case 'comercial':
        return {
          action: 'draft_proposal_outline',
          content: [
            'Esqueleto de proposta (sem valores — preço vem do cadastro e da sua aprovação):',
            `1. Objetivo: atender ao pedido — ${context.slice(0, 200)}`,
            '2. Escopo: levantamento no local, equipamentos, instalação, testes e documentação.',
            '3. Fora do escopo: itens não listados na proposta aprovada.',
            '4. Próximo passo: validar itens e quantidades, depois gerar a proposta no CRM.',
          ].join('\n'),
        };
      case 'tecnico':
        return {
          action: 'suggest_checklist',
          content: [
            `Checklist sugerido para: ${context.slice(0, 200)}`,
            '- Confirmar sintoma com o cliente e registrar fotos antes.',
            '- Testar alimentação, cabos e rede antes de trocar peça.',
            '- Executar, testar com o cliente presente e fotografar depois.',
            '- Registrar diagnóstico, materiais e garantia na OS.',
          ].join('\n'),
        };
      case 'gestor': {
        const [leads, conversations, proposals] = await Promise.all([
          this.prisma.lead.count({ where: { tenantId } }),
          this.prisma.conversation.count({ where: { tenantId } }),
          this.prisma.proposal.count({ where: { tenantId } }),
        ]);
        return {
          action: 'daily_summary',
          content: `Resumo do tenant: ${leads} leads, ${conversations} conversas e ${proposals} propostas registrados. Priorize propostas aguardando aprovação e conversas sem retorno.`,
        };
      }
    }
  }
}
