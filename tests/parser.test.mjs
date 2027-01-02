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

test("keeps a nested post's author, text and cover separate, including late quotes and reposts", () => {
  const header = { tags: ["author"], text: "Sky @sky" };
  const body = { tags: ["text"], text: "A comment" };
  const source = [
    { tags: ["author"], text: "River @river" },
    { tag: "a", path: "/river/status/12", children: [{ tag: "time", dateTime: "2026-12-20" }] },
    { tags: ["text"], text: "The original" },
    { tag: "img", thumbnail: { kind: "video", dataUrl: "data:image/webp;base64,AAAA" } },
  ];
  const read = (...extra) => parseXCardEvent({
    kind: "update",
    snapshot: { tag: "div", role: "article", path: "/sky/status/13", children: [header, body, ...extra] },
  });
  for (const wrapper of [{ role: "article" }, { tag: "div" }]) {
    const parsed = read({ ...wrapper, children: source });
    assert.equal(parsed.postId, "13");
    assert.equal(parsed.body, "A comment");
    assert.equal(parsed.quoteHandle, "river");
    assert.equal(parsed.quoteBody, "The original");
    assert.equal(parsed.quoteUrl, "https://x.com/river/status/12");
    assert.deepEqual(parsed.media, []);
    assert.equal(parsed.repostContext, null);
  }
  const outerImage = { kind: "image", dataUrl: "data:image/webp;base64,BBBB" };
  const image = { tag: "img", thumbnail: outerImage };
  const nested = { children: source };
  for (const children of [[image, nested], [nested, image]]) {
    const mixed = read({ children });
    assert.deepEqual(mixed.media, [outerImage]);
    assert.equal(mixed.quoteBody, "The original");
  }
  const plain = read({ role: "link", children: [
    { tag: "span", text: "River @river" },
    { testId: "tweetText", text: "A reply to @sky" },
  ] });
  assert.equal(plain.quoteHandle, "river");
  assert.equal(plain.quoteBody, "A reply to @sky");
  const linkedComment = read({ role: "link", children: [
    { testId: "tweetText", text: "A reply to @sky" },
  ] });
  assert.equal(linkedComment.quoteHandle, null);
  const tracker = createSessionViewTracker();
  const loading = read({ children: [source[0], source[1], source[3]] });
  assert.equal(loading.postId, "13");
  assert.equal(loading.quoteHandle, "river");
  assert.equal(loading.quoteBody, null);
  assert.deepEqual(loading.media, []);
  const hydration = createSessionViewTracker();
  assert.equal(hydration.handleCard("early", loading, 0).action, "record");
  assert.equal(hydration.handleCard("early", read({ children: source }), 1).action, "expand");
  const imageOnly = (quote) => parseXCardEvent({
    kind: "update",
    snapshot: { tag: "div", role: "article", path: "/sky/status/13", children: [
      header, image, { children: quote },
    ] },
  });
  const beforeText = imageOnly(source.slice(0, 2));
  const afterText = imageOnly(source);
  assert.equal(afterText.postId, "13");
  assert.equal(afterText.body, null);
  assert.equal(afterText.quoteBody, "The original");
  assert.deepEqual(afterText.media, [outerImage]);
  const photos = createSessionViewTracker();
  assert.equal(photos.handleCard("photo", beforeText, 0).action, "record");
  assert.equal(photos.handleCard("photo", afterText, 1).action, "expand");
  const innerHeader = { children: source.slice(0, 2) };
  const withMedia = read({ children: [innerHeader, source[3]] });
  assert.deepEqual(withMedia.media, []);
  assert.equal(withMedia.quoteHandle, "river");
  const withCaption = read({ children: [{ children: source.slice(0, 3) }, source[3]] });
  assert.equal(withCaption.quoteBody, "The original");
  assert.deepEqual(withCaption.media, []);
  const video = createSessionViewTracker();
  assert.equal(video.handleCard("video", withMedia, 0).action, "record");
  assert.equal(video.handleCard("video", withCaption, 1).action, "expand");
  const time = { ...source[1], path: "/sky/status/13" };
  const classic = parseXCardEvent({
    kind: "update",
    snapshot: { testId: "tweet", children: [header, { children: [time, nested] }] },
  });
  assert.equal(classic.postId, "13");
  assert.equal(classic.quoteHandle, "river");
  const quoted = read({ role: "link", children: source });
  const reposted = read({ tags: ["social"], text: "Lake reposted" });
  assert.equal(tracker.handleCard("row", read(), 0).action, "record");
  assert.equal(tracker.handleCard("row", quoted, 1).action, "expand");
  assert.equal(tracker.handleCard("row", quoted, 2).action, "ignore");
  assert.equal(tracker.handleCard("row", reposted, 3).action, "expand");
  tracker.handleLeave("row");
  assert.equal(tracker.handleCard("next", quoted, 4).action, "expand");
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
