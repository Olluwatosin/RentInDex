// The scrape must fail when it collects nothing.
//
// On 26 December 2026 every request from GitHub's runners got HTTP 403, and the
// job still went green with zero rows, so the failure alert never fired. These
// pin the rule that closed that gap: zero parsed is a failed run.

import { test } from "node:test";
import assert from "node:assert/strict";

import { requireListings } from "../scripts/scrapers/run-env.mjs";

test("a run that parsed nothing is a failure, even though nothing threw", () => {
  assert.throws(() => requireListings({ parsed: 0, sent: 0 }, "jiji"), /jiji: parsed 0/);
});

test("a missing or malformed summary is a failure, not a pass", () => {
  assert.throws(() => requireListings(undefined, "npc"));
  assert.throws(() => requireListings({}, "npc"));
  assert.throws(() => requireListings({ parsed: NaN }, "npc"));
});

test("a run that parsed listings passes its summary through unchanged", () => {
  const summary = { parsed: 889, sent: 889 };
  assert.equal(requireListings(summary, "propertypro"), summary);
});

test("sending zero is fine when listings were parsed — they were all duplicates", () => {
  assert.doesNotThrow(() => requireListings({ parsed: 24, sent: 0 }, "jiji"));
});
