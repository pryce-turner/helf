import { useState } from "react";
import { format, parseISO } from "date-fns";
import { Check, Pencil, Pill, Plus, Trash2, X } from "lucide-react";
import SupplementEditor from "@/components/SupplementEditor";
import Navigation from "@/components/Navigation";
import NutritionSectionTabs from "@/components/NutritionSectionTabs";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
    useDeleteFoodLog,
    useFoodSearch,
    useLogFood,
    useSupplementCatalog,
    useSupplementLog,
} from "@/hooks/useFood";
import {
    useCreateStack,
    useDeleteStack,
    useLogStack,
    useStacks,
    useUpdateStack,
} from "@/hooks/useStacks";
import type { Food } from "@/types/food";
import type { Stack, StackItem, StackItemCreate } from "@/types/stack";

/** A row being edited: either an existing catalog entry or a new one. */
interface DraftItem {
    key: string;
    food_id?: number;
    name: string;
    serving_desc: string;
    servings: string;
}

const draftFrom = (item: StackItem): DraftItem => ({
    key: `existing-${item.doc_id}`,
    food_id: item.food_id,
    name: item.name,
    serving_desc: item.serving_desc ?? "",
    servings: String(item.servings),
});

const blankDraft = (): DraftItem => ({
    key: `new-${Math.random().toString(36).slice(2)}`,
    name: "",
    serving_desc: "",
    servings: "1",
});

const toPayload = (drafts: DraftItem[]): StackItemCreate[] =>
    drafts
        .filter((d) => d.name.trim() !== "")
        .map((d) => ({
            // An existing food is referenced by id so its catalog entry is
            // reused; a new one is created by name. `kind` is always
            // "supplement" here — the food page owns meals.
            ...(d.food_id != null
                ? { food_id: d.food_id }
                : {
                      food: {
                          name: d.name.trim(),
                          kind: "supplement" as const,
                          serving_desc: d.serving_desc.trim() || null,
                      },
                  }),
            servings: Number(d.servings) || 1,
        }));

/**
 * Typeahead over the supplement catalog only.
 *
 * Picking an existing entry matters more than it looks: it's what keeps one
 * bottle of omega from becoming "Omega 3", "Omega-3" and "omega3" across three
 * stacks, each with its own adherence history.
 */
const ItemRow = ({
    draft,
    onChange,
    onRemove,
}: {
    draft: DraftItem;
    onChange: (next: DraftItem) => void;
    onRemove: () => void;
}) => {
    const [query, setQuery] = useState("");
    const { data: matches } = useFoodSearch(query, "supplement");

    return (
        <div className="stack-edit-row">
            <div style={{ flex: "1 1 200px", minWidth: 0 }}>
                <Input
                    value={draft.name}
                    placeholder="Supplement name"
                    onChange={(e) => {
                        setQuery(e.target.value);
                        onChange({ ...draft, name: e.target.value, food_id: undefined });
                    }}
                    autoComplete="off"
                />
                {draft.food_id == null && matches && matches.length > 0 && (
                    <div className="food-suggestions" data-testid="food-suggestions">
                        {matches.slice(0, 5).map((food) => (
                            <button
                                key={food.doc_id}
                                type="button"
                                className="food-suggestion"
                                onClick={() => {
                                    setQuery("");
                                    onChange({
                                        ...draft,
                                        food_id: food.doc_id,
                                        name: food.name,
                                        serving_desc: food.serving_desc ?? "",
                                    });
                                }}
                            >
                                <span>{food.name}</span>
                                <span style={{ color: "var(--text-muted)" }}>
                                    {food.serving_desc ?? "—"}
                                </span>
                            </button>
                        ))}
                    </div>
                )}
            </div>

            <Input
                value={draft.serving_desc}
                placeholder="1 softgel, 1000mg"
                disabled={draft.food_id != null}
                onChange={(e) => onChange({ ...draft, serving_desc: e.target.value })}
                style={{ flex: "1 1 160px" }}
            />

            <Input
                type="number"
                inputMode="decimal"
                step="0.5"
                min="0.5"
                className="input--mono input--center"
                value={draft.servings}
                onChange={(e) => onChange({ ...draft, servings: e.target.value })}
                style={{ flex: "0 0 72px" }}
            />

            <button
                type="button"
                className="action-btn action-btn--danger"
                aria-label={`Remove ${draft.name || "item"}`}
                onClick={onRemove}
            >
                <X style={{ width: "16px", height: "16px" }} />
            </button>
        </div>
    );
};

