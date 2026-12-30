import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { AuditAction, MemoryKind, MemoryScope, Prisma, UserRole } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EventsService } from '../events/events.service';
import { AiMemoryService } from '../ai-memory/ai-memory.service';
import { canReceiveMemoryTitle } from '../ai-memory/memory-policy';
import {
  IdempotencyAttempt,
  IdempotencyService,
  IdempotentResult,
} from '../idempotency/idempotency.service';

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
    roles: [...ADMIN, UserRole.MANAGER, UserRole.SALES],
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
    roles: [...ADMIN, UserRole.MANAGER],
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

/**
 * Spec 075 fatia 4: contexto de memória recuperado para o run. Forma compacta e
 * segura (sem conteúdo cru) — serve para o humano ver "o que a IA lembrou" ao aprovar.
 */
export interface AgentMemoryContextItem {
  id: string;
  scope: MemoryScope;
  kind: MemoryKind;
  title: string | null;
  importance: number;
}

export interface AgentRunResult {
  id: string;
  agentId: AgentId;
  action: string;
  status: string;
  content: string;
  createdAt?: Date;
  /** Spec 075 fatia 4: memória relevante anexada (nunca entra no rascunho enviável). */
  memory?: AgentMemoryContextItem[];
}

@Injectable()
export class AiAgentsService {
  private readonly idempotency: IdempotencyService;
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
    @Optional() idempotency?: IdempotencyService,
    // Spec 075 fatia 4: memória da IA. Opcional → sem ela, o run segue igual ao de hoje.
    @Optional() private readonly memory?: AiMemoryService,
  ) {
    this.idempotency = idempotency ?? new IdempotencyService(prisma);
  }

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
    attempt: IdempotencyAttempt = {},
  ): Promise<AgentRunResult> {
    return (await this.runIdempotent(tenantId, role, userId, agentId, input, attempt)).result;
  }

  /**
   * Spec 061 fatia 3 (classe C): clique duplo/retry não duplica run,
   * sugestão nem custo. Claim + sugestão + auditoria + outbox atômicos.
   */
  async runIdempotent(
    tenantId: string,
    role: UserRole,
    userId: string,
    agentId: string,
    input: RunInput,
    attempt: IdempotencyAttempt = {},
  ): Promise<IdempotentResult<AgentRunResult>> {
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

    // Spec 075 fatia 4: recupera memória relevante para anexar como contexto. Nunca
    // entra no rascunho enviável (as guardas acima cobrem só `suggestion.content`).
    const memory = await this.gatherMemory(tenantId, role, input, attempt.actorId ?? userId);

    const pending: { payload: Record<string, unknown>; eventId: string }[] = [];
    const outcome = await this.idempotency.executeCreate<AgentRunResult>({
      tenantId,
      attempt: {
        actorId: attempt.actorId ?? userId,
        idempotencyKey: attempt.idempotencyKey,
      },
      operationId: 'ai.agent.run.create',
      resourceType: 'ai-agent-run',
      fingerprintPayload: { agentId, input },
      replayRoles: agent.roles,
      create: async (tx) => {
        const row = await tx.aiSuggestion.create({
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
              // Sem título na cópia persistida: metadata não vaza título de
              // memória (Spec 075); forget limpa as entradas pelo id.
              memoryContext: memory.map((m) => ({
                id: m.id,
                scope: m.scope,
                kind: m.kind,
                importance: m.importance,
              })),
            } as unknown as Prisma.InputJsonValue,
          },
        });
        await tx.auditLog.create({
          data: {
            tenantId,
            userId,
            action: AuditAction.CREATE,
            entityType: 'ai_agent_run',
            entityId: row.id,
            metadata: {
              source: 'crm',
              agentId: agent.id,
              action: suggestion.action,
            } as Prisma.InputJsonValue,
          },
        });
        const payload = {
          runId: row.id,
          agentId: agent.id,
          action: suggestion.action,
        };
        const result = await this.events.publishInTx(tx, tenantId, 'ai.agent.run.created', payload);
        pending.push({ payload, eventId: result.eventId });
        return {
          id: row.id,
          agentId: agent.id,
          action: suggestion.action,
          status: 'pending_approval',
          content: suggestion.content,
          createdAt: row.createdAt,
          memory,
        };
      },
      reload: async (tx, id) => {
        const row = await tx.aiSuggestion.findFirst({
          where: { id, tenantId, kind: `agent:${agent.id}` },
        });
        return row ? this.toResult(row, role) : null;
      },
      snapshot: () =>
        pending.length
          ? {
              events: pending.map((e) => ({
                type: 'ai.agent.run.created',
                ...e,
              })),
            }
          : null,
    });
    for (const event of pending) {
      await this.events.dispatchAfterCommit(tenantId, 'ai.agent.run.created', event.payload, {
        eventId: event.eventId,
        duplicate: false,
      });
    }
    if (outcome.replayed) {
      const stored = (outcome.snapshot?.events ?? []) as {
        type: string;
        payload: Record<string, unknown>;
        eventId: string;
      }[];
      for (const event of stored) {
        await this.events.dispatchAfterCommit(tenantId, event.type, event.payload, {
          eventId: event.eventId,
          duplicate: false,
        });
      }
    }
    return outcome;
  }

  async listRuns(tenantId: string, role: UserRole) {
    const allowed = this.catalog(role).map((agent) => `agent:${agent.id}`);
    if (allowed.length === 0) throw new ForbiddenException(`Papel ${role} sem agentes`);
    const rows = await this.prisma.aiSuggestion.findMany({
      where: { tenantId, kind: { in: allowed } },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return rows.map((row) => this.toResult(row, role));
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
    // Spec 061 fatia 3 (classe B): decisão reivindicada com lock de linha
    // + guarda de status relida sob lock; corrida aprova/rejeita uma vez
    // só, com uma auditoria e um evento.
    const { updated, pending } = await this.prisma.withTenant(tenantId, async (tx) => {
      await tx.$queryRaw`SELECT id FROM ai_suggestions WHERE id = ${row.id} AND tenant_id = ${tenantId} FOR UPDATE`;
      const current = await tx.aiSuggestion.findFirst({
        where: { id: row.id, tenantId, kind: { startsWith: 'agent:' } },
      });
      if (!current) throw new NotFoundException(`Execução ${runId} não encontrada`);
      const currentMetadata = (current.metadata ?? {}) as Record<string, unknown>;
      if (currentMetadata.status !== 'pending_approval') {
        throw new ConflictException('Execução já decidida; decisão humana é única');
      }
      const updated = await tx.aiSuggestion.update({
        where: { id: current.id },
        data: {
          metadata: {
            ...currentMetadata,
            status,
            decidedBy: userId,
            decidedAt: new Date().toISOString(),
          } as Prisma.InputJsonValue,
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: AuditAction.UPDATE,
          entityType: 'ai_agent_run',
          entityId: current.id,
          metadata: {
            source: 'crm',
            agentId: agent.id,
            decision,
          } as Prisma.InputJsonValue,
        },
      });
      const payload = { runId: current.id, agentId: agent.id, decision };
      const result = await this.events.publishInTx(tx, tenantId, 'ai.agent.run.decided', payload);
      return { updated, pending: { payload, eventId: result.eventId } };
    });
    await this.events.dispatchAfterCommit(tenantId, 'ai.agent.run.decided', pending.payload, {
      eventId: pending.eventId,
      duplicate: false,
    });
    return this.toResult(updated, role);
  }

  private toResult(
    row: {
      id: string;
      kind: string;
      content: string;
      metadata: unknown;
      createdAt?: Date;
    },
    role?: UserRole,
  ): AgentRunResult {
    const metadata = (row.metadata ?? {}) as Record<string, unknown>;
    // Spec 075: replay reconstrói a memória do metadata; título só para
    // ADMIN/MANAGER (cópias antigas com título não vazam p/ SALES/SUPPORT).
    const showTitle = role !== undefined && canReceiveMemoryTitle(role);
    const memory = Array.isArray(metadata.memoryContext)
      ? (metadata.memoryContext as AgentMemoryContextItem[]).map((m) => ({
          id: m.id,
          scope: m.scope,
          kind: m.kind,
          title: showTitle ? (m.title ?? null) : null,
          importance: m.importance,
        }))
      : [];
    return {
      id: row.id,
      agentId: String(metadata.agentId ?? row.kind.replace('agent:', '')) as AgentId,
      action: String(metadata.action ?? ''),
      status: String(metadata.status ?? 'pending_approval'),
      content: row.content,
      createdAt: row.createdAt,
      memory,
    };
  }

  /**
   * Spec 075 fatia 4: recupera top-K de memória relevante para o run, nos escopos que
   * o run conhece (TENANT sempre; CONVERSATION quando há `conversationId`), priorizada
   * pelo texto do run. Reaproveita FTS (fatia 1) e a semântica (fatia 3) via
   * `AiMemoryService.context`. Degradação honesta: sem serviço, erro ou vazio → `[]`;
   * nunca lança e nunca toca o rascunho enviável.
   */
  private async gatherMemory(
    tenantId: string,
    role: UserRole,
    input: RunInput,
    actorId: string,
  ): Promise<AgentMemoryContextItem[]> {
    // Spec 075: injeção de memória só p/ ADMIN/MANAGER (+SUPER_ADMIN da
    // plataforma). SALES/SUPPORT/VIEWER não recebem título nem contexto.
    if (!this.memory || !canReceiveMemoryTitle(role)) return [];
    const rawLimit = Number(process.env.AI_AGENT_MEMORY_LIMIT);
    const limit = Math.min(
      20,
      Math.max(1, Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 5),
    );
    const q = (input.context ?? '').trim().slice(0, 300) || undefined;
    const scopes: { scope: MemoryScope; subjectId?: string }[] = [{ scope: MemoryScope.TENANT }];
    if (input.conversationId) {
      scopes.push({ scope: MemoryScope.CONVERSATION, subjectId: input.conversationId });
    }
    const byId = new Map<string, AgentMemoryContextItem>();
    for (const target of scopes) {
      try {
        const items = await this.memory.context(
          tenantId,
          { scope: target.scope, subjectId: target.subjectId, q, limit },
          actorId,
        );
        for (const item of items) {
          if (!byId.has(item.id)) {
            byId.set(item.id, {
              id: item.id,
              scope: item.scope,
              kind: item.kind,
              title: item.title ?? null,
              importance: item.importance,
            });
          }
        }
      } catch {
        // degradação honesta: memória indisponível não derruba o run
      }
    }
    return [...byId.values()].sort((a, b) => b.importance - a.importance).slice(0, limit);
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
