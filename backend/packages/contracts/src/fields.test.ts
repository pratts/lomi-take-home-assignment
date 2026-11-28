import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DOCUMENT_FIELDS } from "./index";

describe("DOCUMENT_FIELDS", () => {
  it("matches fixtures/expected-fields.json exactly", () => {
    const expected = JSON.parse(readFileSync(resolve(__dirname, "../../../../fixtures/expected-fields.json"), "utf8"));
    expect(DOCUMENT_FIELDS).toEqual(expected);
  });
});

import { FIELD_HINTS } from "./index";

describe("FIELD_HINTS", () => {
  it("describes every field of every document type, and nothing else", () => {
    for (const [type, fields] of Object.entries(DOCUMENT_FIELDS)) {
      expect(Object.keys(FIELD_HINTS[type as keyof typeof FIELD_HINTS]).sort(), type).toEqual(fields.map((f) => f.field).sort());
    }
  });
});
