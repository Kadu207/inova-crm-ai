/**
 * Boot fail-closed (spec 052): a API só pode rodar com papel restrito
 * (crm_app: NOSUPERUSER/NOBYPASSRLS). Se a DATABASE_URL apontar para o dono
 * ou outro papel privilegiado, o FORCE RLS deixa de isolar tenants — em
 * produção isso aborta o boot em vez de subir inseguro em silêncio.
 * Fora de produção apenas avisa (dev local costuma conectar como dono).
 */

export interface DbRoleInfo {
  rolname: string;
  rolsuper: boolean;
  rolbypassrls: boolean;
  rolcreatedb: boolean;
  rolcreaterole: boolean;
  rolreplication: boolean;
}

const PRIVILEGES: Array<[keyof DbRoleInfo, string]> = [
  ['rolsuper', 'superuser'],
  ['rolbypassrls', 'BYPASSRLS'],
  ['rolcreatedb', 'CREATEDB'],
  ['rolcreaterole', 'CREATEROLE'],
  ['rolreplication', 'REPLICATION'],
];

export function assertRestrictedDbRole(
  role: DbRoleInfo,
  nodeEnv: string | undefined,
  warn: (message: string) => void = () => undefined,
): void {
  const granted = PRIVILEGES.filter(([key]) => role[key] === true).map(([, label]) => label);
  if (granted.length === 0) return;
  const message =
    `Papel de banco "${role.rolname}" tem privilégio (${granted.join(', ')}); ` +
    'a API exige papel restrito (crm_app NOSUPERUSER/NOBYPASSRLS) para o RLS ' +
    'isolar tenants. Corrija a DATABASE_URL/POSTGRES_APP_USER (spec 052).';
  if ((nodeEnv ?? '').trim().toLowerCase() === 'production') {
    throw new Error(message);
  }
  warn(`[db-role-guard] ${message} Permitido fora de produção.`);
}
