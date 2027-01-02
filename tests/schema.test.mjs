/**
 * [INPUT]: Real node:sqlite database executing src/schema.mjs migration, 4-step transaction, tombstone anti-resurrection, max_posts write-time trim, and recall queries.
 * [OUTPUT]: Schema, privacy and concurrency invariants for history and personal lists.
 * [POS]: Database contract test suite for bottega-x.
 * [PROTOCOL]: Update this header when making changes.
 */

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { LIBRARY_MIGRATION, openSteps, saveSteps, readArchive } from "../src/library.mjs";
import {
  buildClearAllTransactionSteps,
  buildExpandBodyTransactionSteps,
  PREVIEW_MIGRATION,
  buildInitMigrationSql,
  buildRecallQuery,
  REPOST_MIGRATION,
  buildWriteViewTransactionSteps,
  calendarDayUtcRange,
  classifyWriteStopReason,
} from "../src/schema.mjs";

function runSteps(db, steps) {
  db.exec("BEGIN IMMEDIATE");
  const results = [];
  let stoppedAt = null;
  try {
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const stmt = db.prepare(step.sql);
      if (step.readOnly) {
        const rows = stmt.all(...(step.params ?? []));
        results.push({ rows, changes: 0 });
      } else {
        const info = stmt.run(...(step.params ?? []));
        const changes = Number(info.changes ?? 0);
        results.push({ rows: [], changes });
        if (step.onZeroChanges === "stop" && changes === 0) {
          stoppedAt = i;
          break;
        }
      }
    }
    db.exec("COMMIT");
    return { results, stoppedAt };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

test("executes deferred-FK 4-step write, blocks stale post resurrection after re-view, and enforces max_posts on write", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(buildInitMigrationSql("America/New_York"));
  db.exec(REPOST_MIGRATION.sql);
  db.exec(PREVIEW_MIGRATION.sql);

  const post = {
    postId: "1900000000000000001",
    url: "https://x.com/alice/status/1900000000000000001",
    handle: "alice",
    authorName: "Alice",
    body: "Hello X world",
    quoteHandle: null,
    quoteBody: null,
    quoteUrl: null,
    isPartial: 0,
    postedAt: "2026-12-26T23:00:00.000Z",
  };

  // Device B deletes post -> tombstone recorded at delete_epoch = 1, delete_epoch becomes 2
  runSteps(
    db,
    buildWriteViewTransactionSteps({
      eventId: "ev-initial",
      post,
      seenAt: "2026-12-26T23:59:58.000Z",
      clearEpoch: 1,
      deleteEpoch: 1,
    }),
  );
  db.prepare("DELETE FROM x_history WHERE post_id = ?").run(post.postId);

  // Device B refreshes delete_epoch=2 and views the post again at 00:00:01
  const reView = runSteps(
    db,
    buildWriteViewTransactionSteps({
      eventId: "ev-review",
      post,
      seenAt: "2026-12-27T00:00:01.000Z",
      clearEpoch: 1,
      deleteEpoch: 2,
    }),
  );
  assert.equal(reView.stoppedAt, null);

  // Device A's delayed pre-delete write (deleteEpoch=1, seenAt yesterday) MUST be blocked!
  const stale = runSteps(
    db,
    buildWriteViewTransactionSteps({
      eventId: "ev-stale-a",
      post,
      seenAt: "2026-12-26T23:59:59.000Z",
      clearEpoch: 1,
      deleteEpoch: 1,
    }),
  );
  assert.equal(stale.stoppedAt, 1);
  assert.equal(
    classifyWriteStopReason(stale.results[0].rows[0], 1, 1, "2026-12-26T23:59:59.000Z"),
    "deleted_post",
  );
  const row = db.prepare("SELECT view_count, first_seen_at FROM x_history WHERE post_id = ?").get(post.postId);
  assert.equal(row.view_count, 1);
  assert.equal(row.first_seen_at, "2026-12-27T00:00:01.000Z");

  // Enforce max_posts = 2 strictly at write commit time
  db.prepare("UPDATE x_history_state SET max_posts = 2 WHERE id = 1").run();
  for (const idx of [2, 3]) {
    runSteps(
      db,
      buildWriteViewTransactionSteps({
        eventId: `ev-${idx}`,
        post: {
          ...post,
          postId: `190000000000000000${idx}`,
          url: `https://x.com/alice/status/190000000000000000${idx}`,
        },
        seenAt: `2026-12-27T00:01:0${idx}.000Z`,
        clearEpoch: 1,
        deleteEpoch: 2,
      }),
    );
  }
  const remaining = db.prepare("SELECT post_id FROM x_history ORDER BY post_id").all();
  assert.deepEqual(
    remaining.map((r) => r.post_id),
    ["1900000000000000002", "1900000000000000003"],
  );

  // Recall query finds matching keyword & escapes %
  const recall = buildRecallQuery({
    search: "Hello",
    filter: "all",
    timeZone: "America/New_York",
    nowMs: Date.parse("2026-12-27T01:00:00.000Z"),
  });
  const matched = db.prepare(recall.sql).all(...recall.params);
  assert.equal(matched.length, 2);

  // Clear all history bumps clear_epoch & pauses recording
  runSteps(db, buildClearAllTransactionSteps());
  const stateAfterClear = db.prepare("SELECT clear_epoch, paused FROM x_history_state WHERE id = 1").get();
  assert.equal(stateAfterClear.clear_epoch, 2);
  assert.equal(stateAfterClear.paused, 1);

  db.close();
});

