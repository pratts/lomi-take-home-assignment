import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { EvidenceText } from "./EvidenceText";

const TEXT = "Invoice Number: INV-1\nTotal Due: $5,230.29\nThanks";

describe("EvidenceText", () => {
  it("highlights exactly the evidence span and keeps the rest of the text", () => {
    const start = TEXT.indexOf("Total Due: $5,230.29");
    const { container } = render(<EvidenceText text={TEXT} highlight={{ start, end: start + "Total Due: $5,230.29".length }} />);
    expect(container.querySelector("mark")?.textContent).toBe("Total Due: $5,230.29");
    expect(container.textContent).toBe(TEXT);
  });
  it("shows plain text with no highlight when nothing is selected", () => {
    const { container } = render(<EvidenceText text={TEXT} highlight={null} />);
    expect(container.querySelector("mark")).toBeNull();
    expect(container.textContent).toBe(TEXT);
  });
  it.each([[{ start: -1, end: 5 }], [{ start: 5, end: 5 }], [{ start: 10, end: 9999 }]])("ignores impossible offsets %j instead of crashing", (h) => {
    const { container } = render(<EvidenceText text={TEXT} highlight={h} />);
    expect(container.querySelector("mark")).toBeNull();
    expect(container.textContent).toBe(TEXT);
  });
});
