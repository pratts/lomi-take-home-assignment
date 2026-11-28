import type { FieldType } from "./index";

const NUMERIC = /^-?\d+(\.\d+)?$/;

/** The one definition of "a valid value for this field type", shared by extraction and review. Null = valid. */
export function fieldValueError(type: FieldType, value: string): string | null {
  switch (type) {
    case "date": {
      const parsed = new Date(`${value}T00:00:00Z`);
      const real = /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
      return real ? null : "Value is not a valid ISO date (YYYY-MM-DD)";
    }
    case "money":
    case "number":
    case "percent":
      return NUMERIC.test(value) ? null : `Value is not a plain ${type} number`;
    default:
      return null;
  }
}