test("adds repost context to an existing dataset without changing saved posts or views", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(buildInitMigrationSql("UTC"));
  db.exec(`
    INSERT INTO x_history (post_id, url, handle, body, first_seen_at, last_seen_at)
    VALUES ('1', 'https://x.com/a/status/1', 'a', 'Original', '2026-12-24', '2026-12-25');
    INSERT INTO x_views (event_id, post_id, seen_at) VALUES ('first', '1', '2026-12-24');
  `);
  db.exec(REPOST_MIGRATION.sql);
  db.exec(PREVIEW_MIGRATION.sql);
  const { sql, params } = buildRecallQuery({ search: "original" });
  const saved = db.prepare(sql).get(...params);
  assert.equal(saved.post_id, "1");
  assert.equal(saved.repost_context, null);
  assert.equal(saved.avatar, null);
  assert.equal(saved.media, null);
  assert.equal(db.prepare("SELECT post_id FROM x_views WHERE event_id = 'first'").get().post_id, "1");
  db.close();
});

test("searches both authors, matches mixed CJK spacing, and pages quoted posts in stable order", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(buildInitMigrationSql("UTC"));
  db.exec(REPOST_MIGRATION.sql);
  db.exec(PREVIEW_MIGRATION.sql);
  const now = "2026-12-27T02:00:00.000Z";
  for (const id of ["1", "2", "3"]) {
    const post = {
      postId: id,
      url: `https://x.com/alice/status/${id}`,
      handle: "alice",
      authorName: "Alice",
      body: "用 AI 写作 100%",
      repostContext: id === "1" ? "Sam reposted" : null,
      quoteHandle: id === "2" ? null : "bob_dev",
      quoteBody: id === "2" ? null : "Chart notes",
      quoteUrl: null,
      isPartial: 0,
      postedAt: "2026-12-26T18:00:00.000Z",
    };
    runSteps(db, buildWriteViewTransactionSteps({
      eventId: id, post, seenAt: now, clearEpoch: 1, deleteEpoch: 1,
    }));
  }
  const ids = (search, filter = "all", offset = 0, limit = 10) => {
    const { sql, params } = buildRecallQuery({
      search, filter, offset, limit, nowMs: Date.parse(now), timeZone: "America/New_York",
    });
    return db.prepare(sql).all(...params).map((row) => row.post_id);
  };
  assert.deepEqual(ids("", "quotes"), ["1", "3"]);
  assert.deepEqual(ids("Sam", "reposts"), ["1"]);
  assert.deepEqual(ids("@BOB_dev chart", "quotes", 1, 1), ["3"]);
  assert.deepEqual(ids("@alice 用AI写作 100%", "today"), ["1", "2", "3"]);
  assert.deepEqual(ids("@bob%dev"), []);
  assert.deepEqual(ids("Alice", "last2h"), []);
  assert.deepEqual(ids("", "yesterday"), []);
  db.close();
});

