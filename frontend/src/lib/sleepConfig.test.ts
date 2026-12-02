import { describe, expect, it } from "vitest";
import { FakeWatch } from "./fakeWatch";
import { FtsClient, crc32 } from "./fts";
import { FtsConfigWriter } from "./ftsInstall";
import { pushSleepConfig } from "./sleepConfig";
import type { ConnectOptions, WatchSession } from "./unaSync";

const CONFIG =
    '{"v":1,"alarm":{"enabled":true,"time":"06:45","days":[1,2,3,4,5],"windowMin":30,"hrRiseBpm":5,"buzzer":false},"raw":false}\n';
const status = {
    config: CONFIG,
    crc32: crc32(new TextEncoder().encode(CONFIG)),
    watch_path: "/Apps/SleepLog/alarm.json",
};

function connector(watch: FakeWatch, version = 5) {
    const opened: ConnectOptions[] = [];
    let open = 0;
    const connect = async (options: ConnectOptions): Promise<WatchSession> => {
        opened.push(options);
        open++;
        const t = watch.transport();
        return {
            client: options.configFolder ? new FtsConfigWriter(t, options.configFolder) : new FtsClient(t),
            version,
            maxWritePayload: 200,
            disconnect: () => void open--,
        };
    };
    return { connect, opened, isOpen: () => open > 0 };
}

describe("pushSleepConfig", () => {
    it("writes alarm.json, verifies it, reports the CRC, and lets go of the watch", async () => {
        const watch = new FakeWatch().add("/Apps/SleepLog/SleepLog.uapp", { data: new Uint8Array(8) });
        const c = connector(watch);
        const reported: number[] = [];
        const crc = await pushSleepConfig(status, { connect: c.connect, markPushed: async (n) => reported.push(n) });
        expect(crc).toBe(status.crc32);
        expect(reported).toEqual([status.crc32]);
        expect(c.opened).toEqual([{ configFolder: "SleepLog" }]);
        expect(new TextDecoder().decode(watch.files.get("/Apps/SleepLog/alarm.json")!.data)).toBe(CONFIG);
        expect(c.isOpen()).toBe(false);
    });

    it("never connects for bytes that do not match Helf's CRC, or another path", async () => {
        const c = connector(new FakeWatch());
        const markPushed = async () => {};
        await expect(pushSleepConfig({ ...status, crc32: 1 }, { connect: c.connect, markPushed })).rejects.toThrow(
            /changed on the way/,
        );
        await expect(
            pushSleepConfig({ ...status, watch_path: "/Apps/SleepLog/SleepLog.uapp" }, { connect: c.connect, markPushed }),
        ).rejects.toThrow(/writes only/);
        expect(c.opened).toHaveLength(0);
    });

    it("does not report a write it could not verify, and still disconnects", async () => {
        const c = connector(new FakeWatch(), 4);
        const reported: number[] = [];
        await expect(
            pushSleepConfig(status, { connect: c.connect, markPushed: async (n) => reported.push(n) }),
        ).rejects.toThrow(/FTS version 4/);
        expect(reported).toEqual([]);
        expect(c.isOpen()).toBe(false);
    });
});
