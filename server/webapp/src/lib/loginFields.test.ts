import { expect, test } from "vitest";

import { confirmationError, passwordError } from "./loginFields";

test("a password needs 8 characters and the same text twice", () => {
  expect(passwordError("1234567")).toBe("Use at least 8 characters.");
  expect(passwordError("12345678")).toBeUndefined();
  expect(confirmationError("12345678", "12345679")).toBe("Passwords do not match.");
  expect(confirmationError("12345678", "12345678")).toBeUndefined();
});