test("computes 23-hour spring-forward and 25-hour fall-back DST day bounds accurately", () => {
  // Spring forward in America/New_York: 2026-03-08 (23h)
  const spring = calendarDayUtcRange(Date.parse("2026-03-08T15:00:00.000Z"), "America/New_York", 0);
  assert.equal(Date.parse(spring.endUtc) - Date.parse(spring.startUtc), 23 * 3600 * 1000);

  // Fall back in America/New_York: 2026-11-01 (25h)
  const fall = calendarDayUtcRange(Date.parse("2026-11-01T15:00:00.000Z"), "America/New_York", 0);
  assert.equal(Date.parse(fall.endUtc) - Date.parse(fall.startUtc), 25 * 3600 * 1000);
});

test("filters the complete dataset by media and keeps previews tied to the saved post", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(buildInitMigrationSql());
  db.exec(REPOST_MIGRATION.sql);
  db.exec(PREVIEW_MIGRATION.sql);
  const seenAt = "2026-12-26T20:00:00Z";
  const guard = { clearEpoch: 1, deleteEpoch: 1 };
  const post = {
    handle: "sky", authorName: "Sky", body: "Full text", url: "https://x.com/sky/status/1",
    isPartial: 0, postedAt: seenAt, quoteHandle: null, quoteUrl: null, quoteBody: null,
  };
  const avatar = "data:image/webp;base64,AAAA";
  const video = { kind: "video", dataUrl: "data:image/webp;base64,BBBB", ref: "v".repeat(43) };
  const image = { kind: "image", dataUrl: "data:image/webp;base64,CCCC" };
  for (const [id, media] of [["1", [{...image, kind: "card"}]], ["2", [image]], ["3", []]]) {
    runSteps(db, buildWriteViewTransactionSteps({
      ...guard, eventId: id, post: { ...post, postId: id, media }, seenAt,
    }));
  }
  const late = { ...post, postId: "3", body: "Longer but incomplete…", isPartial: 1, avatar, media: [video, image] };
  const update = buildExpandBodyTransactionSteps({ ...guard, post: { ...late, avatar: null } });
  runSteps(db, update);
  const get = (filter, search = "", offset = 0) => {
    const { sql, params } = buildRecallQuery({ filter, search, limit: 1, offset });
    return db.prepare(sql).get(...params);
  };
  // An avatar can arrive while the poster only has a fallback.
  runSteps(db, buildExpandBodyTransactionSteps({
    ...guard, post: { ...late, media: [{ kind: video.kind, dataUrl: video.dataUrl }, image] },
  }));
  const saved = get("videos", "@sky");
  assert.equal(saved.post_id, "3");
  assert.equal(saved.body, "Full text");
  assert.equal(saved.view_count, 1);
  assert.equal(saved.avatar, avatar);
  assert.deepEqual(JSON.parse(saved.media), [
    { kind: "video", dataUrl: video.dataUrl + "#" + video.ref },
    image,
  ]);
  assert.equal(get("images").post_id, "2");
  assert.equal(get("images", "", 1).post_id, "3");
  assert.equal(get("videos", "unknown"), undefined);
  const quote = {
    ...post, postId: "3", quoteHandle: "river", quoteBody: "The original",
    quoteUrl: "https://x.com/river/status/12", repostContext: "Lake reposted",
  };
  runSteps(db, buildExpandBodyTransactionSteps({ ...guard, post: quote }));
  runSteps(db, buildExpandBodyTransactionSteps({
    ...guard, post: { ...late, quoteBody: "The…" },
  }));
  const quoted = get("quotes", "@river");
  assert.equal(quoted?.quote_body, "The original");
  assert.equal(quoted.quote_url, quote.quoteUrl);
  assert.equal(quoted.view_count, 1);
  assert.equal(get("reposts").repost_context, "Lake reposted");
  assert.equal(db.prepare("SELECT count(*) AS n FROM x_views WHERE post_id='3'").get().n, 1);
  runSteps(db, buildWriteViewTransactionSteps({
    ...guard, eventId: "later", post: { ...quote, quoteBody: "The…" }, seenAt,
  }));
  assert.equal(get("quotes").quote_body, "The original");
  const count = buildRecallQuery({ filter: "images", search: "@sky", countOnly: true, limit: 1 });
  assert.equal(db.prepare(count.sql).get(...count.params).total, 2);
  // A scroll can leave only the second image in view while its sharp preview loads.
  const first = { ...image, dataUrl: "data:image/webp;base64,DDDD", ref: "f".repeat(43) };
  const second = { ...image, ref: "s".repeat(43) };
  const placeholder = { kind: "image", dataUrl: null };
  runSteps(db, buildExpandBodyTransactionSteps({
    ...guard, post: { ...post, postId: "2", media: [placeholder, image] },
  }));
  assert.deepEqual(JSON.parse(get("images").media), [placeholder, image]);
  for (const media of [[first, image], [image], [second]]) {
    runSteps(db, buildExpandBodyTransactionSteps({
      ...guard, post: { ...post, postId: "2", media, avatar },
    }));
  }
  const grid = get("images");
  assert.equal(grid.view_count, 1);
  assert.equal(grid.avatar, avatar);
  assert.deepEqual(JSON.parse(grid.media), [first, second].map(({ dataUrl, ref }) => ({
    kind: "image", dataUrl: dataUrl + "#" + ref,
  })));
  db.exec("DELETE FROM x_history WHERE post_id = '3'");
  runSteps(db, update);
  assert.equal(db.prepare("SELECT * FROM x_previews WHERE post_id = '3'").get(), undefined);
  db.close();
});

