import { extendZodWithOpenApi } from "@asteasolutions/zod-to-openapi";
import { z } from "zod";

// Must run before any schema calls .openapi(); import this module first.
extendZodWithOpenApi(z);
