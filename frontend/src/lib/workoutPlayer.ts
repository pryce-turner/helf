/**
 * The day player's schedule, pure.
 *
 * A run is one get-ready, then per tile: its work reps with per-rep rests
 * between them (never after the last rep — the rest-after divider handles
 * that boundary), a manual wait for an untimed tile, and the rest-after
 * divider between tiles (never after the last one, plan 0018). Building it
 * as a list — rather than computing the phase from elapsed time — is what
 * keeps the hook's state machine trivial: it only ever asks "what is next".
 *
 * A one-sided tile (plan 0034) runs its reps on one side, a switch-sides
 * pause, then the same reps on the other: one set, both sides.
 */

export interface PlayerTile {
    doc_id: number;
    exercise: string;
    reps: number | null;
    work_seconds: number | null;
    rest_seconds: number | null;
    rest_after_seconds: number | null;
    /** One-sided: the timed reps run once per side (plan 0034). */
    each_side?: boolean;
}

export type PhaseKind =
    | "getReady"
    | "work"
    | "rest"
    | "switchSides"
    | "restAfter"
    | "manual";

export interface PlayerPhase {
    kind: PhaseKind;
    /** Index into the snapshot's tile list. */
    tileIndex: number;
    /** 1-based rep for work/rest phases; 0 elsewhere. */
    rep: number;
    /** The tile's rep count: 1 for a manual wait or an uncounted timed bout. */
    repsTotal: number;
    /** 0 for the manual wait, which has no duration of its own. */
    durationMs: number;
    /** Which side, for a one-sided tile's work, rest and switch phases.
     *  Absent for every other tile. */
    side?: 1 | 2;
}

/** The lead-in before the first work of a run: once, never between tiles. */
export const GET_READY_MS = 5000;

/** The pause to change sides in a one-sided set. Not a rest anyone set, so
 *  it is never recorded as one. */
export const SWITCH_SIDES_MS = 5000;

export function buildPlayerPhases(tiles: PlayerTile[]): PlayerPhase[] {
    const phases: PlayerPhase[] = [
        { kind: "getReady", tileIndex: 0, rep: 0, repsTotal: 0, durationMs: GET_READY_MS },
    ];

    tiles.forEach((tile, tileIndex) => {
        if (tile.work_seconds == null) {
            // Untimed: the player must not invent a duration, so it waits
            // for the manual Complete set action.
            phases.push({ kind: "manual", tileIndex, rep: 1, repsTotal: 1, durationMs: 0 });
        } else {
            const reps = tile.reps ?? 1;
            const sides: (1 | 2 | undefined)[] = tile.each_side ? [1, 2] : [undefined];
            for (const side of sides) {
                const onSide = side ? { side } : {};
                if (side === 2) {
                    phases.push({
                        kind: "switchSides",
                        tileIndex,
                        rep: 0,
                        repsTotal: reps,
                        durationMs: SWITCH_SIDES_MS,
                        side,
                    });
                }
                for (let rep = 1; rep <= reps; rep++) {
                    phases.push({
                        kind: "work",
                        tileIndex,
                        rep,
                        repsTotal: reps,
                        durationMs: tile.work_seconds * 1000,
                        ...onSide,
                    });
                    // Per-rep rest follows each work rep except the last on
                    // a side — there the rest-after (or the switch) follows.
                    if (rep < reps && (tile.rest_seconds ?? 0) > 0) {
                        phases.push({
                            kind: "rest",
                            tileIndex,
                            rep,
                            repsTotal: reps,
                            durationMs: (tile.rest_seconds ?? 0) * 1000,
                            ...onSide,
                        });
                    }
                }
            }
        }

        // Rest after the final tile is not played; a zero rest-after is no
        // rest, just absent.
        if (tileIndex < tiles.length - 1 && (tile.rest_after_seconds ?? 0) > 0) {
            phases.push({
                kind: "restAfter",
                tileIndex,
                rep: 0,
                repsTotal: 0,
                durationMs: (tile.rest_after_seconds ?? 0) * 1000,
            });
        }
    });

    return phases;
}


