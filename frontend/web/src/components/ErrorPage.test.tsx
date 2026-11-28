import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/errors";
import { ErrorPage, kindOf, QueryError } from "./ErrorPage";

const at = (ui: React.ReactElement) =>
  render(
    <MemoryRouter initialEntries={["/somewhere/deep"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route path="/" element={<p>HOME PAGE</p>} />
        <Route path="/login" element={<p>LOGIN PAGE</p>} />
        <Route path="*" element={ui} />
      </Routes>
    </MemoryRouter>,
  );

describe("ErrorPage", () => {
  it("403: explains the access problem and the button takes you home", async () => {
    at(<ErrorPage kind="forbidden" />);
    expect(screen.getByRole("alert")).toHaveTextContent("You don't have access to this");
    await userEvent.click(screen.getByRole("button", { name: "Go to home page" }));
    expect(screen.getByText("HOME PAGE")).toBeInTheDocument();
  });
  it("404: says it cannot be found and offers home", async () => {
    at(<ErrorPage kind="notFound" />);
    expect(screen.getByText("We can't find that")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Go to home page" }));
    expect(screen.getByText("HOME PAGE")).toBeInTheDocument();
  });
  it("server error: offers Try again and home, and shows the detail", async () => {
    const retry = vi.fn();
    at(<ErrorPage kind="server" detail="Cannot reach the server." onRetry={retry} />);
    expect(screen.getByText("Cannot reach the server.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Go to home page" })).toBeInTheDocument();
  });
  it("no Try again for errors that retrying cannot fix", () => {
    at(<ErrorPage kind="forbidden" onRetry={() => undefined} />);
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });
  it("401: sends you to sign in", async () => {
    at(<ErrorPage kind="unauthorized" />);
    await userEvent.click(screen.getByRole("button", { name: "Go to sign in" }));
    expect(screen.getByText("LOGIN PAGE")).toBeInTheDocument();
  });
});

describe("kindOf / QueryError", () => {
  it("maps API errors to pages", () => {
    expect(kindOf(new ApiError(403, "x"))).toBe("forbidden");
    expect(kindOf(new ApiError(404, "x"))).toBe("notFound");
    expect(kindOf(new ApiError(401, "x"))).toBe("unauthorized");
    expect(kindOf(new ApiError(500, "x"))).toBe("server");
    expect(kindOf(new ApiError(0, "x"))).toBe("server");
    expect(kindOf(new Error("x"))).toBe("server");
  });
  it("QueryError renders the page for the error", () => {
    at(<QueryError error={new ApiError(403, "no")} />);
    expect(screen.getByText("You don't have access to this")).toBeInTheDocument();
  });
});