const StackEditor = ({
    stack,
    onDone,
}: {
    stack: Stack | null;
    onDone: () => void;
}) => {
    const [confirmDelete, setConfirmDelete] = useState(false);
    const remove = useDeleteStack();
    const [name, setName] = useState(stack?.name ?? "");
    const [drafts, setDrafts] = useState<DraftItem[]>(
        stack ? stack.items.map(draftFrom) : [blankDraft()],
    );
    const create = useCreateStack();
    const update = useUpdateStack();
    const pending = create.isPending || update.isPending;
    const failed = (create.error ?? update.error) as
        | { response?: { data?: { detail?: string } } }
        | null;

    const submit = (event: React.FormEvent) => {
        event.preventDefault();
        if (!name.trim()) return;
        const items = toPayload(drafts);

        if (stack) {
            // `items` replaces the membership wholesale — that is the API's
            // contract, and it is what makes removing a row here actually
            // remove it.
            update.mutate(
                { id: stack.doc_id, changes: { name: name.trim(), items } },
                { onSuccess: onDone },
            );
        } else {
            create.mutate({ name: name.trim(), items }, { onSuccess: onDone });
        }
    };

    return (
        <Card className="animate-in section">
            <CardContent style={{ paddingTop: "var(--space-5)" }}>
                <form onSubmit={submit}>
                    <div className="form-field section">
                        <label className="form-label" htmlFor="stack-name">
                            Group name
                        </label>
                        <Input
                            id="stack-name"
                            value={name}
                            placeholder="Morning"
                            onChange={(e) => setName(e.target.value)}
                            autoComplete="off"
                            autoFocus
                        />
                    </div>

                    {/* The tile no longer has room for it. Derived from the
                        log, so it is true whether the tile was tapped or the
                        items were entered by hand. */}
                    {stack?.last_taken && (
                        <p className="form-hint" style={{ marginBottom: "var(--space-3)" }}>
                            Last taken {format(parseISO(stack.last_taken), "EEE d MMM")}
                        </p>
                    )}

                    <div className="stack-edit-header">
                        <span style={{ flex: "1 1 200px" }}>Supplement</span>
                        <span style={{ flex: "1 1 160px" }}>Serving</span>
                        <span style={{ flex: "0 0 72px", textAlign: "center" }}>×</span>
                        <span style={{ flex: "0 0 34px" }} />
                    </div>

                    {drafts.map((draft, index) => (
                        <ItemRow
                            key={draft.key}
                            draft={draft}
                            onChange={(next) =>
                                setDrafts(drafts.map((d, i) => (i === index ? next : d)))
                            }
                            onRemove={() =>
                                setDrafts(drafts.filter((_, i) => i !== index))
                            }
                        />
                    ))}

                    <Button
                        type="button"
                        variant="ghost"
                        className="section"
                        onClick={() => setDrafts([...drafts, blankDraft()])}
                    >
                        <Plus style={{ width: "16px", height: "16px", marginRight: "var(--space-2)" }} />
                        Add supplement
                    </Button>

                    <div className="flex flex-wrap items-center" style={{ gap: "var(--space-2)" }}>
                        <Button type="submit" disabled={!name.trim() || pending}>
                            {pending ? "Saving..." : stack ? "Save changes" : "Create group"}
                        </Button>
                        <Button type="button" variant="ghost" onClick={onDone}>
                            Cancel
                        </Button>
                        {stack && !confirmDelete && (
                            <Button
                                type="button"
                                variant="ghost"
                                aria-label={`Delete ${stack.name}`}
                                style={{ marginLeft: "auto" }}
                                onClick={() => setConfirmDelete(true)}
                            >
                                <Trash2 style={{ width: "16px", height: "16px" }} />
                                Delete group
                            </Button>
                        )}
                    </div>

                    {stack && confirmDelete && (
                        <div
                            className="flex items-center"
                            style={{ gap: "var(--space-2)", flexWrap: "wrap", marginTop: "var(--space-3)" }}
                        >
                            <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                                Delete “{stack.name}”? Past entries are kept.
                            </span>
                            <Button
                                type="button"
                                variant="destructive"
                                onClick={() => {
                                    remove.mutate(stack.doc_id);
                                    onDone();
                                }}
                            >
                                Delete
                            </Button>
                            <Button type="button" variant="ghost" onClick={() => setConfirmDelete(false)}>
                                Cancel
                            </Button>
                        </div>
                    )}

                    {failed && (
                        <p
                            style={{
                                fontSize: "12px",
                                color: "var(--error)",
                                marginTop: "var(--space-3)",
                            }}
                        >
                            {failed.response?.data?.detail ?? "Could not save that group."}
                        </p>
                    )}
                </form>
            </CardContent>
        </Card>
    );
};

