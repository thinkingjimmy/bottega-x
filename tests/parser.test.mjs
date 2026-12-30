/**
 * [INPUT]: Synthetic X card snapshot fixtures covering classic tweet cards, modern data-href cards, nested quotes, ads, truncation, visibility thresholds, and 30s/midnight deduplication.
 * [OUTPUT]: Automated unit tests for src/parser.mjs.
 * [POS]: Verification suite run locally and in GitHub Actions before packaging releases.
 * [PROTOCOL]: Update this header when making changes.
 */

import assert from "node:assert/strict";
import test from "node:test";
import {
  createSessionViewTracker,
  meetsVisibilityThreshold,
  parseXCardEvent,
} from "../src/parser.mjs";

test("parses classic article[data-testid=tweet] with nested quote, <br>, and emoji <img alt>", () => {
  const parsed = parseXCardEvent({
    kind: "enter",
    generation: 1,
    seq: 1,
    itemKey: "card-1",
    visibleHeight: 220,
    itemHeight: 300,
    viewportHeight: 800,
    bodyTruncated: false,
    structuralTruncated: false,
    snapshot: {
      tag: "article",
      testId: "tweet",
      children: [
        { tag: "span", testId: "socialContext", text: "Alex reposted" },
        { tag: "div", testId: "User-Name", children: [{ text: "Alice Dev @alicedev" }] },
        {
          tag: "a",
          path: "/alicedev/status/1900000000000000001",
          children: [{ tag: "time", dateTime: "2026-12-26T15:30:00.000Z", text: "2h" }],
        },
        {
          tag: "div",
          testId: "tweetText",
          children: [
            { text: "Line one" },
            { tag: "br" },
            { text: "Line two " },
            { tag: "img", alt: "🚀" },
          ],
        },
        {
          tag: "div",
          role: "link",
          children: [
            { tag: "div", testId: "User-Name", children: [{ text: "Bob @bobdev" }] },
            { tag: "a", path: "/bobdev/status/1800000000000000002" },
            { tag: "div", testId: "tweetText", children: [{ text: "Quoted text here" }] },
          ],
        },
      ],
    },
  });

  assert.deepEqual(parsed, {
    postId: "1900000000000000001",
    path: "/alicedev/status/1900000000000000001",
    url: "https://x.com/alicedev/status/1900000000000000001",
    handle: "alicedev",
    repostContext: "Alex reposted",
    authorName: "Alice Dev",
    avatar: null,
    media: [],
    body: "Line one\nLine two 🚀",
    quoteHandle: "bobdev",
    quoteBody: "Quoted text here",
    quoteUrl: "https://x.com/bobdev/status/1800000000000000002",
    isPartial: 0,
    postedAt: "2026-12-26T15:30:00.000Z",
  });
});

test("parses modern div[role=article][data-href] with nodeMarkers and skips promoted ads", () => {
  const regular = parseXCardEvent({
    kind: "enter",
    generation: 1,
    seq: 2,
    itemKey: "card-2",
    visibleHeight: 200,
    itemHeight: 260,
    viewportHeight: 800,
    bodyTruncated: false,
    structuralTruncated: false,
    snapshot: {
      tag: "div",
      role: "article",
      path: "/newlayout/status/1900000000000000009",
      children: [
        { tag: "span", tags: ["social"], text: "小雨 转帖了" },
        { tag: "div", tags: ["author"], children: [{ text: "New Author @newlayout" }] },
        { tag: "div", tags: ["text"], children: [{ text: "Modern card text" }] },
        { tag: "span", tags: ["time"], children: [{ text: "3h" }] },
      ],
    },
  });
  assert.equal(regular?.postId, "1900000000000000009");
  assert.equal(regular?.authorName, "New Author");
  assert.equal(regular?.repostContext, "小雨 转帖了");
  assert.equal(regular?.body, "Modern card text");
  assert.equal(regular?.postedAt, null);

  const promoted = parseXCardEvent({
    kind: "enter",
    generation: 1,
    seq: 3,
    itemKey: "card-3",
    visibleHeight: 200,
    itemHeight: 260,
    viewportHeight: 800,
    bodyTruncated: false,
    structuralTruncated: false,
    snapshot: {
      tag: "div",
      role: "article",
      path: "/sponsor/status/1900000000000000010",
      children: [
        { tag: "div", tags: ["author"], children: [{ text: "Sponsor @sponsor" }] },
        { tag: "div", tags: ["text"], children: [{ text: "Buy this now" }] },
        { tag: "span", tags: ["promoted"], children: [{ text: "Promoted" }] },
      ],
    },
  });
  assert.equal(promoted, null);
});

test("fails closed on structuralTruncated and marks isPartial=1 on bodyTruncated", () => {
  const dropped = parseXCardEvent({
    kind: "enter",
    generation: 1,
    seq: 4,
    itemKey: "card-4",
    visibleHeight: 200,
    itemHeight: 300,
    viewportHeight: 800,
    bodyTruncated: true,
    structuralTruncated: true,
    snapshot: {
      tag: "article",
      testId: "tweet",
      path: "/alice/status/1900000000000000011",
      children: [{ tag: "div", testId: "tweetText", children: [{ text: "Huge" }] }],
    },
  });
  assert.equal(dropped, null);

  const partial = parseXCardEvent({
    kind: "enter",
    generation: 1,
    seq: 5,
    itemKey: "card-5",
    visibleHeight: 200,
    itemHeight: 300,
    viewportHeight: 800,
    bodyTruncated: true,
    structuralTruncated: false,
    snapshot: {
      tag: "article",
      testId: "tweet",
      path: "/alice/status/1900000000000000012",
      children: [{ tag: "div", testId: "tweetText", children: [{ text: "Trimmed post…" }] }],
    },
  });
  assert.equal(partial?.isPartial, 1);
});

