/**
 * Ids for rows the server has not answered for yet.
 *
 * A row added optimistically needs an id before it has a real one, and you can
 * tick, edit or delete it in that time. Those writes queue behind the create
 * (a shared mutation `scope` runs them in order), so by the time one is sent
 * the real id is known and `realId` supplies it.
 *
 * Temporary ids are negative, so they cannot meet a real one.
 */
const real = new Map<number, number>();
const temporary = new Map<number, number>();
let last = 0;

/** The create this row depends on failed, so there is nothing to write to.
 *  Its own failure is the one worth reporting. */
export class UnsavedRowError extends Error {
    constructor() {
        super("This row was never saved");
        this.name = "UnsavedRowError";
    }
}

export const newTempId = (): number => {
    last = Math.min(last - 1, -Date.now());
    return last;
};

/** Record the id the server gave a temporary row. */
export const tempIdSaved = (tempId: number, id: number): void => {
    real.set(tempId, id);
    temporary.set(id, tempId);
};

/** The id now, whichever kind it is. For matching rows on screen. */
export const currentId = (id: number): number => real.get(id) ?? id;

/** The id to send. Throws for a row that was never saved. */
export const realId = (id: number): number => {
    const known = currentId(id);
    if (known < 0) throw new UnsavedRowError();
    return known;
};

/** A React key that does not change when the real id arrives, so an edit form
 *  open on a new row is not remounted and emptied. */
export const rowKey = (id: number): number => temporary.get(id) ?? id;
