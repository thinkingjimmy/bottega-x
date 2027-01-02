/**
 * [INPUT]: Bottega sanitized card snapshots (`AppBrowserObserveEvent`) for X `/home` cards.
 * [OUTPUT]: X posts, local previews, reposts, quotes and deduplicated views for both Home layouts.
 * [POS]: Sandbox-safe parser module bundled directly into the X App release archive (zero external dependencies).
 * [PROTOCOL]: Update this header when making changes.
 */

const STATUS_PATH_RE = /^\/([A-Za-z0-9_.-]{1,64})\/status\/(\d{1,32})$/;
const MAX_BODY_CODE_POINTS = 4000;
const MAX_QUOTE_CODE_POINTS = 1000;
const AD_LABEL_RE = /^(?:ad|promoted|promoted by .+|广告|推广|プロモーション)$/i;

/** Truncate a string to a maximum number of Unicode code points without splitting surrogate pairs. */
export function truncateCodePoints(text, limit) {
  if (!text) return "";
  const trimmed = text.trim();
  if (trimmed.length <= limit) return trimmed;
  let count = 0;
  let result = "";
  for (const ch of trimmed) {
    if (count >= limit) break;
    result += ch;
    count += 1;
  }
  return result.trim();
}

/** Parse a canonical `/{handle}/status/{digits}` path into `{ handle, postId, path, url }`. */
export function parseStatusPath(rawPath) {
  if (typeof rawPath !== "string") return null;
  const match = STATUS_PATH_RE.exec(rawPath.trim());
  if (!match) return null;
  const handle = match[1];
  const postId = match[2];
  const path = `/${handle}/status/${postId}`;
  return {
    handle,
    postId,
    path,
    url: `https://x.com${path}`,
  };
}

/** Visibility threshold: min(50% of card height, 40% of viewport height), all dimensions > 0. */
export function meetsVisibilityThreshold(visibleHeight, itemHeight, viewportHeight) {
  if (
    typeof visibleHeight !== "number" ||
    typeof itemHeight !== "number" ||
    typeof viewportHeight !== "number"
  ) {
    return false;
  }
  if (visibleHeight <= 0 || itemHeight <= 0 || viewportHeight <= 0) return false;
  const threshold = Math.min(itemHeight * 0.5, viewportHeight * 0.4);
  return visibleHeight >= threshold;
}

function hasTag(node, tag) {
  return Array.isArray(node?.tags) && node.tags.includes(tag);
}

function collectText(node, skipPredicate) {
  if (!node || (skipPredicate && skipPredicate(node))) return "";
  if (typeof node.text === "string") return node.text;
  if (node.tag === "br") return "\n";
  if (node.tag === "img" && typeof node.alt === "string") return node.alt;
  if (!Array.isArray(node.children)) return "";
  let out = "";
  for (const child of node.children) {
    out += collectText(child, skipPredicate);
  }
  return out;
}

function walk(node, visitor, skipPredicate) {
  if (!node || (skipPredicate && skipPredicate(node))) return;
  visitor(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      walk(child, visitor, skipPredicate);
    }
  }
}

function findFirst(node, predicate, skipPredicate) {
  let found = null;
  const visit = (current) => {
    if (found || !current || (skipPredicate && skipPredicate(current))) return;
    if (predicate(current)) {
      found = current;
      return;
    }
    if (Array.isArray(current.children)) {
      for (const child of current.children) {
        visit(child);
        if (found) return;
      }
    }
  };
  visit(node);
  return found;
}

function hasAdIndicator(root, quoteNode) {
  let detected = false;
  walk(
    root,
    (node) => {
      if (detected) return;
      if (hasTag(node, "promoted") || hasTag(node, "ad")) {
        detected = true;
        return;
      }
      if (node.testId === "placementTracking" || node.testId === "promotedIndicator") {
        detected = true;
        return;
      }
      if (node.tag === "span" && typeof node.text !== "string") {
        const directText = collectText(node).trim();
        if (directText.length > 0 && directText.length <= 24 && AD_LABEL_RE.test(directText)) {
          // Ensure this is not inside the main post text body.
          detected = true;
        }
      }
    },
    (node) => node === quoteNode || node.testId === "tweetText" || hasTag(node, "text"),
  );
  return detected;
}

function extractAuthorName(authorNode, fallbackHandle) {
  if (!authorNode) return "";
  const raw = collectText(authorNode).replace(/\s+/g, " ").trim();
  if (!raw) return "";
  const handleIdx = raw.indexOf("@");
  if (handleIdx > 0) {
    return raw.slice(0, handleIdx).trim();
  }
  if (fallbackHandle && raw.toLowerCase() === `@${fallbackHandle.toLowerCase()}`) {
    return "";
  }
  return raw;
}

function extractHandleFromNode(node) {
  if (!node) return null;
  // Plain quote headers have no author marker. Mentions in the body are not attribution.
  const raw = collectText(node, isBody);
  const match = /@([A-Za-z0-9_]{1,64})/.exec(raw);
  return match?.[1] ?? null;
}