/** The line under a tile's name: the dose of a one-item group, else how many items. */
const doseLine = (stack: Stack): string => {
    if (stack.items.length === 0) return "Nothing in this group yet";
    if (stack.items.length > 1) return `${stack.items.length} items`;
    const [only] = stack.items;
    return `${only.servings}${only.serving_desc ? ` × ${only.serving_desc}` : "×"}`;
};

/**
 * One group as a tile: a tap logs it (the same `POST /stacks/:id/log` as the
 * old "Log all" button, so a second tap writes a second set of entries, which
 * is how you take it twice; the undo is deleting the rows under Recent doses).
 * The pencil in the corner opens the editor for everything else. It is a
 * sibling of the log button rather than a child, since a button inside a
 * button is invalid HTML, and still stops propagation in case the tile gains
 * a click handler of its own.
 */
const StackTile = ({ stack, onEdit }: { stack: Stack; onEdit: () => void }) => {
    const log = useLogStack();
    const empty = stack.items.length === 0;

    return (
        <div className={`supp-tile ${stack.taken_today ? "supp-tile--taken" : ""}`}>
            <button
                type="button"
                className="supp-tile__log"
                aria-label={`${stack.taken_today ? "Log again" : "Log"} ${stack.name}`}
                onClick={() => log.mutate(stack.doc_id)}
                disabled={log.isPending || empty}
            >
                <span className="supp-tile__name">{stack.name}</span>
                <span className="supp-tile__dose">{doseLine(stack)}</span>
                <span className="supp-tile__state">
                    {log.isError ? (
                        <span style={{ color: "var(--error)" }}>Could not log that group</span>
                    ) : stack.taken_today ? (
                        <>
                            <Check style={{ width: "14px", height: "14px" }} />
                            Taken today
                        </>
                    ) : null}
                </span>
            </button>
            <button
                type="button"
                className="supp-tile__edit"
                aria-label={`Edit ${stack.name}`}
                onClick={(e) => {
                    e.stopPropagation();
                    onEdit();
                }}
            >
                <Pencil style={{ width: "14px", height: "14px" }} />
            </button>
        </div>
    );
};

/**
 * One catalog entry: a tap logs a single serving of it, the pencil edits it.
 *
 * The same shape as a group tile — the log button and the edit button are
 * siblings, not nested — and the same semantics: a second tap is a second
 * dose, and the undo is deleting the row under Recent doses. One serving,
 * because a catalog entry has no `servings` of its own; that belongs to a
 * group membership. A different amount is a group, or an edit of the logged
 * row's servings by hand.
 *
 * "Taken today" reads the recent log rather than asking the server, so it
 * counts a dose however it was logged — this row, a group, the food page.
 */
const CatalogRow = ({
    food,
    takenToday,
    onEdit,
}: {
    food: Food;
    takenToday: boolean;
    onEdit: () => void;
}) => {
    const log = useLogFood();

    const logOne = () => {
        // Local time, never `toISOString()` — see the food page's submit.
        const consumed_at = format(new Date(), "yyyy-MM-dd'T'HH:mm:ss");
        log.mutate({ entry: { food_id: food.doc_id, servings: 1, meal: null, consumed_at }, food });
    };

    return (
        <div className={`catalog-row catalog-row--loggable ${takenToday ? "catalog-row--taken" : ""}`}>
            <button
                type="button"
                className="catalog-row__log"
                aria-label={`${takenToday ? "Log again" : "Log"} ${food.name}`}
                onClick={logOne}
                disabled={log.isPending}
            >
                <div className="catalog-row__name">
                    {food.name}
                    {food.brand && (
                        <span style={{ color: "var(--text-muted)" }}>
                            {" "}· {food.brand}
                        </span>
                    )}
                </div>
                <div className="catalog-row__meta">
                    {food.serving_desc ?? "no serving described"}
                    {food.kcal_per_serving != null &&
                        ` · ${food.kcal_per_serving} kcal`}
                </div>
            </button>
            {log.isError ? (
                <span className="catalog-row__state" style={{ color: "var(--error)" }}>
                    Could not log
                </span>
            ) : takenToday ? (
                <span className="catalog-row__state" aria-label="Taken today">
                    <Check style={{ width: "14px", height: "14px" }} />
                </span>
            ) : null}
            <button
                type="button"
                className="action-btn"
                aria-label={`Edit ${food.name}`}
                onClick={(e) => {
                    e.stopPropagation();
                    onEdit();
                }}
            >
                <Pencil style={{ width: "16px", height: "16px" }} />
            </button>
        </div>
    );
};

