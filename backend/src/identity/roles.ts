import { UserRole } from '../generated/prisma/client';

/** Fonte única (backend) dos papéis atribuíveis e da matriz exibida na UI. */
export const ASSIGNABLE_ROLES = [
  UserRole.SUPPORT,
  UserRole.SALES,
  UserRole.MANAGER,
  UserRole.ADMIN,
  UserRole.VIEWER,
] as const;

export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

const permission = (label: string, allowed: boolean) => ({ label, allowed });

export const ROLE_PERMISSIONS = [
  {
    role: UserRole.ADMIN,
    label: 'Administrador',
    permissions: [
      permission('Agenda: ver, criar, editar e mudar status', true),
      permission('Usuários e permissões', true),
      permission('Financeiro e cobrança', true),
      permission('Configurações do tenant', true),
    ],
  },
  {
    role: UserRole.MANAGER,
    label: 'Gestor',
    permissions: [
      permission('Agenda: ver, criar, editar e mudar status', true),
      permission('Usuários e permissões (visualizar)', true),
      permission('Financeiro e cobrança', true),
      permission('Configurações do tenant', true),
    ],
  },
  {
    role: UserRole.SALES,
    label: 'Vendas',
    permissions: [
      permission('Agenda: ver, criar, editar e mudar status', true),
      permission('Leads, funil e relatórios', true),
      permission('Usuários e permissões', false),
      permission('Financeiro e cobrança', false),
    ],
  },
  {
    role: UserRole.SUPPORT,
    label: 'Técnico (app do técnico)',
    permissions: [
      permission('App do técnico: próprios atendimentos, foto e assinatura', true),
      permission('Agenda: somente visualizar os próprios atendimentos', true),
      permission('Agenda: criar, editar, mudar status ou exportar', false),
      permission('Leads, funil, empresas, contatos e conversas', false),
      permission('Ordens de serviço: visualizar e concluir as dele', true),
      permission('Tarefas: somente visualizar as dele', true),
      permission('Propostas, contratos e SLA', false),
      permission('Usuários e permissões', false),
      permission('Financeiro e cobrança', false),
      permission('Configurar disponibilidade pública', false),
    ],
  },
  {
    role: UserRole.VIEWER,
    label: 'Somente leitura',
    permissions: [
      permission('Agenda: somente visualizar, sem dados de cliente de outro', true),
      permission('Agenda: criar, editar ou mudar status', false),
      permission('Ordens de serviço: visualizar, sem foto nem PDF', true),
      permission('Usuários e permissões', false),
      permission('Financeiro e cobrança', false),
    ],
  },
] as const;