const isAuthor = (node) => node.testId === "User-Name" || hasTag(node, "author");
const isBody = (node) => node.testId === "tweetText" || hasTag(node, "text");

function findNestedQuoteContainer(root) {
  const marked = findFirst(root, (node) => node !== root && (
    node.testId === "quoteTweet" || node.role === "article" || node.tag === "article" ||
    (node.role === "link" && findFirst(node, (n) => isBody(n) || isAuthor(n)))
  ));
  if (marked) return marked;

  // For unmarked quotes, follow the second author until the branch no longer
  // includes the outer post. Its header, text and media can be siblings.
  const author = findFirst(root, isAuthor);
  const secondAuthor = findFirst(root, (n) => n !== author && isAuthor(n));
  if (!secondAuthor) return null;
  const outerId = parseStatusPath(root.path)?.postId;
  const isMedia = (node) => node.thumbnail && node.thumbnail.kind !== "avatar";
  const startsPost = (node) => isAuthor(node) || isBody(node) || isMedia(node) ||
    (node.tag === "a" && parseStatusPath(node.path));
  const quoteContent = (node) => {
    if (isBody(node)) return true;
    const status = parseStatusPath(node.path);
    return status && status.postId !== outerId && findFirst(node, (n) => n.tag === "time");
  };
  let quote = null;
  let group = root;
  for (;;) {
    group = group.children?.find((node) => findFirst(node, (n) => n === secondAuthor));
    if (!group || group === secondAuthor) return quote;
    if (findFirst(group, startsPost) !== secondAuthor) continue;
    // Text may load inside the header while its video stays in a sibling.
    // Only narrow further if the inner branch carries its own media.
    if (quote && !findFirst(group, isMedia)) return quote;
    if (findFirst(group, quoteContent)) quote = group;
  }
}

function findPrimaryStatusAndTime(root, quoteNode) {
  let primaryStatus = null;
  let postedAt = null;
  const skip = (n) => n === quoteNode;

  // Prefer <a path="/handle/status/id"> containing a <time> element.
  walk(
    root,
    (node) => {
      if (primaryStatus) return;
      if (node.tag === "a" && typeof node.path === "string") {
        const parsed = parseStatusPath(node.path);
        if (!parsed) return;
        const timeNode = findFirst(node, (n) => n.tag === "time" && typeof n.dateTime === "string");
        if (timeNode) {
          primaryStatus = parsed;
          postedAt = normalizeIsoDateTime(timeNode.dateTime);
        }
      }
    },
    skip,
  );

  // Fallback: root projected data-href / path or any outer status link.
  if (!primaryStatus && typeof root.path === "string") {
    primaryStatus = parseStatusPath(root.path);
  }
  if (!primaryStatus) {
    walk(
      root,
      (node) => {
        if (primaryStatus) return;
        if (typeof node.path === "string") {
          const parsed = parseStatusPath(node.path);
          if (parsed) primaryStatus = parsed;
        }
      },
      skip,
    );
  }

  if (!postedAt) {
    const timeNode = findFirst(
      root,
      (n) => (n.tag === "time" || hasTag(n, "time")) && typeof n.dateTime === "string",
      skip,
    );
    if (timeNode?.dateTime) {
      postedAt = normalizeIsoDateTime(timeNode.dateTime);
    }
  }

  return { primaryStatus, postedAt };
}

function normalizeIsoDateTime(raw) {
  if (typeof raw !== "string" || raw.trim().length === 0) return null;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function extractQuoteFields(quoteNode) {
  if (!quoteNode) {
    return { quoteHandle: null, quoteBody: null, quoteUrl: null };
  }
  let quoteStatus = null;
  walk(quoteNode, (node) => {
    if (!quoteStatus && typeof node.path === "string") {
      quoteStatus = parseStatusPath(node.path);
    }
  });
  const quoteAuthorNode = findFirst(quoteNode, isAuthor);
  const quoteTextNode = findFirst(quoteNode, isBody);
  const quoteHandle = quoteStatus?.handle ?? extractHandleFromNode(quoteAuthorNode ?? quoteNode);
  const quoteBodyRaw = quoteTextNode ? collectText(quoteTextNode) : "";
  const quoteBody = quoteBodyRaw.trim()
    ? truncateCodePoints(quoteBodyRaw, MAX_QUOTE_CODE_POINTS)
    : null;
  const quoteUrl = quoteStatus?.url ?? null;
  return { quoteHandle, quoteBody, quoteUrl };
}

export function isPreview(value) {
  return (
    typeof value === "string" &&
    value.length <= 32768 &&
    /^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)
  );
}