/**
 * Every supplement, not just the ones in a group.
 *
 * The groups above log what you take together; a row here logs one thing on
 * its own, and its pencil fixes what a supplement is. They are separate
 * because `serving_desc` and macros belong to the catalog entry while
 * `servings` belongs to a membership — and because a supplement you have
 * stopped taking still needs to be reachable.
 */
const Catalog = () => {
    const [editing, setEditing] = useState<Food | null>(null);
    const { data: supplements } = useSupplementCatalog();
    const { data: recent } = useSupplementLog();

    if (!supplements || supplements.length === 0) return null;

    const today = format(new Date(), "yyyy-MM-dd");
    const takenToday = new Set(
        (recent ?? []).filter((e) => e.date === today).map((e) => e.food_id),
    );

    return (
        <>
            <div className="section-heading">All supplements</div>
            {editing && (
                <SupplementEditor food={editing} onDone={() => setEditing(null)} />
            )}
            <Card className="animate-in">
                <CardContent className="catalog-list" style={{ padding: "var(--space-2)" }}>
                    {supplements.map((food) => (
                        <CatalogRow
                            key={food.doc_id}
                            food={food}
                            takenToday={takenToday.has(food.doc_id)}
                            onEdit={() => setEditing(food)}
                        />
                    ))}
                </CardContent>
            </Card>
        </>
    );
};

/**
 * What was actually swallowed, newest first — the counterpart of the body
 * page's measurement log.
 *
 * Not scoped to a day. `taken_today` answers "did I take it this morning",
 * which is the question the groups above are for; this answers "what did I
 * take, and was that right", and the mistake it exists to catch is a dose
 * filed against the wrong date — invisible to any per-day view.
 *
 * Reads across every supplement, not just the ones in a group: a product
 * logged by hand and a product logged by tapping a group produce the same row,
 * which is the reason `food_log` carries no `stack_id`.
 */
