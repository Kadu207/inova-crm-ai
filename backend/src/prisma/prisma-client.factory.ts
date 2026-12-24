import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';

export interface PrismaPoolConfig {
  connectionString: string;
  max: number;
  connectionTimeoutMillis: number;
  idleTimeoutMillis: number;
}

function positiveInt(value: string | null, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Prisma 6 used a 5s pool timeout. Preserve that bound explicitly because
 * node-pg otherwise waits forever for a connection. DATABASE_URL values are
 * never included in errors.
 */
export function prismaPoolConfig(databaseUrl = process.env.DATABASE_URL): PrismaPoolConfig {
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required');
  }
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error('DATABASE_URL is invalid');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('DATABASE_URL must use PostgreSQL');
  }
  const max = positiveInt(url.searchParams.get('connection_limit'), 10);
  const poolTimeoutSeconds = positiveInt(url.searchParams.get('pool_timeout'), 5);
  return {
    connectionString: databaseUrl,
    max,
    connectionTimeoutMillis: poolTimeoutSeconds * 1000,
    idleTimeoutMillis: 30_000,
  };
}

export function createPrismaClient(databaseUrl = process.env.DATABASE_URL): PrismaClient {
  const adapter = new PrismaPg(prismaPoolConfig(databaseUrl));
  return new PrismaClient({ adapter });
}
