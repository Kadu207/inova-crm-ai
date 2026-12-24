import { PrismaClient, UserRole, TenantPlan, TenantStatus } from '../src/generated/prisma/client';
import { createPrismaClient } from '../src/prisma/prisma-client.factory';
import * as bcrypt from 'bcrypt';

const prisma = createPrismaClient();

const TENANT_SLUG = process.env.SEED_TENANT_SLUG ?? 'inova';
const TENANT_NAME = process.env.SEED_TENANT_NAME ?? 'Inova TI';
const ADMIN_EMAIL = process.env.SEED_ADMIN_EMAIL ?? 'admin@inovatitech.com.br';
/** Em produção use SEED_ADMIN_PASSWORD (ver .credentials-operator.txt na VPS). */
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD;
const ADMIN_NAME = process.env.SEED_ADMIN_NAME ?? 'Admin Inova TI';

function resolveAdminPassword(): string {
  const nodeEnv = (process.env.NODE_ENV ?? 'development').trim();
  if (ADMIN_PASSWORD && ADMIN_PASSWORD.length > 0) {
    return ADMIN_PASSWORD;
  }
  if (nodeEnv === 'production') {
    throw new Error(
      'SEED_ADMIN_PASSWORD is required when NODE_ENV=production (no default password)',
    );
  }
  // Local/test only — never used when NODE_ENV=production
  return 'ChangeMeLocalOnly@2026!';
}

async function withTenantTx<T>(
  tenantId: string,
  fn: (
    tx: Omit<PrismaClient, '$connect' | '$disconnect' | '$on' | '$transaction' | '$extends'>,
  ) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      SELECT set_config('app.tenant_id', ${tenantId}, true)
    `;
    return fn(tx);
  });
}

async function main(): Promise<void> {
  const password = resolveAdminPassword();
  const passwordHash = await bcrypt.hash(password, 12);

  const chatwootAccountId = Number(process.env.SEED_CHATWOOT_ACCOUNT_ID ?? '1');

  // tenants table has no RLS
  const tenant = await prisma.tenant.upsert({
    where: { slug: TENANT_SLUG },
    update: {
      name: TENANT_NAME,
      status: TenantStatus.ACTIVE,
      plan: TenantPlan.STARTER,
      chatwootAccountId: Number.isFinite(chatwootAccountId) ? chatwootAccountId : 1,
    },
    create: {
      slug: TENANT_SLUG,
      name: TENANT_NAME,
      status: TenantStatus.ACTIVE,
      plan: TenantPlan.STARTER,
      chatwootAccountId: Number.isFinite(chatwootAccountId) ? chatwootAccountId : 1,
    },
  });

  const user = await withTenantTx(tenant.id, (tx) =>
    tx.user.upsert({
      where: {
        tenantId_email: { tenantId: tenant.id, email: ADMIN_EMAIL },
      },
      update: {
        name: ADMIN_NAME,
        passwordHash,
        // Platform operator on primary seed tenant can manage SaaS tenants.
        role: UserRole.SUPER_ADMIN,
        isActive: true,
      },
      create: {
        tenantId: tenant.id,
        email: ADMIN_EMAIL,
        name: ADMIN_NAME,
        passwordHash,
        role: UserRole.SUPER_ADMIN,
        isActive: true,
      },
    }),
  );

  const existingPipeline = await withTenantTx(tenant.id, (tx) =>
    tx.pipeline.findFirst({
      where: { tenantId: tenant.id, name: 'Funil Comercial' },
    }),
  );

  if (!existingPipeline) {
    await withTenantTx(tenant.id, (tx) =>
      tx.pipeline.create({
        data: {
          tenantId: tenant.id,
          name: 'Funil Comercial',
          isDefault: true,
          stages: {
            create: [
              { tenantId: tenant.id, name: 'Novo', order: 1, probability: 10 },
              { tenantId: tenant.id, name: 'Qualificado', order: 2, probability: 30 },
              { tenantId: tenant.id, name: 'Proposta', order: 3, probability: 60 },
              { tenantId: tenant.id, name: 'Negociação', order: 4, probability: 80 },
              { tenantId: tenant.id, name: 'Ganho', order: 5, probability: 100 },
            ],
          },
        },
      }),
    );
  }

  console.log('Seed OK');
  console.log(`  tenant: ${tenant.slug} (${tenant.id})`);
  console.log(`  chatwootAccountId: ${tenant.chatwootAccountId}`);
  console.log(`  admin:  ${user.email}`);
  console.log(`  pass:   (set via SEED_ADMIN_PASSWORD — not logged)`);
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
