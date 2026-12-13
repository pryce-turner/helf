import { useSyncExternalStore } from "react";

/**
 * The last write that failed after the screen had already moved on.
 *
 * Writes show at once and forms close without waiting, so a failure has no
 * form left to appear in. A mutation opts in with `meta: { failure: "..." }`;
 * one that still has its own error on screen does not.
 */
export interface SaveFailure {
    message: string;
    retry: () => void;
}

let current: SaveFailure | null = null;
const listeners = new Set<() => void>();

export const setSaveFailure = (failure: SaveFailure | null): void => {
    current = failure;
    listeners.forEach((notify) => notify());
};

const subscribe = (notify: () => void) => {
    listeners.add(notify);
    return () => listeners.delete(notify);
};

export const useSaveFailure = () => useSyncExternalStore(subscribe, () => current);
