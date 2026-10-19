import { describe, expect, test } from "vitest";

import { ApiError, formErrors, validationIssues } from "./api";

function refused(issues: unknown[]): ApiError {
  return new ApiError("Invalid request: name: Too big: expected string to have <=200 characters", 400, {
    code: "validation_failed",
    error: "Invalid request: name: Too big: expected string to have <=200 characters",
    issues,
  });
}

describe("a refused write in plain words", () => {
  test("validator wording becomes a sentence with the limit", () => {
    expect(validationIssues(refused([
      { path: "name", message: "Too big: expected string to have <=200 characters" },
      { path: "payeeName", message: "Too small: expected string to have >=1 characters" },
      { path: "openingBalanceCents", message: "Too big: expected number to be <=9007199254740991" },
      { path: "kind", message: "Invalid option: expected one of \"checking\"|\"savings\"" },
      { path: "date", message: "This date does not exist." },
    ]))).toEqual([
      { path: "name", message: "Use 200 characters or fewer." },
      { path: "payeeName", message: "Enter a value." },
      { path: "openingBalanceCents", message: "This number is too large." },
      { path: "kind", message: "This value is not valid." },
      { path: "date", message: "This date does not exist." },
    ]);
  });

  test("a plain rule the server wrote is kept, and a date limit is named as a date", () => {
    expect(validationIssues(refused([
      { path: "date", message: "must be on or before 2027-10-21" },
      { path: "date", message: "must be on or after 1900-01-01" },
      { path: "statementDay", message: "must be at most 31" },
    ])).map((issue) => issue.message)).toEqual([
      "Use a date on or before 21 Oct 2027.",
      "Use a date on or after 1 Jan 1900.",
      "Must be at most 31.",
    ]);
  });

  test("other errors have no field issues", () => {
    expect(validationIssues(new ApiError("Conflict", 409, { code: "source_identity_conflict" }))).toEqual([]);
    expect(validationIssues(new Error("boom"))).toEqual([]);
  });

  test("a form places each issue on its field and never shows the raw text", () => {
    const fields = { name: "name", openingBalanceCents: "balance" } as const;
    expect(formErrors(refused([{ path: "name", message: "Too big: expected string to have <=200 characters" }]), fields, "Could not save."))
      .toEqual({ fields: { name: "Use 200 characters or fewer." }, form: null });
    const unplaced = formErrors(refused([{ path: "", message: "Unrecognized key: \"extra\"" }]), fields, "Could not save.");
    expect(unplaced.fields).toEqual({});
    expect(unplaced.form).toBe("Some values are not valid. Check them and try again.");
    expect(formErrors(refused([]), fields, "Could not save.").form).not.toContain("Invalid request");
    expect(formErrors(new ApiError("Offline. Nothing was saved.", 0), fields, "Could not save."))
      .toEqual({ fields: {}, form: "Offline. Nothing was saved." });
  });
});
