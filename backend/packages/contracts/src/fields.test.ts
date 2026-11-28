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
