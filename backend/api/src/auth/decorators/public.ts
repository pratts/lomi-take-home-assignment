import { SetMetadata } from "@nestjs/common";

export const IS_PUBLIC_KEY = "isPublic";
/** Skips JWT authentication and role checks for this route. */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
