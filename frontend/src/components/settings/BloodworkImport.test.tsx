import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { renderPage } from "@/test/renderPage";
import BloodworkImport from "./BloodworkImport";
import { bloodworkApi } from "@/lib/api";

vi.mock("@/lib/api", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/api")>();
    return { ...actual, bloodworkApi: { list: vi.fn(), importFile: vi.fn() } };
});
const api = vi.mocked(bloodworkApi);

const result = (overrides = {}) => ({
    files_found: 2, files_imported: 2, files_already_held: 0, results_written: 5,
    duplicates: 0, tests: ["2026-01-10", "2026-02-10"], new_markers: ["ApoB"],
    conflicts: [], errors: [], ...overrides,
});

beforeEach(() => {
    vi.clearAllMocks();
    api.list.mockResolvedValue({
        data: [
            { date: "2026-02-10", results: [
                { metric: "apob_mg_dl", marker: "ApoB", value: 95, text_value: null, unit: "mg/dL",
                  ref_low: 0, ref_high: 90, reference_range: "0 - 90", status: "outOfRange" },
            ] },
            { date: "2026-01-10", results: [] },
        ],
    } as never);
});

const upload = (name = "export.zip") => {
    const file = new File(["PK"], name, { type: "application/zip" });
    fireEvent.change(screen.getByLabelText("Bloodwork export"), { target: { files: [file] } });
    return file;
};

it("uploads the file and says what landed", async () => {
    api.importFile.mockResolvedValue({ data: result() } as never);
    renderPage(<BloodworkImport />, "/settings");
    const file = upload();
    expect(await screen.findByText(/imported 5 results from 2 files · 1 new marker/)).toBeInTheDocument();
    expect(api.importFile).toHaveBeenCalledWith(file);
});

it("says plainly when an upload held nothing new", async () => {
    api.importFile.mockResolvedValue({
        data: result({ files_imported: 0, files_already_held: 2, results_written: 0, new_markers: [] }),
    } as never);
    renderPage(<BloodworkImport />, "/settings");
    upload();
    expect(await screen.findByText(/nothing new · 2 files already held/)).toBeInTheDocument();
});

it("shows a conflict without overwriting, and the held tests", async () => {
    api.importFile.mockResolvedValue({
        data: result({ conflicts: [{ date: "2026-01-10", marker: "ApoB", held: 100, uploaded: 101 }] }),
    } as never);
    renderPage(<BloodworkImport />, "/settings");
    expect(await screen.findByText(/2 tests on file, Jan 10, 2026 to Feb 10, 2026 · 1 marker/)).toBeInTheDocument();
    upload();
    expect(await screen.findByText(/ApoB on Jan 10, 2026: kept 100, the upload says 101/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/Out of range on Feb 10, 2026/)).toBeInTheDocument());
});
