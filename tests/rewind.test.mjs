/**
 * [INPUT]: History filter choices and fixed view times in the dataset's time zone.
 * [OUTPUT]: Regression coverage for filter transitions and grouping across midnight and DST.
 * [POS]: Unit tests for the reading history panel.
 * [PROTOCOL]: Update this header when making changes.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { nextFilter, timelineLabels } from "../src/rewind.mjs";

test("Opened and content filters are peers in history", () => {
  assert.deepEqual(nextFilter("history", "quotes", "opened"), {
    collection: "opened",
    filter: "all",
  });
  assert.deepEqual(nextFilter("opened", "all", "images"), {
    collection: "history",
    filter: "images",
  });
  assert.deepEqual(nextFilter("opened", "all", "all"), {
    collection: "history",
    filter: "all",
  });
  assert.deepEqual(nextFilter("bookmarks", "today", "images"), {
    collection: "bookmarks",
    filter: "images",
  });
});

test("time filters apply to Opened in either order and clear independently", () => {
  for (const filter of ["today", "yesterday", "last2h"]) {
    const expected = { collection: "opened", filter };
    assert.deepEqual(nextFilter("history", filter, "opened"), expected);
    assert.deepEqual(nextFilter("opened", "all", filter), expected);
    assert.deepEqual(nextFilter("opened", filter, "all"), {
      collection: "opened",
      filter: "all",
    });
  }
});

test("splits sessions after ten minutes and at local midnight, including short days", () => {
  const latest = Date.parse("2026-03-09T04:02:00Z");
  const { startsSession, sessionLabel } = timelineLabels(
    "en",
    "America/New_York",
    (key) => key,
    latest,
  );
  const earlier = latest - 60 * 60_000;
  assert.equal(startsSession(null, latest), true);
  assert.equal(startsSession(earlier, earlier - 600_000), false);
  assert.equal(startsSession(earlier, earlier - 600_001), true);
  assert.equal(startsSession(latest, latest - 180_000), true);
  assert.match(sessionLabel(latest), /^today /);
  assert.match(sessionLabel(latest - 180_000), /^yesterday /);
  assert.doesNotMatch(sessionLabel(latest - 24 * 60 * 60_000), /^yesterday /);
});