const SupplementLog = () => {
    const { data: entries, isLoading } = useSupplementLog();
    const remove = useDeleteFoodLog();
    const [confirming, setConfirming] = useState<number | null>(null);

    if (isLoading || !entries?.length) return null;

    const cell: React.CSSProperties = {
        padding: "var(--space-2) var(--space-3)",
        borderBottom: "1px solid var(--border)",
        whiteSpace: "nowrap",
    };
    const head: React.CSSProperties = {
        ...cell,
        fontSize: "11px",
        color: "var(--text-muted)",
        textAlign: "left",
    };

    return (
        <>
            <div className="section-heading">Recent doses</div>
            <Card className="animate-in">
                <CardContent style={{ padding: "var(--space-2)" }}>
                    {/* Wide content scrolls inside its own box; the page must not. */}
                    <div style={{ overflowX: "auto" }}>
                        <table
                            style={{
                                width: "100%",
                                borderCollapse: "collapse",
                                fontSize: "13px",
                            }}
                        >
                            <thead>
                                <tr>
                                    <th style={head}>Taken</th>
                                    <th style={head}>Supplement</th>
                                    <th style={{ ...head, textAlign: "right" }}>Dose</th>
                                    <th style={head} aria-label="Actions" />
                                </tr>
                            </thead>
                            <tbody>
                                {entries.map((entry) => (
                                    <tr key={entry.doc_id}>
                                        <td
                                            style={{
                                                ...cell,
                                                fontFamily: "var(--font-mono, monospace)",
                                                color: "var(--text-secondary)",
                                            }}
                                        >
                                            {format(
                                                parseISO(entry.consumed_at),
                                                "yyyy-MM-dd HH:mm",
                                            )}
                                        </td>
                                        <td style={{ ...cell, whiteSpace: "normal" }}>
                                            {entry.name}
                                            {entry.brand && (
                                                <span style={{ color: "var(--text-muted)" }}>
                                                    {" "}· {entry.brand}
                                                </span>
                                            )}
                                            {/* A supplement with real calories still
                                                counts toward the day's intake even
                                                though it is not listed under a meal.
                                                Showing it here is the only place that
                                                is visible. */}
                                            {entry.kcal != null && entry.kcal > 0 && (
                                                <span style={{ color: "var(--text-muted)" }}>
                                                    {" "}· {Math.round(entry.kcal)} kcal
                                                </span>
                                            )}
                                        </td>
                                        <td
                                            style={{
                                                ...cell,
                                                textAlign: "right",
                                                fontFamily: "var(--font-mono, monospace)",
                                            }}
                                        >
                                            ×{entry.servings}
                                        </td>
                                        <td style={{ ...cell, textAlign: "right" }}>
                                            {/* Two taps, not a browser confirm(), for the
                                                same reason as the measurement log. */}
                                            {confirming === entry.doc_id ? (
                                                <span
                                                    style={{
                                                        display: "inline-flex",
                                                        gap: "var(--space-2)",
                                                    }}
                                                >
                                                    <Button
                                                        style={{
                                                            background: "var(--error)",
                                                            height: "28px",
                                                            padding: "0 10px",
                                                        }}
                                                        onClick={() => {
                                                            remove.mutate(entry.doc_id);
                                                            setConfirming(null);
                                                        }}
                                                    >
                                                        Delete
                                                    </Button>
                                                    <Button
                                                        variant="ghost"
                                                        style={{ height: "28px", padding: "0 10px" }}
                                                        onClick={() => setConfirming(null)}
                                                    >
                                                        Cancel
                                                    </Button>
                                                </span>
                                            ) : (
                                                <button
                                                    type="button"
                                                    className="action-btn action-btn--danger"
                                                    aria-label={`Delete ${entry.name} logged ${entry.consumed_at}`}
                                                    onClick={() => setConfirming(entry.doc_id)}
                                                >
                                                    <Trash2
                                                        style={{ width: "16px", height: "16px" }}
                                                    />
                                                </button>
                                            )}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </CardContent>
            </Card>
        </>
    );
};

const Supplements = () => {
    const [creating, setCreating] = useState(false);
    const [editingId, setEditingId] = useState<number | null>(null);
    const { data: stacks, isLoading } = useStacks();

    return (
        <>
            <Navigation />
            <div className="page">
                <div className="page__content">
                    <PageHeader title="Supplements" />

                    <NutritionSectionTabs />

                    {isLoading ? (
                        <div
                            className="text-center"
                            style={{ padding: "var(--space-16) 0" }}
                        >
                            <div className="loading-spinner inline-block" />
                        </div>
                    ) : (
                        <>
                            <div className="supp-grid section">
                                {(stacks ?? []).map((stack) =>
                                    editingId === stack.doc_id ? (
                                        <div key={stack.doc_id} className="supp-grid__wide">
                                            <StackEditor
                                                stack={stack}
                                                onDone={() => setEditingId(null)}
                                            />
                                        </div>
                                    ) : (
                                        <StackTile
                                            key={stack.doc_id}
                                            stack={stack}
                                            onEdit={() => {
                                                setCreating(false);
                                                setEditingId(stack.doc_id);
                                            }}
                                        />
                                    ),
                                )}

                                {creating ? (
                                    <div className="supp-grid__wide">
                                        <StackEditor
                                            stack={null}
                                            onDone={() => setCreating(false)}
                                        />
                                    </div>
                                ) : (
                                    <button
                                        type="button"
                                        className="supp-tile supp-tile--new"
                                        onClick={() => {
                                            setEditingId(null);
                                            setCreating(true);
                                        }}
                                    >
                                        <Plus style={{ width: "16px", height: "16px" }} />
                                        New group
                                    </button>
                                )}
                            </div>

                            <Catalog />

                            <SupplementLog />

                            {stacks && stacks.length === 0 && !creating && (
                                <div className="empty-state animate-in">
                                    <div className="empty-state__icon">
                                        <Pill style={{ width: "24px", height: "24px" }} />
                                    </div>
                                    <div className="empty-state__title">No groups yet</div>
                                    <p className="empty-state__text">
                                        A group is the things you take together — a
                                        morning stack, an evening one. Logging one writes
                                        an entry per item, and they show up in the log at
                                        the bottom of this page.
                                    </p>
                                </div>
                            )}
                        </>
                    )}
                </div>
            </div>
        </>
    );
};

export default Supplements;
