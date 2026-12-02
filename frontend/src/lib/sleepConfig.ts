/**
 * Settings › Sleep onto the watch (plan 0031 §6).
 *
 * Helf renders the exact `alarm.json` bytes (`GET /api/watch/sleep/settings`);
 * this writes them to `/Apps/SleepLog/alarm.json` over a session that can
 * write that one file, checks the watch's own CRC, and tells Helf, so
 * Settings can say the watch has them. Sleep Log rereads the file within a
 * minute; nothing restarts.
 *
 * Orchestration over an injected `connect`, tested against `FakeWatch`.
 */

import { crc32 } from "./fts";
import { FtsConfigWriter, writeConfigFile } from "./ftsInstall";
import { type ConnectOptions, MIN_FTS_VERSION, type WatchSession } from "./unaSync";

export const SLEEP_LOG_FOLDER = "SleepLog";

export interface SleepConfigToPush {
    /** The file's text, exactly as the watch should hold it. */
    config: string;
    crc32: number;
    watch_path: string;
}

export interface PushDeps {
    connect: (options: ConnectOptions) => Promise<WatchSession>;
    /** Report the verified CRC back to Helf. */
    markPushed: (crc: number) => Promise<unknown>;
}

export async function pushSleepConfig(status: SleepConfigToPush, deps: PushDeps): Promise<number> {
    if (status.watch_path !== `/Apps/${SLEEP_LOG_FOLDER}/alarm.json`) {
        throw new Error(`Helf asked for ${status.watch_path}; this app writes only /Apps/${SLEEP_LOG_FOLDER}/alarm.json.`);
    }
    const bytes = new TextEncoder().encode(status.config);
    if (crc32(bytes) !== status.crc32) {
        throw new Error("The settings changed on the way from Helf. Save again.");
    }

    const session = await deps.connect({ configFolder: SLEEP_LOG_FOLDER });
    let crc: number;
    try {
        if (session.version < MIN_FTS_VERSION) {
            throw new Error(
                `The watch speaks FTS version ${session.version}; writing settings needs ${MIN_FTS_VERSION} (DIGEST, to verify). Update the watch firmware.`,
            );
        }
        if (!(session.client instanceof FtsConfigWriter)) {
            throw new Error("The connection cannot write settings.");
        }
        crc = await writeConfigFile(session.client, bytes, {
            write: { chunk: session.maxWritePayload ?? 128 },
        });
    } finally {
        session.disconnect();
    }
    await deps.markPushed(crc);
    return crc;
}