test("an account filter cannot fall back to the shared home feed or infer an open", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(buildInitMigrationSql());
  db.exec(REPOST_MIGRATION.sql);
  db.exec(PREVIEW_MIGRATION.sql);
  db.exec(
    "INSERT INTO x_history(post_id,url,handle,first_seen_at,last_seen_at) VALUES('123','https://x.com/a/status/123','a','2026-01-01','2026-01-02')",
  );
  db.exec(LIBRARY_MIGRATION.sql);
  const query = buildRecallQuery({ collection: "opened", account: "alice" });
  assert.equal(db.prepare(query.sql).all(...query.params).length, 0);
});

test("tracks confirmed opens once per event and isolates removals and archive replays", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  for (const sql of [
    buildInitMigrationSql(),
    REPOST_MIGRATION.sql,
    PREVIEW_MIGRATION.sql,
    LIBRARY_MIGRATION.sql,
  ])
    db.exec(sql);
  const first = "2026-12-28T19:00:00.000Z";
  const last = "2026-12-29T19:00:00.000Z";
  const open = { account: "alice", path: "/author/status/123" };
  for (const [time, id] of [
    [first, "one"],
    [last, "two"],
    [last, "two"],
  ]) {
    runSteps(db, openSteps(open, time, id, 1));
  }
  function rows(collection, account, filter = "all") {
    const query = buildRecallQuery({ collection, account, filter, nowMs: Date.parse(last) });
    return db.prepare(query.sql).all(...query.params);
  }
  const [post] = rows("opened", "alice");
  assert.equal(post.first_seen_at, first);
  assert.equal(post.last_seen_at, last);
  assert.equal(post.view_count, 2);
  assert.equal(rows("opened", "alice", "yesterday")[0].matched_seen_at, first);
  assert.equal(rows("opened", "bob").length, 0);
  const files = [
    new File(
      ['window.YTD.account.part0 = [{"account":{"username":"ALICE","email":"ignored"}}]'],
      "account.js",
    ),
    new File(
      ['window.YTD.like.part0 = [{"like":{"tweetId":"123","fullText":"Rain"}}];'],
      "like.js",
    ),
    new File(['[{"bookmark":{"tweetId":"123"}},"456"]'], "bookmark.json"),
    {
      name: "direct-messages.js",
      text() {
        throw Error("Read unrelated section");
      },
    },
  ];
  const { account, records } = await readArchive(files);
  db.prepare(
    "INSERT INTO x_history(post_id,url,handle,body,is_partial,first_seen_at,last_seen_at) VALUES('123','https://x.com/author/status/123','author','Rai…',1,?,?)",
  ).run(first, last);
  runSteps(db, saveSteps({ collection: "likes", account, id: "123", source: "manual" }));
  const replay = () =>
    runSteps(
      db,
      records.flatMap((record) => saveSteps({ ...record, account })),
    );
  replay();
  replay();
  assert.equal(rows("likes", "alice").length, 1);
  const complete = buildRecallQuery({ collection: "likes", account, search: "Rain" });
  const [match] = db.prepare(complete.sql).all(...complete.params);
  assert.equal(match?.body, "Rain");
  assert.equal(match.is_partial, 0);
  assert.equal(db.prepare("SELECT body FROM x_likes").get().body, "Rain");
  db.exec("UPDATE x_history SET body='Sun… Show more', is_partial=1 WHERE post_id='123'");
  runSteps(db, saveSteps({ collection: "bookmarks", account: "bob", id: "123", source: "manual" }));
  assert.equal(rows("bookmarks", "bob")[0].is_partial, 1);
  db.exec("UPDATE x_history SET body='Sun shines', is_partial=0 WHERE post_id='123'");
  const sunshine = buildRecallQuery({ collection: "bookmarks", account: "bob", search: "shines" });
  assert.equal(db.prepare(sunshine.sql).get(...sunshine.params)?.body, "Sun shines");
  assert.equal(rows("bookmarks", "alice").length, 2);
  assert.equal(rows("bookmarks", "alice", "today").length, 0);
  const like = {
    collection: "likes",
    account,
    id: "123",
    source: "action",
    clearEpoch: 1,
    at: last,
  };
  runSteps(db, saveSteps({ ...like, account: "bob" }));
  runSteps(db, saveSteps({ ...like, saved: false }));
  replay();
  assert.equal(rows("likes", "alice").length, 0);
  assert.equal(rows("likes", "bob").length, 1);
  assert.equal(rows("opened", "alice").length, 1);
  runSteps(db, saveSteps(like));
  assert.equal(rows("likes", "alice", "today").length, 1);
  await assert.rejects(readArchive(files, "bob"));
  await assert.rejects(
    readArchive([new File(["window.YTD.like.part0=[]; alert(1)"], "like.js")], "alice"),
  );
  runSteps(db, buildClearAllTransactionSteps());
  runSteps(db, openSteps(open, last, "late", 1));
  assert.equal(rows("opened", "alice")[0].view_count, 2);
  runSteps(db, saveSteps({ ...like, saved: false }));
  runSteps(db, saveSteps({ ...like, id: "888" }));
  assert.deepEqual(
    rows("likes", "alice").map((row) => row.post_id),
    ["123"],
  );
  db.exec("UPDATE x_history_state SET paused=0");
  runSteps(db, saveSteps({ ...like, saved: false }));
  runSteps(db, saveSteps({ ...like, id: "888" }));
  assert.deepEqual(
    rows("likes", "alice").map((row) => row.post_id),
    ["123"],
  );
});
