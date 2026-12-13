import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { createQueryClient } from "@/lib/queryClient";
import { setSaveFailure } from "@/lib/saveFailure";
import { UnsavedRowError } from "@/lib/tempIds";
import SaveFailedNotice from "./SaveFailedNotice";

beforeEach(() => act(() => setSaveFailure(null)));

const run = (mutationFn: (n: number) => Promise<unknown>, meta?: Record<string, unknown>) => {
    const client = createQueryClient();
    return act(() =>
        client
            .getMutationCache()
            .build(client, { mutationFn, meta })
            .execute(5)
            .catch(() => {}),
    );
};

it("reports a failed write and sends the same one again", async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue("ok");
    render(<SaveFailedNotice />);
    await run(send, { failure: "Could not add that set." });
    expect(screen.getByRole("alert")).toHaveTextContent("Could not add that set.");

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls[1][0]).toBe(5);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("stays quiet for a form that shows its own error, and for a knock-on failure", async () => {
    render(<SaveFailedNotice />);
    await run(() => Promise.reject(new Error("409")));
    await run(() => Promise.reject(new UnsavedRowError()), { failure: "Could not save that tick." });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
