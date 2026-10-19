import { expect, test } from "vitest";

import { splitNoteTags } from "./noteTags";

test.each([
  ["Weekly shop #groceries", { notes: "Weekly shop", tagNames: ["groceries"] }],
  ["#Goa dinner #goa #team-offsite", { notes: "dinner", tagNames: ["Goa", "team-offsite"] }],
  ["invoice #123 paid", { notes: "invoice #123 paid", tagNames: [] }],
  ["email a#b stays", { notes: "email a#b stays", tagNames: [] }],
  ["  spaced  as typed  ", { notes: "  spaced  as typed  ", tagNames: [] }],
  ["#only", { notes: "", tagNames: ["only"] }],
])("splitNoteTags(%j)", (text, expected) => {
  expect(splitNoteTags(text)).toEqual(expected);
});
