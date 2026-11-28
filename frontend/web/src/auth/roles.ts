import type { Role } from "../api/types";

/** creator > reviewer > read_only. The server enforces this too; the UI only hides what would be refused. */
const LEVEL: Record<Role, number> = { read_only: 1, reviewer: 2, creator: 3 };

export const hasRole = (role: Role | undefined, min: Role): boolean => role !== undefined && LEVEL[role] >= LEVEL[min];

export type Action = "upload" | "review" | "retry";
const REQUIRED: Record<Action, Role> = { upload: "creator", review: "reviewer", retry: "reviewer" };

export const can = (role: Role | undefined, action: Action): boolean => hasRole(role, REQUIRED[action]);

export const ROLE_LABEL: Record<Role, string> = { creator: "Creator", reviewer: "Reviewer", read_only: "Read-only" };
