import { PrismaClient, Role, hashPassword } from "./index";

const DEMO_USERS: Array<{ email: string; role: Role }> = [
  { email: "creator@example.com", role: Role.creator },
  { email: "reviewer@example.com", role: Role.reviewer },
  { email: "reader@example.com", role: Role.read_only },
];

async function main() {
  const prisma = new PrismaClient();
  const password = process.env.SEED_USER_PASSWORD;
  if (!password) throw new Error("SEED_USER_PASSWORD is required to seed demo users");
  const passwordHash = await hashPassword(password);
  for (const u of DEMO_USERS) {
    await prisma.user.upsert({ where: { email: u.email }, update: {}, create: { ...u, passwordHash } });
  }
  await prisma.$disconnect();
  console.log(`Seeded ${DEMO_USERS.length} demo users`);
}

main().catch((e) => { console.error(e); process.exit(1); });
