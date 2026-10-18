import axe, { type AxeResults, type RunOptions } from "axe-core";
import { expect } from "vitest";

const renderedPageRules: RunOptions["rules"] = {
  // JSDOM does not perform layout or paint, so axe cannot measure rendered
  // colour contrast here. Token contrast is verified separately against the
  // actual light and dark palette values.
  "color-contrast": { enabled: false },
};

export async function expectNoSeriousAxeViolations(
  root: Element | Document = document,
): Promise<AxeResults> {
  const results = await axe.run(root, { rules: renderedPageRules });
  const violations = results.violations.filter(
    (violation) => violation.impact === "serious" || violation.impact === "critical",
  );

  expect(
    violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      nodes: violation.nodes.map((node) => ({ target: node.target, summary: node.failureSummary })),
    })),
  ).toEqual([]);

  return results;
}
