/**
 * Create (or update the password/role of) a user. There is no registration endpoint.
 *
 * Usage (from repo root):
 *   CREATE_USER_PASSWORD='...' pnpm --filter @app/scripts create-user --email a@b.com --role reviewer
 * Roles: creator | reviewer | read_only
 * The password is read from CREATE_USER_PASSWORD (not a CLI flag, to keep it out of shell history).
 */
import { parseArgs } from "node:util";
import { PrismaClient, Role, hashPassword } from "@app/db";

async function main() {
  const { values } = parseArgs({ options: { email: { type: "string" }, role: { type: "string" } } });
  const password = process.env.CREATE_USER_PASSWORD;
  if (!values.email || !values.role || !password) {
    throw new Error("Usage: CREATE_USER_PASSWORD=... create-user --email <email> --role <creator|reviewer|read_only>");
  }
  if (!(values.role in Role)) throw new Error(`Invalid role "${values.role}"`);
  if (password.length < 8) throw new Error("Password must be at least 8 characters");

  const prisma = new PrismaClient();
  const passwordHash = await hashPassword(password);
  const role = values.role as Role;
  const user = await prisma.user.upsert({
    where: { email: values.email.toLowerCase() },
    update: { passwordHash, role },
    create: { email: values.email.toLowerCase(), passwordHash, role },
  });
  console.log(`User ${user.email} ready with role ${user.role}`);
  await prisma.$disconnect();
}

main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
