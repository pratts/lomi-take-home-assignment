import { PrismaClient } from "@app/db";

/** Each package's integration tests get their own Postgres database and Redis DB so parallel runs cannot collide. */
const base = process.env.TEST_DATABASE_URL;

export const testDatabaseUrl: string | undefined = base ? withDatabaseName(base, `${new URL(base).pathname.slice(1)}_worker`) : undefined;

const redisBase = process.env.TEST_REDIS_URL ?? "redis://localhost:6380";
export const testRedisUrl = `${redisBase.replace(/\/\d+$/, "")}/15`;

function withDatabaseName(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

/** Creates the database if it does not exist yet (connects to the server's maintenance database). */
export async function ensureDatabase(url: string): Promise<void> {
  const target = new URL(url).pathname.slice(1);
  const admin = new PrismaClient({ datasources: { db: { url: withDatabaseName(url, "postgres") } } });
  try {
    const found = await admin.$queryRawUnsafe<Array<{ datname: string }>>("SELECT datname FROM pg_database WHERE datname = $1", target);
    if (found.length === 0) await admin.$executeRawUnsafe(`CREATE DATABASE "${target.replace(/"/g, "")}"`);
  } finally {
    await admin.$disconnect();
  }
}
