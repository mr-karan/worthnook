import assert from 'node:assert/strict';
import { test } from 'node:test';
import { oklchToP3 } from './export-design-tokens.ts';

// Expected values come from an independent calculation, so the test does not reuse the code under test.
test('white converts to Display P3 white', () => {
  for (const component of oklchToP3(1, 0, 0)) assert.ok(Math.abs(component - 1) < 0.000001);
});

test('interaction teal converts to Display P3', () => {
  const actual = oklchToP3(0.44, 0.082, 197);
  const expected = [0.12610773, 0.36972754, 0.38044405];
  actual.forEach((component, index) => assert.ok(Math.abs(component - expected[index]) < 0.002, `component ${index}: ${component}`));
});
