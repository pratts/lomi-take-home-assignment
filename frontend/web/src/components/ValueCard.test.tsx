import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/errors";
import type { Review } from "../api/types";
import { value } from "../test/factories";
import { ValueCard } from "./ValueCard";

const review = (over: Partial<Review> = {}): Review => ({ id: "r1", action: "approved", correctedValue: null, note: null, reviewerEmail: "rev@x.com", carriedFromReviewId: null, createdAt: "2026-01-03T09:00:00Z", ...over });
const setup = (props: Partial<Parameters<typeof ValueCard>[0]> = {}) => {
  const onReview = vi.fn().mockResolvedValue(undefined);
  const onSelect = vi.fn();
  render(<ValueCard value={value()} canReview selected={false} onSelect={onSelect} onReview={onReview} {...props} />);
  return { onReview, onSelect, user: userEvent.setup() };
};

describe("ValueCard", () => {
  it("shows the value beside its exact source quote and says it needs review", () => {
    setup();
    expect(screen.getByRole("heading", { name: "Total amount" })).toBeInTheDocument();
    expect(screen.getByText("$5,230.29")).toBeInTheDocument();
    expect(screen.getByText("Total Due: $5,230.29")).toBeInTheDocument();
    expect(screen.getByText("Needs review")).toBeInTheDocument();
  });

  describe("review actions follow the role", () => {
    it("a reviewer can approve and correct", () => {
      setup();
      expect(screen.getByRole("button", { name: "Approve" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Correct" })).toBeInTheDocument();
    });
    it("a read-only user sees the value and quote but no actions", () => {
      setup({ canReview: false });
      expect(screen.getByText("$5,230.29")).toBeInTheDocument();
      expect(screen.queryByRole("button")).not.toBeInTheDocument();
    });
  });

  it("approve sends the approve action", async () => {
    const { onReview, user } = setup();
    await user.click(screen.getByRole("button", { name: "Approve" }));
    expect(onReview).toHaveBeenCalledWith({ action: "approve" });
  });

  it("correct opens a form; saving sends the value and note", async () => {
    const { onReview, user } = setup();
    await user.click(screen.getByRole("button", { name: "Correct" }));
    const input = screen.getByLabelText("Correct value");
    expect(input).toHaveValue("5230.29"); // starts from the current value
    await user.clear(input);
    await user.type(input, "5320.29");
    await user.type(screen.getByLabelText(/Note/), "digits swapped");
    await user.click(screen.getByRole("button", { name: "Save correction" }));
    expect(onReview).toHaveBeenCalledWith({ action: "correct", value: "5320.29", note: "digits swapped" });
    await waitFor(() => expect(screen.queryByLabelText("Correct value")).not.toBeInTheDocument()); // closes on success
  });

  it("omits the note when it is blank", async () => {
    const { onReview, user } = setup();
    await user.click(screen.getByRole("button", { name: "Correct" }));
    await user.clear(screen.getByLabelText("Correct value"));
    await user.type(screen.getByLabelText("Correct value"), "1");
    await user.click(screen.getByRole("button", { name: "Save correction" }));
    expect(onReview).toHaveBeenCalledWith({ action: "correct", value: "1", note: undefined });
  });

  it("will not save an empty correction or one in the wrong format, and does not call the server", async () => {
    const { onReview, user } = setup();
    await user.click(screen.getByRole("button", { name: "Correct" }));
    await user.clear(screen.getByLabelText("Correct value"));
    expect(screen.getByRole("button", { name: "Save correction" })).toBeDisabled();
    await user.type(screen.getByLabelText("Correct value"), "$5,000");
    await user.click(screen.getByRole("button", { name: "Save correction" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/plain number/);
    expect(onReview).not.toHaveBeenCalled();
  });

  it("cancel closes the form without saving", async () => {
    const { onReview, user } = setup();
    await user.click(screen.getByRole("button", { name: "Correct" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText("Correct value")).not.toBeInTheDocument();
    expect(onReview).not.toHaveBeenCalled();
  });

  it("shows the server's refusal inline and keeps the form open (409 / 400)", async () => {
    const onReview = vi.fn().mockRejectedValue(new ApiError(409, "Only the latest version of a document can be reviewed"));
    const { user } = setup({ onReview });
    await user.click(screen.getByRole("button", { name: "Approve" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Only the latest version of a document can be reviewed");
  });

  it("falls back to a generic message for unexpected errors", async () => {
    const { user } = setup({ onReview: vi.fn().mockRejectedValue(new Error("boom")) });
    await user.click(screen.getByRole("button", { name: "Approve" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save. Try again.");
  });

  it("clicking an action does not also select the card; clicking the card selects it", async () => {
    const { onSelect, user } = setup();
    await user.click(screen.getByRole("button", { name: "Approve" }));
    expect(onSelect).not.toHaveBeenCalled();
    await user.click(screen.getByRole("heading", { name: "Total amount" }));
    expect(onSelect).toHaveBeenCalledOnce();
  });

  describe("after review", () => {
    it("approved: shows who and when", () => {
      setup({ value: value({ state: "approved", review: review(), reviewHistory: [review()] }) });
      expect(screen.getByText("Approved")).toBeInTheDocument();
      expect(screen.getByText(/by rev@x\.com/)).toBeInTheDocument();
    });

    it("approved: nothing is left to approve, so only Correct is offered", () => {
      setup({ value: value({ state: "approved", review: review(), reviewHistory: [review()] }) });
      expect(screen.queryByRole("button", { name: /approve/i })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Correct" })).toBeInTheDocument();
    });

    it("corrected: offers to edit the correction or restore the extracted value, which approves it", async () => {
      const r = review({ action: "corrected", correctedValue: "5320.29" });
      const { onReview, user } = setup({ value: value({ state: "corrected", effectiveValue: "5320.29", review: r, reviewHistory: [r] }) });
      expect(screen.getByRole("button", { name: "Edit correction" })).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Restore extracted value" }));
      expect(onReview).toHaveBeenCalledWith({ action: "approve" });
    });

    it("an approved gap (confirmed missing) can still be filled in, but not confirmed again", () => {
      const r = review();
      setup({ value: value({ value: null, evidence: null, isGap: true, gapReason: "none", effectiveValue: null, state: "approved", review: r, reviewHistory: [r] }) });
      expect(screen.queryByRole("button", { name: "Confirm missing" })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Enter value" })).toBeInTheDocument();
    });

    it("a filled-in gap can be marked as missing again", () => {
      const r = review({ action: "corrected", correctedValue: "72000" });
      setup({ value: value({ value: null, evidence: null, isGap: true, gapReason: "none", effectiveValue: "72000", state: "corrected", review: r, reviewHistory: [r] }) });
      expect(screen.getByRole("button", { name: "Mark as missing" })).toBeInTheDocument();
    });

    it("corrected: shows the correction prominently with the original struck beside it, and the note", () => {
      const r = review({ action: "corrected", correctedValue: "5320.29", note: "digits swapped" });
      setup({ value: value({ state: "corrected", effectiveValue: "5320.29", review: r, reviewHistory: [r] }) });
      expect(screen.getByText("$5,320.29")).toBeInTheDocument();
      expect(screen.getByText("Extracted as $5,230.29")).toBeInTheDocument();
      expect(screen.getByText(/digits swapped/)).toBeInTheDocument();
    });

    it("lists the review history when there is more than one review", () => {
      const a = review({ id: "a", action: "corrected", correctedValue: "1" });
      const b = review({ id: "b", reviewerEmail: "second@x.com" });
      setup({ value: value({ state: "approved", review: b, reviewHistory: [b, a] }) });
      expect(screen.getByText("Review history (2)")).toBeInTheDocument();
    });
  });

  describe("versions: comparison with the previous version", () => {
    const prev = (over = {}) => ({ versionNo: 1, value: "2025-10-14", effectiveValue: "2025-10-14", state: "approved" as const, reviewerEmail: "rev@x.com", changed: true, ...over });
    const dateValue = (over = {}) => value({ field: "due_date", fieldType: "date", value: "2025-11-13", effectiveValue: "2025-11-13", evidence: "Due Date: 2025-11-13", ...over });

    it("a changed value says so and shows what it was and how it had been reviewed", () => {
      setup({ value: dateValue({ previous: prev() }) });
      expect(screen.getByText(/Changed since v1/)).toBeInTheDocument();
      expect(screen.getByText(/It was 2025-10-14 \(approved by rev@x\.com\)/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Approve" })).toBeInTheDocument(); // still needs a decision
    });

    it("shows the corrected value a reviewer had settled on, not the raw extraction", () => {
      setup({ value: dateValue({ previous: prev({ effectiveValue: "2025-10-20", state: "corrected" }) }) });
      expect(screen.getByText(/It was 2025-10-20 \(corrected by rev@x\.com\)/)).toBeInTheDocument();
    });

    it("a carried-over value says its review was kept", () => {
      const r = review({ action: "carried_over" });
      setup({ value: dateValue({ state: "carried_over", review: r, reviewHistory: [r], previous: prev({ changed: false }) }) });
      expect(screen.getByText(/Unchanged since v1: the review was kept \(approved by rev@x\.com\)/)).toBeInTheDocument();
      expect(screen.getByText("Carried over")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /approve/i })).not.toBeInTheDocument(); // nothing left to approve
      expect(screen.getByRole("button", { name: "Correct" })).toBeInTheDocument();
    });

    it("an unchanged value that still needs review (identical document) says why", () => {
      setup({ value: dateValue({ previous: prev({ changed: false }) }) });
      expect(screen.getByText(/Same as v1 .* but it needs review again/)).toBeInTheDocument();
    });

    it("the first version has no comparison note", () => {
      setup({ value: dateValue() });
      expect(screen.queryByText(/since v/)).not.toBeInTheDocument();
    });

    it("a previous gap is shown as a dash", () => {
      setup({ value: dateValue({ previous: prev({ value: null, effectiveValue: null }) }) });
      expect(screen.getByText(/It was — \(approved/)).toBeInTheDocument();
    });
  });

  describe("gaps are never hidden", () => {
    const gap = value({ id: "g", field: "median_household_income", value: null, evidence: null, isGap: true, gapReason: "The excerpt does not mention household income", effectiveValue: null });

    it("shows that nothing was found and why", () => {
      setup({ value: gap });
      expect(screen.getByText("Not found in the document")).toBeInTheDocument();
      expect(screen.getByText(/The excerpt does not mention household income/)).toBeInTheDocument();
      expect(screen.queryByRole("blockquote")).not.toBeInTheDocument();
    });

    it("offers to confirm it is missing, or to enter the value", async () => {
      const { onReview, user } = setup({ value: gap });
      await user.click(screen.getByRole("button", { name: "Confirm missing" }));
      expect(onReview).toHaveBeenCalledWith({ action: "approve" });
      expect(screen.getByRole("button", { name: "Enter value" })).toBeInTheDocument();
    });

    it("a gap a reviewer filled in shows the entered value", () => {
      const r = review({ action: "corrected", correctedValue: "72000" });
      setup({ value: { ...gap, state: "corrected", effectiveValue: "72000", review: r, reviewHistory: [r] } });
      expect(screen.getByText("$72,000.00")).toBeInTheDocument();
      expect(screen.getByText(/The excerpt does not mention/)).toBeInTheDocument(); // the reason is still visible
    });
  });
});
