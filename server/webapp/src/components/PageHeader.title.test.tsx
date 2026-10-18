/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, test } from "vitest";

import { PageHeader } from "./PageHeader";

afterEach(cleanup);

test.each([
  ["/overview", "Overview", "overview", "Overview · Worthnook"],
  ["/insights", "Overview", "overview", "Insights · Overview · Worthnook"],
  ["/bills", "Overview", "overview", "Bills and payees · Overview · Worthnook"],
  ["/rules", "Rules", undefined, "Rules · Worthnook"],
  ["/settings", "Settings", undefined, "Settings · Worthnook"],
] as const)("%s names the document %s", (path, title, workflow, expected) => {
  render(
    <MemoryRouter initialEntries={[path]}>
      <PageHeader title={title} workflow={workflow} />
    </MemoryRouter>,
  );
  expect(document.title).toBe(expected);
});