test("enforces 50%/40% visibility threshold and 30s same-day vs midnight re-view merging", () => {
  assert.equal(meetsVisibilityThreshold(149, 300, 800), false);
  assert.equal(meetsVisibilityThreshold(150, 300, 800), true);
  assert.equal(meetsVisibilityThreshold(319, 1600, 800), false);
  assert.equal(meetsVisibilityThreshold(320, 1600, 800), true);

  const tracker = createSessionViewTracker({ timeZone: "America/New_York", mergeWindowMs: 30_000 });
  const post = { postId: "42", body: "Short", isPartial: 1 };
  const t1 = Date.parse("2026-12-27T04:59:50.000Z"); // 23:59:50 EST on Dec 26
  assert.equal(tracker.handleCard("k1", post, t1).action, "record");
  // Expanding body while in viewport emits expand, not record
  assert.equal(
    tracker.handleCard("k1", { postId: "42", body: "Short expanded full text", isPartial: 0 }, t1 + 2000).action,
    "expand",
  );
  // Leave and re-enter within 30s on same local day -> merged
  tracker.handleLeave("k1");
  assert.equal(tracker.handleCard("k1", post, t1 + 5000).action, "ignore");
  // Leave and re-enter 15s later AFTER midnight EST (05:00:05 UTC = 00:00:05 EST Dec 27) -> new view!
  tracker.handleLeave("k1");
  assert.equal(tracker.handleCard("k1", post, Date.parse("2026-12-27T05:00:05.000Z")).action, "record");
});

test("keeps previews on their own post and fills late images without another view", () => {
  const thumbnail = (kind, dataUrl) => ({ tag: "img", thumbnail: { kind, dataUrl } });
  const avatar = "data:image/webp;base64,AAAA";
  const poster = "data:image/webp;base64,BBBB";
  const image = "data:image/webp;base64,CCCC";
  const parse = (cover) => parseXCardEvent({
    kind: "update",
    snapshot: {
      tag: "article", testId: "tweet", path: "/sky/status/42",
      children: [
        thumbnail("avatar", avatar),
        { tag: "div", role: "link", children: [thumbnail("video", cover)] },
        thumbnail("image", image),
        thumbnail("image", image),
        thumbnail("image", "https://other.example/tracker"),
        thumbnail("image", "data:image/svg+xml;base64,AAAA"),
        {
          role: "link",
          children: [
            { testId: "User-Name", text: "River @river" },
            thumbnail("image", "data:image/webp;base64,DDDD"),
          ],
        },
      ],
    },
  });
  const post = parse(poster);
  assert.equal(post.avatar, avatar);
  assert.deepEqual(post.media, [
    { kind: "video", dataUrl: poster },
    { kind: "image", dataUrl: image },
  ]);
  const tracker = createSessionViewTracker();
  assert.equal(tracker.handleCard("k", parse(undefined), 0).action, "record");
  assert.equal(tracker.handleCard("k", post, 1000).action, "expand");
  assert.equal(tracker.handleCard("k", post, 2000).action, "ignore");
});

test("keeps a detailed cover and saves a late avatar even if the cover has since left the card", () => {
  const parse = (kind, dataUrl, ref) => parseXCardEvent({
    kind: "update",
    snapshot: {
      tag: "article", testId: "tweet", path: "/sky/status/42",
      children: [{ tag: "img", thumbnail: { kind, dataUrl, ref } }],
    },
  });
  const cover = "data:image/webp;base64," + "A".repeat(12_000);
  const ref = "x".repeat(43);
  assert.equal(parse("video", cover, ref).media[0].ref, ref);
  assert.equal(parse("video", cover, "https://other.example/").media[0].ref, undefined);
  assert.equal(parse("video", cover).media[0]?.dataUrl?.length, cover.length);
  assert.equal(parse("video", cover + "A".repeat(24_000)).media.length, 0);
  const avatar = parse("avatar", "data:image/webp;base64,AAAA");
  const tracker = createSessionViewTracker();
  assert.equal(tracker.handleCard("k", parse("video", cover), 0).action, "record");
  assert.equal(tracker.handleCard("k", parse("video", cover, ref), 1).action, "expand");
  assert.equal(tracker.handleCard("k", avatar, 1).action, "expand");
  assert.equal(tracker.handleCard("k", avatar, 2).action, "ignore");

  const a = { kind: "image", dataUrl: "data:image/webp;base64,AAAA", ref };
  const b = { kind: "image", dataUrl: "data:image/webp;base64,BBBB", ref: "b".repeat(43) };
  const update = (media) => tracker.handleCard("grid", { ...avatar, postId: "77", media }, 3).action;
  assert.equal(update([a]), "record");
  assert.equal(update([{ kind: "image", dataUrl: null }, a]), "expand");
  assert.equal(update([b, a]), "expand");
  assert.equal(update([b, a]), "ignore");
});
