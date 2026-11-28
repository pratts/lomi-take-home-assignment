import { SetMetadata } from "@nestjs/common";
import type { Role } from "@app/contracts";

export const MIN_ROLE_KEY = "minRole";
/** Minimum role required. creator > reviewer > read_only. Routes without it are denied. */
export const MinRole = (role: Role) => SetMetadata(MIN_ROLE_KEY, role);
