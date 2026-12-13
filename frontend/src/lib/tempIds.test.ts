import { expect, it } from "vitest";
import { currentId, newTempId, realId, rowKey, tempIdSaved, UnsavedRowError } from "./tempIds";

it("gives each new row its own negative id", () => {
    const ids = [newTempId(), newTempId(), newTempId()];
    expect(new Set(ids).size).toBe(3);
    expect(ids.every((id) => id < 0)).toBe(true);
});

it("answers with the real id once it is known, and refuses before", () => {
    const temp = newTempId();
    expect(currentId(temp)).toBe(temp);
    expect(() => realId(temp)).toThrow(UnsavedRowError);

    tempIdSaved(temp, 501);
    expect(realId(temp)).toBe(501);
    expect(realId(501)).toBe(501);
    // The row keeps its key, so React does not remount it.
    expect(rowKey(501)).toBe(rowKey(temp));
});

it("leaves ordinary ids alone", () => {
    expect(realId(7)).toBe(7);
    expect(rowKey(7)).toBe(7);
});
