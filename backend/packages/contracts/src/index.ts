import { z } from "zod";

export const ROLES = ["creator", "reviewer", "read_only"] as const;
export type Role = (typeof ROLES)[number];

/** Higher number = more privileges. creator > reviewer > read_only. */
export const ROLE_LEVEL: Record<Role, number> = { read_only: 1, reviewer: 2, creator: 3 };

export const loginSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(256),
});
export type LoginDto = z.infer<typeof loginSchema>;

export interface AccessTokenPayload {
  sub: string;
  email: string;
  role: Role;
}

export interface AuthUser {
  id: string;
  email: string;
  role: Role;
}
