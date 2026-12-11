/**
 * The scale section of Settings - plan 0015, moved from the body page by plan
 * 0028.
 *
 * What is worth mounting is the gating, because both gates fail *silently* in
 * ways a type cannot catch. A browser without Web Bluetooth must not be shown
 * a button that throws when tapped, and a scale whose consent code has never
 * been entered returns an empty replay that looks exactly like an empty ring.
 *
 * The drain itself is not mounted: it needs a GATT server, and the decoding it
 * feeds is covered by `src/lib/bcs.test.ts` against fixture bytes.
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderPage } from "@/test/renderPage";
import Settings from "./Settings";
import { bodyCompositionApi, systemApi } from "@/lib/api";
import * as scale from "@/lib/scale";

vi.mock("@/lib/api", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/api")>();
    return {
        ...actual,
        bodyCompositionApi: {
            ...actual.bodyCompositionApi,
            syncBodySpec: vi.fn(),
            syncScale: vi.fn(),
        },
        watchBatteryApi: { log: vi.fn().mockResolvedValue([]) },
        sleepApi: {
            settings: vi.fn().mockResolvedValue({
                settings: {
                    alarm: { enabled: false, time: "07:00", days: [1, 2, 3, 4, 5], window_min: 30, hr_rise_bpm: 5, buzzer: false },
                    raw: false,
                },
                watch_path: "/Apps/SleepLog/alarm.json",
                config: "{}",
                crc32: 0,
                pushed: null,
                on_watch: false,
            }),
            nights: vi.fn().mockResolvedValue([]),
        },
    };
});

const api = vi.mocked(bodyCompositionApi);

beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
});

afterEach(() => {
    vi.unstubAllGlobals();
});

const withBluetooth = (present: boolean) =>
    vi.spyOn(scale, "isSupported").mockReturnValue(present);

it("has a section for each kind of setup, in order", async () => {
    withBluetooth(true);
    renderPage(<Settings />, "/settings");

    const headings = await screen.findAllByRole("heading", { level: 2 });
    expect(headings.map((h) => h.textContent)).toEqual(["Watch", "Sleep", "Scale", "BodySpec", "Bloodwork", "Data"]);
    expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Seed presets/i })).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/BodySpec access token/i)).toBeInTheDocument();
});

it("shows no gear on the settings page itself", async () => {
    withBluetooth(false);
    renderPage(<Settings />, "/settings");

    await screen.findByRole("heading", { level: 1, name: "Settings" });
    expect(screen.queryByRole("link", { name: "Settings" })).not.toBeInTheDocument();
});

it("shows no Auto-sync row in a browser", async () => {
    withBluetooth(true);
    renderPage(<Settings />, "/settings");

    await screen.findByRole("button", { name: /Seed presets/i });
    expect(screen.queryByTestId("scale-auto-sync")).not.toBeInTheDocument();
});

it("hides the control entirely where Web Bluetooth is absent", async () => {
    // Firefox always, and Brave until it is enabled at brave://flags. Showing
    // a disabled button would invite tapping it; showing nothing is honest.
    withBluetooth(false);
    renderPage(<Settings />, "/settings");

    await screen.findByText(/cannot pair the scale/i);
    expect(screen.queryByRole("button", { name: /Read scale/i })).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Consent code/i)).not.toBeInTheDocument();
});


it("asks for the consent code before offering to read", async () => {
    // The BF720 gates measurements behind UDS consent. Without it a drain
    // connects, subscribes, and receives nothing - indistinguishable from a
    // scale with an empty ring, so the UI must not let you reach that state.
    withBluetooth(true);
    renderPage(<Settings />, "/settings");

    expect(await screen.findByPlaceholderText(/Consent code/i)).toBeInTheDocument();
    expect(
        screen.queryByRole("button", { name: /^Read scale$/i }),
    ).not.toBeInTheDocument();
});


it("offers the drain once the code is saved", async () => {
    withBluetooth(true);
    const user = userEvent.setup();
    renderPage(<Settings />, "/settings");

    await user.type(await screen.findByPlaceholderText(/Consent code/i), "1234");
    await user.click(within(document.getElementById("scale")!).getByRole("button", { name: /Save/i }));

    const button = await screen.findByRole("button", { name: /^Read scale$/i });
    expect(button).toBeEnabled();
    expect(screen.getByText(/Paired to P01/i)).toBeInTheDocument();
});


it("remembers the credentials across a remount", async () => {
    withBluetooth(true);
    localStorage.setItem(
        "helf.scale.credentials",
        JSON.stringify({ consentCode: 4321 }),
    );
    renderPage(<Settings />, "/settings");

    await screen.findByRole("button", { name: /^Read scale$/i });
    expect(screen.getByText(/Paired to P01/i)).toBeInTheDocument();
});


it("reports a drain that was entirely replay as already held", async () => {
    // The safety net, not the usual path: the scale marks a reading delivered
    // and does not send it twice, so `skipped` is normally 0. When it is not,
    // the count has to be said out loud.
    withBluetooth(true);
    vi.spyOn(scale, "drainScale").mockResolvedValue({
        readings: [
            {
                timestamp: "2026-08-20T07:31:12",
                date: "2026-08-20",
                weight: 188.4,
                body_fat_pct: 18.5,
            },
        ],
        weightPackets: 1,
        bodyCompositionPackets: 1,
    });
    api.syncScale.mockResolvedValue({
        data: { readings_received: 1, imported: 0, skipped: 1 },
    } as never);
    localStorage.setItem(
        "helf.scale.credentials",
        JSON.stringify({ consentCode: 1234 }),
    );

    const user = userEvent.setup();
    renderPage(<Settings />, "/settings");

    await user.click(await screen.findByRole("button", { name: /^Read scale$/i }));

    await waitFor(() =>
        expect(screen.getByText(/0 new, 1 already held/)).toBeInTheDocument(),
    );
});


it("does not mention already-held readings when there are none", async () => {
    // `skipped` is 0 on almost every drain, and leading with it read as though
    // something had been dropped.
    withBluetooth(true);
    vi.spyOn(scale, "drainScale").mockResolvedValue({
        readings: [
            {
                timestamp: "2026-08-22T10:48:29",
                date: "2026-08-22",
                weight: 196.85,
                body_fat_pct: 25.5,
            },
        ],
        weightPackets: 1,
        bodyCompositionPackets: 1,
    });
    api.syncScale.mockResolvedValue({
        data: { readings_received: 1, imported: 1, skipped: 0 },
    } as never);
    localStorage.setItem(
        "helf.scale.credentials",
        JSON.stringify({ consentCode: 3960 }),
    );

    const user = userEvent.setup();
    renderPage(<Settings />, "/settings");

    await user.click(await screen.findByRole("button", { name: /^Read scale$/i }));

    await waitFor(() =>
        expect(screen.getByText(/1 new reading\./)).toBeInTheDocument(),
    );
    expect(screen.queryByText(/already held/i)).not.toBeInTheDocument();
});


it("says so plainly when the scale had nothing new", async () => {
    withBluetooth(true);
    vi.spyOn(scale, "drainScale").mockResolvedValue({ readings: [], weightPackets: 0, bodyCompositionPackets: 0 });
    localStorage.setItem(
        "helf.scale.credentials",
        JSON.stringify({ consentCode: 1234 }),
    );

    const user = userEvent.setup();
    renderPage(<Settings />, "/settings");

    await user.click(await screen.findByRole("button", { name: /^Read scale$/i }));

    await waitFor(() =>
        expect(screen.getByText(/nothing new/i)).toBeInTheDocument(),
    );
    // An empty ring is not a sync, so nothing should have been posted.
    expect(api.syncScale).not.toHaveBeenCalled();
});


it("offers the chooser as a second tap when the scale is asleep", async () => {
    // The quiet path cannot fall back to the chooser on its own: user
    // activation expires before it has finished failing. So the recovery is a
    // visibly different button, and tapping it is what supplies the gesture.
    withBluetooth(true);
    const drain = vi
        .spyOn(scale, "drainScale")
        .mockRejectedValueOnce(new scale.ScaleAsleepError("The scale is asleep."))
        .mockResolvedValueOnce({
            readings: [
                {
                    timestamp: "2026-08-22T10:48:29",
                    date: "2026-08-22",
                    weight: 196.85,
                    body_fat_pct: 25.5,
                },
            ],
            weightPackets: 1,
            bodyCompositionPackets: 1,
        });
    api.syncScale.mockResolvedValue({
        data: { readings_received: 1, imported: 1, skipped: 0 },
    } as never);
    localStorage.setItem(
        "helf.scale.credentials",
        JSON.stringify({ consentCode: 3960 }),
    );

    const user = userEvent.setup();
    renderPage(<Settings />, "/settings");

    await user.click(await screen.findByRole("button", { name: /^Read scale$/i }));

    // First tap goes the quiet way, and the failure is not shouted about — an
    // asleep scale is the normal case, not an error.
    const wake = await screen.findByRole("button", { name: /^Wake scale$/i });
    expect(drain.mock.calls[0][1]).toMatchObject({ pick: false });

    await user.click(wake);

    await waitFor(() =>
        expect(screen.getByText(/1 new reading\./)).toBeInTheDocument(),
    );
    // Second tap must raise the chooser, or nothing wakes.
    expect(drain.mock.calls[1][1]).toMatchObject({ pick: true });
});


it("surfaces a rejected consent code rather than failing silently", async () => {
    withBluetooth(true);
    vi.spyOn(scale, "drainScale").mockRejectedValue(
        new scale.ScaleError("The scale refused the consent code for slot 1."),
    );
    localStorage.setItem(
        "helf.scale.credentials",
        JSON.stringify({ consentCode: 9999 }),
    );

    const user = userEvent.setup();
    renderPage(<Settings />, "/settings");

    await user.click(await screen.findByRole("button", { name: /^Read scale$/i }));

    await waitFor(() =>
        expect(screen.getByText(/refused the consent code/i)).toBeInTheDocument(),
    );
});


it("leaves the readings on the scale when Helf is unreachable", async () => {
    // The scale forgets a reading once it has handed it over, so a drain whose
    // POST cannot land loses it. With Tailscale down the page still loads from
    // the service worker; the check has to come before the scale is asked.
    withBluetooth(true);
    vi.spyOn(systemApi, "health").mockRejectedValue(new Error("Network Error"));
    vi.spyOn(scale, "drainScale").mockImplementation(async (_c, opts) => {
        await opts?.reachable?.();
        throw new Error("drained anyway");
    });
    localStorage.setItem(
        "helf.scale.credentials",
        JSON.stringify({ consentCode: 1234 }),
    );

    const user = userEvent.setup();
    renderPage(<Settings />, "/settings");

    await user.click(await screen.findByRole("button", { name: /^Read scale$/i }));

    await waitFor(() =>
        expect(screen.getByText(/Helf is unreachable/i)).toBeInTheDocument(),
    );
    expect(api.syncScale).not.toHaveBeenCalled();
});


it("warns when a drain came back weight-only", async () => {
    // The BF720 answers, the weight is right, and body fat / muscle / water
    // are silently absent — it will not compute bioimpedance without a real
    // user profile. Four empty columns do not explain that; this does.
    withBluetooth(true);
    vi.spyOn(scale, "drainScale").mockResolvedValue({
        readings: [
            { timestamp: "2026-08-20T12:30:00", date: "2026-08-20", weight: 198.1 },
        ],
        weightPackets: 1,
        bodyCompositionPackets: 0,
    });
    api.syncScale.mockResolvedValue({
        data: { readings_received: 1, imported: 1, skipped: 0 },
    } as never);
    localStorage.setItem(
        "helf.scale.credentials",
        JSON.stringify({ consentCode: 4080 }),
    );

    const user = userEvent.setup();
    renderPage(<Settings />, "/settings");
    await user.click(await screen.findByRole("button", { name: /^Read scale$/i }));

    await waitFor(() =>
        expect(screen.getByText(/sent no bioimpedance/i)).toBeInTheDocument(),
    );
});


it("stays quiet when body composition did arrive", async () => {
    withBluetooth(true);
    vi.spyOn(scale, "drainScale").mockResolvedValue({
        readings: [
            {
                timestamp: "2026-08-20T12:30:00",
                date: "2026-08-20",
                weight: 198.1,
                body_fat_pct: 23.7,
            },
        ],
        weightPackets: 1,
        bodyCompositionPackets: 1,
    });
    api.syncScale.mockResolvedValue({
        data: { readings_received: 1, imported: 1, skipped: 0 },
    } as never);
    localStorage.setItem(
        "helf.scale.credentials",
        JSON.stringify({ consentCode: 4080 }),
    );

    const user = userEvent.setup();
    renderPage(<Settings />, "/settings");
    await user.click(await screen.findByRole("button", { name: /^Read scale$/i }));

    await waitFor(() => expect(api.syncScale).toHaveBeenCalled());
    expect(screen.queryByText(/sent no bioimpedance/i)).not.toBeInTheDocument();
});

