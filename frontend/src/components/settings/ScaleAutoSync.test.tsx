import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import ScaleAutoSync from "./ScaleAutoSync";
import * as sync from "@/lib/scaleSync";
import type { ScaleAutoSyncState } from "@/lib/scaleSync";

vi.mock("@/lib/scaleSync");
const m = vi.mocked(sync);

const state = (over: Partial<ScaleAutoSyncState> = {}): ScaleAutoSyncState => ({
    enabled: false,
    paired: false,
    deviceName: null,
    status: "off",
    nextReadAt: null,
    lastSyncAt: null,
    lastResult: null,
    lastSummary: null,
    lastError: null,
    pendingReadings: 0,
    ...over,
});

beforeEach(() => {
    vi.resetAllMocks();
    m.isScaleAutoSyncAvailable.mockReturnValue(true);
    m.needsAppUpdateForScaleSync.mockReturnValue(false);
    m.subscribeScaleAutoSync.mockReturnValue(() => {});
});

it("renders nothing in a browser", () => {
    m.isScaleAutoSyncAvailable.mockReturnValue(false);
    const { container } = render(<ScaleAutoSync credentials={{ consentCode: 1234 }} />);
    expect(container).toBeEmptyDOMElement();
});

it("asks for an app update on an old APK", () => {
    m.isScaleAutoSyncAvailable.mockReturnValue(false);
    m.needsAppUpdateForScaleSync.mockReturnValue(true);
    render(<ScaleAutoSync credentials={null} />);
    expect(screen.getByText("Update the app to sync the scale in the background")).toBeInTheDocument();
});

it("pairs with the step-on-the-scale instruction, then allows the switch", async () => {
    m.getScaleAutoSync.mockResolvedValue(state());
    m.pairScaleNative.mockResolvedValue(state({ paired: true, deviceName: "BF720" }));
    render(<ScaleAutoSync credentials={{ consentCode: 1234 }} />);

    expect(screen.getByText(/Step on the scale first/)).toBeInTheDocument();
    const toggle = screen.getByRole("checkbox", { name: "Auto-sync" });
    expect(toggle).toBeDisabled();

    await userEvent.click(await screen.findByRole("button", { name: "Pair scale" }));
    expect(await screen.findByText("BF720")).toBeInTheDocument();
    expect(toggle).toBeEnabled();
    expect(screen.getByRole("button", { name: "Forget scale" })).toBeInTheDocument();
});

it("passes the stored credentials when switching on", async () => {
    m.getScaleAutoSync.mockResolvedValue(state({ paired: true, deviceName: "BF720" }));
    m.setScaleAutoSync.mockResolvedValue(state({ paired: true, enabled: true, status: "waiting" }));
    render(<ScaleAutoSync credentials={{ consentCode: 1234 }} />);

    const toggle = screen.getByRole("checkbox", { name: "Auto-sync" });
    await waitFor(() => expect(toggle).toBeEnabled());
    await userEvent.click(toggle);

    expect(m.setScaleAutoSync).toHaveBeenCalledWith(true, { consentCode: 1234 });
    expect(await screen.findByText(/daily at noon/)).toBeInTheDocument();
});

it("stays off without a consent code", async () => {
    m.getScaleAutoSync.mockResolvedValue(state({ paired: true, deviceName: "BF720" }));
    render(<ScaleAutoSync credentials={null} />);
    await screen.findByText("BF720");
    expect(screen.getByRole("checkbox", { name: "Auto-sync" })).toBeDisabled();
});

it("shows live status, last sync, pending readings and errors, and shows a rejection", async () => {
    let push: (s: ScaleAutoSyncState) => void = () => {};
    m.subscribeScaleAutoSync.mockImplementation((l) => {
        push = l;
        return () => {};
    });
    m.getScaleAutoSync.mockResolvedValue(state({ paired: true, enabled: true, deviceName: "BF720", status: "waiting" }));
    m.forgetScaleNative.mockRejectedValue(new Error("Bluetooth is off"));
    render(<ScaleAutoSync credentials={{ consentCode: 1234 }} />);
    await screen.findByText("BF720");

    act(() => push(
        state({
            paired: true,
            enabled: true,
            deviceName: "BF720",
            status: "waiting",
            nextReadAt: new Date(2026, 10, 29, 12, 0),
            lastSyncAt: new Date(2026, 10, 28, 7, 30),
            lastSummary: "2 readings, 1 new",
            pendingReadings: 3,
            lastError: "Helf unreachable",
        }),
    ));
    expect(await screen.findByText(/2 readings, 1 new/)).toBeInTheDocument();
    expect(screen.getByText("3 readings")).toBeInTheDocument();
    expect(screen.getByText("Next read")).toBeInTheDocument();
    expect(screen.getByText("Helf unreachable")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Forget scale" }));
    expect(await screen.findByText("Bluetooth is off")).toBeInTheDocument();
});
