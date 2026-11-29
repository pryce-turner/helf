import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import PageHeader from "./PageHeader";

const at = (route: string) =>
    render(
        <MemoryRouter initialEntries={[route]}>
            <PageHeader title="Body" subtitle="Last 30 days" actions={<button>Act</button>} />
        </MemoryRouter>,
    );

describe("PageHeader", () => {
    it("renders the title, subtitle and actions", () => {
        at("/progress/body");
        expect(screen.getByRole("heading", { level: 1, name: "Body" })).toBeInTheDocument();
        expect(screen.getByText("Last 30 days")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Act" })).toBeInTheDocument();
    });

    it("links a Settings gear at the end of the row", () => {
        at("/progress/body");
        const gear = screen.getByRole("link", { name: "Settings" });
        expect(gear).toHaveAttribute("href", "/settings");
        // Last in the actions group, so it is the right-most control.
        expect(gear.parentElement?.lastElementChild).toBe(gear);
    });

    it("hides the gear on /settings", () => {
        at("/settings");
        expect(screen.queryByRole("link", { name: "Settings" })).not.toBeInTheDocument();
    });
});