export function isPreviewRef(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

function previews(root, quoteNode) {
  let avatar = null;
  const media = [];
  walk(root, (node) => {
    const preview = node.thumbnail;
    if (!preview) return;
    const { kind, dataUrl } = preview;
    if (dataUrl !== undefined && !isPreview(dataUrl)) return;
    if (kind === "avatar") {
      avatar ||= dataUrl || null;
    } else if (media.length < 4 && ["image", "video", "card"].includes(kind)) {
      const ref = dataUrl && isPreviewRef(preview.ref) ? preview.ref : null;
      if (dataUrl && media.some((item) => ref ? item.ref === ref : item.dataUrl === dataUrl)) return;
      media.push({ kind, dataUrl: dataUrl || null, ...(ref && { ref }) });
    }
  }, (node) => node === quoteNode || node.testId === "quoteTweet");
  return { avatar, media };
}

/**
 * Parse a Bottega observe event into a structured X post record, or null if skipped/invalid.
 * Fail-closed: if `structuralTruncated` is true, always drops the event to avoid misclassifying ads or quotes.
 */
export function parseXCardEvent(event) {
  if (!event || (event.kind !== "enter" && event.kind !== "update")) return null;
  if (event.structuralTruncated === true) return null;
  const root = event.snapshot;
  if (!root || typeof root !== "object") return null;

  const isClassic = root.testId === "tweet";
  const isModern = root.role === "article" && typeof root.path === "string";
  if (!isClassic && !isModern) return null;

  const quoteNode = findNestedQuoteContainer(root);
  if (hasAdIndicator(root, quoteNode)) return null;

  const { primaryStatus, postedAt } = findPrimaryStatusAndTime(root, quoteNode);
  if (!primaryStatus) return null;

  const skipQuote = (n) => n === quoteNode;
  const context = findFirst(
    root,
    (n) => n.testId === "socialContext" || hasTag(n, "social"),
    skipQuote,
  );
  const authorNode = findFirst(root, isAuthor, skipQuote);
  const textNode = findFirst(root, isBody, skipQuote);

  const authorName = extractAuthorName(authorNode, primaryStatus.handle);
  const rawBody = textNode ? collectText(textNode) : "";
  const body = truncateCodePoints(rawBody, MAX_BODY_CODE_POINTS);
  const showMoreDetected = Boolean(
    findFirst(
      root,
      (n) =>
        n.testId === "tweet-text-show-more-link" ||
        (n.tag === "span" && /^show more|显示更多$/i.test(collectText(n).trim())),
      skipQuote,
    ),
  );
  const isPartial = event.bodyTruncated === true || showMoreDetected ? 1 : 0;
  const { quoteHandle, quoteBody, quoteUrl } = extractQuoteFields(quoteNode);

  return {
    postId: primaryStatus.postId,
    path: primaryStatus.path,
    url: primaryStatus.url,
    handle: primaryStatus.handle,
    authorName: authorName || null,
    ...previews(root, quoteNode),
    repostContext: truncateCodePoints(collectText(context), 256) || null,
    body: body || null,
    quoteHandle,
    quoteBody,
    quoteUrl,
    isPartial,
    postedAt,
  };
}

/** Calendar day key (`YYYY-MM-DD`) in a given IANA time zone for an epoch-ms timestamp. */
export function calendarDayKey(nowMs, timeZone) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formatter.format(new Date(nowMs));
}

/**
 * Tracks active viewport items and 30-second re-view merge per `x-history.md` §2.2:
 * - Staying in viewport + expanding text emits `expand` (no new view count)
 * - Leaving and re-entering within 30s on the same timeZone calendar day is merged
 * - Crossing midnight in dataset `timeZone` records a new view even within 30s
 */
export function createSessionViewTracker(options = {}) {
  const timeZone = options.timeZone ?? "UTC";
  const mergeWindowMs = options.mergeWindowMs ?? 30_000;
  const activeByItemKey = new Map();
  const lastViewByPostId = new Map();

  return {
    reset() {
      activeByItemKey.clear();
    },
    handleLeave(itemKey) {
      activeByItemKey.delete(itemKey);
    },
    handleCard(itemKey, post, nowMs) {
      const existing = activeByItemKey.get(itemKey);
      const samePost = existing?.postId === post.postId;
      const bodyLength = post.body?.length ?? 0;
      // Context and previews can arrive after the outer post, or scroll out of view.
      const details = [
        post.quoteHandle, post.quoteBody, post.quoteUrl, post.repostContext, post.avatar,
        ...(post.media ?? []).flatMap(({ kind, dataUrl, ref }) => [kind, ref ?? dataUrl]),
      ];
      if (samePost && bodyLength <= existing.bodyLength &&
          !(existing.isPartial && !post.isPartial) &&
          details.every((value, index) => !value || value === existing.details[index])) {
        return { action: "ignore" };
      }
      activeByItemKey.set(itemKey, {
        postId: post.postId,
        bodyLength: Math.max(bodyLength, samePost ? existing.bodyLength : 0),
        isPartial: samePost ? existing.isPartial && post.isPartial : post.isPartial,
        details,
      });
      if (samePost) return { action: "expand", post };

      const dayKey = calendarDayKey(nowMs, timeZone);
      const previous = lastViewByPostId.get(post.postId);
      if (
        previous &&
        previous.dayKey === dayKey &&
        nowMs - previous.atMs < mergeWindowMs
      ) {
        return { action: details.some(Boolean) ? "expand" : "ignore", post };
      }

      lastViewByPostId.set(post.postId, { atMs: nowMs, dayKey });
      return { action: "record", post, seenAt: new Date(nowMs).toISOString() };
    },
  };
}
