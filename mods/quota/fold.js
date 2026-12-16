// Which of the sidebar's sections are folded down to their heading, saved as shared "sidebar.folds":
// { spaces?, inbox?, ports?, "side-chats"?: true }. shared.json can hold anything, so only `true` in a plain object is a
// fold. Never "sidebar.folded": that's the old rail or dots choice.
// Source of truth: shared/; copies are made by scripts/sync-shared.sh and checked in CI. Don't edit a copy.
const folds = (saved) => (saved !== null && typeof saved === "object" && !Array.isArray(saved) ? saved : {});

export const isFolded = (saved, id) => folds(saved)[id] === true;

// What to save to fold (or unfold) one section: a new object, with the others' folds kept.
export const withFold = (saved, id, folded) => ({
  ...Object.fromEntries(Object.entries(folds(saved)).filter(([k, v]) => v === true && k !== id)),
  ...(folded && { [id]: true }),
});
