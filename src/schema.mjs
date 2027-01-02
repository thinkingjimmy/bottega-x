/**
 * [INPUT]: Dataset timeZone, X post records, and retention parameters.
 * [OUTPUT]: Guarded history writes, private preview storage, retention, and filtered Rewind queries.
 * [POS]: Database contract module bundled inside the X App package; operates solely over Bottega's generic `window.bottega.db` API.
 * [PROTOCOL]: Update this header when making changes.
 */

import { libraryTable, normalizeAccount, preferBody } from "./library.mjs";

export const X_MIGRATION_NAME = "001_x_history_init";

// Older Apps can keep reading and writing this table without the optional field.
export const REPOST_MIGRATION = {
  name: "002_x_repost_context",
  sql: "ALTER TABLE x_history ADD COLUMN repost_context TEXT",
};

// Keep binary previews out of the searchable Space table. Deleting a post removes its previews.
export const PREVIEW_MIGRATION = {
  name: "003_x_previews",
  tables: [{ name: "x_previews", description: "Local avatar and media thumbnails for saved posts." }],
  sql: `
    CREATE TABLE x_previews (
      post_id TEXT NOT NULL REFERENCES x_history(post_id) ON DELETE CASCADE,
      slot INTEGER NOT NULL,
      kind TEXT NOT NULL,
      data_url TEXT,
      PRIMARY KEY (post_id, slot)
    )
  `,
};

export const X_TABLE_METADATA = [
  {
    name: "x_history",
    description: "Posts you viewed on your X home timeline.",
    fields: [
      { column: "post_id", label: "Post ID", kind: "text" },
      { column: "url", label: "URL", kind: "url" },
      { column: "handle", label: "Handle", kind: "text" },
      { column: "author_name", label: "Author", kind: "text" },
      { column: "body", label: "Post", kind: "text" },
      { column: "quote_handle", label: "Quoted handle", kind: "text" },
      { column: "quote_body", label: "Quoted post", kind: "text" },
      { column: "quote_url", label: "Quoted URL", kind: "url" },
      { column: "is_partial", label: "Partial", kind: "checkbox" },
      { column: "posted_at", label: "Posted", kind: "date" },
      { column: "first_seen_at", label: "First seen", kind: "date" },
      { column: "last_seen_at", label: "Last seen", kind: "date" },
      { column: "view_count", label: "Views", kind: "number" },
    ],
  },
  {
    name: "x_views",
    description: "Internal per-view timestamps for date filtering and retention.",
  },
  {
    name: "x_history_state",
    description: "Internal concurrency epochs and retention state.",
  },
  {
    name: "x_deleted_posts",
    description: "Internal deletion tombstones preventing stale write resurrection.",
  },
];

export const HIDDEN_HELPER_TABLES = [
  "x_views",
  "x_history_state",
  "x_deleted_posts",
  "x_previews",
  "x_open_events",
  "x_removed",
];

export function buildInitMigrationSql(timeZone = "UTC") {
  const escapedTz = String(timeZone).replace(/'/g, "''");
  return `
CREATE TABLE IF NOT EXISTS x_history (
  post_id       TEXT PRIMARY KEY,
  url           TEXT NOT NULL,
  handle        TEXT NOT NULL,
  author_name   TEXT,
  body          TEXT,
  quote_handle  TEXT,
  quote_body    TEXT,
  quote_url     TEXT,
  is_partial    INTEGER NOT NULL DEFAULT 0,
  posted_at     TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  view_count    INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS x_views (
  event_id TEXT PRIMARY KEY,
  post_id  TEXT NOT NULL REFERENCES x_history(post_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  seen_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS x_history_state (
  id                        INTEGER PRIMARY KEY CHECK (id = 1),
  clear_epoch               INTEGER NOT NULL DEFAULT 1,
  delete_epoch              INTEGER NOT NULL DEFAULT 1,
  min_accepted_delete_epoch INTEGER NOT NULL DEFAULT 1,
  paused                    INTEGER NOT NULL DEFAULT 0,
  time_zone                 TEXT NOT NULL DEFAULT '${escapedTz}',
  keep_days                 INTEGER,
  max_posts                 INTEGER,
  retention_cutoff_at       TEXT
);

CREATE TABLE IF NOT EXISTS x_deleted_posts (
  post_id       TEXT PRIMARY KEY,
  deleted_epoch INTEGER NOT NULL,
  deleted_at    TEXT NOT NULL
);

INSERT OR IGNORE INTO x_history_state (id, time_zone) VALUES (1, '${escapedTz}');

CREATE INDEX IF NOT EXISTS idx_x_history_last_seen ON x_history (last_seen_at DESC, post_id);
CREATE INDEX IF NOT EXISTS idx_x_history_posted_at ON x_history (posted_at);
CREATE INDEX IF NOT EXISTS idx_x_views_seen_at ON x_views (seen_at, post_id);
CREATE INDEX IF NOT EXISTS idx_x_views_post_seen ON x_views (post_id, seen_at);

CREATE TRIGGER IF NOT EXISTS x_history_after_delete
AFTER DELETE ON x_history
BEGIN
  INSERT INTO x_deleted_posts (post_id, deleted_epoch, deleted_at)
  SELECT OLD.post_id, delete_epoch, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM x_history_state
  WHERE id = 1
  ON CONFLICT(post_id) DO UPDATE SET
    deleted_epoch = excluded.deleted_epoch,
    deleted_at = excluded.deleted_at;
  UPDATE x_history_state
  SET delete_epoch = delete_epoch + 1
  WHERE id = 1;
END;
`.trim();
}

function previewSteps(post) {
  const rows = [];
  if (post.avatar) rows.push([0, "avatar", post.avatar, null]);
  post.media?.forEach(({ kind, dataUrl, ref }, index) => {
    rows.push([index + 1, kind, dataUrl, ref ?? null]);
  });
  if (!rows.length) return [];
  // Scrolling can leave just the last image visible. A shorter grid may upgrade a
  // matching fallback, but only a full grid knows the order of the saved images.
  return [{
    sql: `
      WITH incoming (slot, kind, preview, ref) AS (VALUES ${rows.map(() => "(?, ?, ?, ?)").join(", ")}),
      saved AS MATERIALIZED (SELECT slot, kind, data_url FROM x_previews WHERE post_id = ?),
      positioned AS (
        SELECT CASE
          WHEN slot = 0 OR NOT EXISTS (SELECT 1 FROM saved WHERE slot > ?) THEN slot
          WHEN ref IS NOT NULL THEN (
            SELECT s.slot FROM saved s WHERE s.kind = i.kind AND s.data_url = i.preview
          )
        END AS target, kind, preview, ref
        FROM incoming i
      )
      INSERT INTO x_previews (post_id, slot, kind, data_url)
      SELECT ?, target, kind, preview || coalesce('#' || ref, '') FROM positioned
      WHERE target IS NOT NULL
      ON CONFLICT(post_id, slot) DO UPDATE SET
        kind = excluded.kind,
        data_url = excluded.data_url
      WHERE kind <> excluded.kind OR (
        excluded.data_url IS NOT NULL
        AND instr(coalesce(data_url, ''), excluded.data_url || '#') <> 1
      ) OR EXISTS (
        SELECT 1 FROM positioned p
        WHERE p.target <> excluded.slot AND p.kind = x_previews.kind
          AND (p.preview = x_previews.data_url OR instr(x_previews.data_url, p.preview || '#') = 1)
      )
    `,
    params: [...rows.flat(), post.postId, post.media?.length ?? 0, post.postId],
  }];
}

/**
 * Conditional guarded transaction for recording one X post view (`x-history.md` §4.1):
 * - Step 0: readOnly snapshot of state + duplicate/tombstone checks
 * - Step 1: guarded INSERT OR IGNORE INTO x_views (`onZeroChanges: "stop"`)
 * - Step 2: UPSERT x_history (preserving earliest first_seen, latest last_seen, complete body; never deleting tombstones)
 * - Save previews, then enforce the post limit before commit.
 */
export function buildWriteViewTransactionSteps({
  eventId,
  post,
  seenAt,
  clearEpoch,
  deleteEpoch,
}) {
  return [
    {
      readOnly: true,
      sql: `
        SELECT
          clear_epoch,
          delete_epoch,
          min_accepted_delete_epoch,
          paused,
          retention_cutoff_at,
          EXISTS(SELECT 1 FROM x_views WHERE event_id = ?) AS is_duplicate,
          EXISTS(SELECT 1 FROM x_deleted_posts WHERE post_id = ? AND deleted_epoch >= ?) AS is_deleted
        FROM x_history_state
        WHERE id = 1
      `,
      params: [eventId, post.postId, deleteEpoch],
    },
    {
      onZeroChanges: "stop",
      sql: `
        INSERT OR IGNORE INTO x_views (event_id, post_id, seen_at)
        SELECT ?, ?, ?
        FROM x_history_state
        WHERE id = 1
          AND clear_epoch = ?
          AND paused = 0
          AND ? >= min_accepted_delete_epoch
          AND (retention_cutoff_at IS NULL OR ? >= retention_cutoff_at)
          AND NOT EXISTS (
            SELECT 1 FROM x_deleted_posts
            WHERE post_id = ? AND deleted_epoch >= ?
          )
      `,
      params: [
        eventId,
        post.postId,
        seenAt,
        clearEpoch,
        deleteEpoch,
        seenAt,
        post.postId,
        deleteEpoch,
      ],
    },
    {
      sql: `
        INSERT INTO x_history (
          post_id, url, handle, author_name, body,
          quote_handle, quote_body, quote_url, repost_context,
          is_partial, posted_at, first_seen_at, last_seen_at, view_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
        ON CONFLICT(post_id) DO UPDATE SET
          url = excluded.url,
          handle = excluded.handle,
          author_name = COALESCE(NULLIF(excluded.author_name, ''), x_history.author_name),
          body = CASE
            WHEN excluded.body IS NOT NULL AND length(excluded.body) > 0 AND (
              x_history.body IS NULL
              OR length(x_history.body) = 0
              OR (x_history.is_partial = 1 AND excluded.is_partial = 0)
              OR (x_history.is_partial = excluded.is_partial AND length(excluded.body) > length(x_history.body))
            ) THEN excluded.body
            ELSE x_history.body
          END,
          is_partial = CASE
            WHEN x_history.is_partial = 0 AND x_history.body IS NOT NULL AND length(x_history.body) > 0 THEN 0
            ELSE excluded.is_partial
          END,
          quote_handle = COALESCE(excluded.quote_handle, x_history.quote_handle),
          quote_body = CASE WHEN length(excluded.quote_body) > COALESCE(length(x_history.quote_body), 0)
            THEN excluded.quote_body ELSE x_history.quote_body END,
          quote_url = COALESCE(excluded.quote_url, x_history.quote_url),
          repost_context = COALESCE(excluded.repost_context, x_history.repost_context),
          posted_at = COALESCE(x_history.posted_at, excluded.posted_at),
          first_seen_at = CASE WHEN excluded.first_seen_at < x_history.first_seen_at THEN excluded.first_seen_at ELSE x_history.first_seen_at END,
          last_seen_at = CASE WHEN excluded.last_seen_at > x_history.last_seen_at THEN excluded.last_seen_at ELSE x_history.last_seen_at END,
          view_count = x_history.view_count + 1
      `,
      params: [
        post.postId,
        post.url,
        post.handle,
        post.authorName,
        post.body,
        post.quoteHandle,
        post.quoteBody,
        post.quoteUrl,
        post.repostContext ?? null,
        post.isPartial,
        post.postedAt,
        seenAt,
        seenAt,
      ],
    },
    ...previewSteps(post),
    {
      sql: `
        DELETE FROM x_history
        WHERE (SELECT max_posts FROM x_history_state WHERE id = 1) IS NOT NULL
          AND post_id NOT IN (
            SELECT post_id FROM x_history
            ORDER BY last_seen_at DESC, post_id ASC
            LIMIT COALESCE((SELECT max_posts FROM x_history_state WHERE id = 1), 2147483647)
          )
      `,
      params: [],
    },
  ];
}

/** Classify why Step 1 stopped with 0 changes using Step 0's read-only snapshot. */
export function classifyWriteStopReason(step0Row, reqClearEpoch, reqDeleteEpoch, seenAt) {
  if (!step0Row) return "missing_state";
  if (Number(step0Row.is_duplicate) === 1) return "duplicate";
  if (Number(step0Row.paused) === 1) return "paused";
  if (Number(step0Row.clear_epoch) !== reqClearEpoch) return "stale_clear_epoch";
  if (
    reqDeleteEpoch < Number(step0Row.min_accepted_delete_epoch) ||
    Number(step0Row.is_deleted) === 1
  ) {
    return "deleted_post";
  }
  if (step0Row.retention_cutoff_at && seenAt < String(step0Row.retention_cutoff_at)) {
    return "expired_event";
  }
  return "skipped";
}

/** Fill in late text, attribution or media without counting a view or reviving a deleted post. */
export function buildExpandBodyTransactionSteps({ post, clearEpoch, deleteEpoch }) {
  return [
    {
      onZeroChanges: "stop",
      sql: `
        UPDATE x_history
        SET body = CASE
              WHEN incoming.text IS NOT NULL AND (
                body IS NULL OR (is_partial = 1 AND incoming.partial = 0)
                OR (is_partial = incoming.partial AND length(incoming.text) > length(body))
              ) THEN incoming.text ELSE body END,
            is_partial = CASE
              WHEN incoming.text IS NOT NULL AND (body IS NULL OR incoming.partial = 0)
              THEN incoming.partial ELSE is_partial END,
            quote_handle = COALESCE(incoming.author, quote_handle),
            quote_body = CASE WHEN length(incoming.quote) > COALESCE(length(quote_body), 0)
              THEN incoming.quote ELSE quote_body END,
            quote_url = COALESCE(incoming.link, quote_url),
            repost_context = COALESCE(incoming.context, repost_context)
        FROM (SELECT ? AS text, ? AS partial, ? AS author, ? AS quote, ? AS link, ? AS context) AS incoming
        WHERE post_id = ?
          AND EXISTS (
            SELECT 1 FROM x_history_state
            WHERE id = 1
              AND clear_epoch = ?
              AND paused = 0
              AND ? >= min_accepted_delete_epoch
          )
          AND NOT EXISTS (
            SELECT 1 FROM x_deleted_posts
            WHERE post_id = ? AND deleted_epoch >= ?
          )
      `,
      params: [
        post.body,
        post.isPartial,
        post.quoteHandle ?? null,
        post.quoteBody ?? null,
        post.quoteUrl ?? null,
        post.repostContext ?? null,
        post.postId,
        clearEpoch,
        deleteEpoch,
        post.postId,
        deleteEpoch,
      ],
    },
    ...previewSteps(post),
  ];
}

/** Clear all rows, reset tombstones, bump clear_epoch & delete_epoch, and pause recording. */
export function buildClearAllTransactionSteps() {
  return [
    { sql: "DELETE FROM x_views", params: [] },
    { sql: "DELETE FROM x_history", params: [] },
    { sql: "DELETE FROM x_deleted_posts", params: [] },
    {
      sql: `
        UPDATE x_history_state
        SET clear_epoch = clear_epoch + 1,
            delete_epoch = delete_epoch + 1,
            min_accepted_delete_epoch = delete_epoch + 1,
            paused = 1
        WHERE id = 1
      `,
      params: [],
    },
  ];
}

/** Generic Bottega retention policy descriptor synced with `x_history_state` and `x_deleted_posts`. */
export function buildRetentionPolicyDescriptor({ timeZone, keepDays, maxPosts }) {
  return {
    table: "x_history",
    keyColumn: "post_id",
    timeColumn: "last_seen_at",
    eventsTable: "x_views",
    eventsKeyColumn: "post_id",
    eventsTimeColumn: "seen_at",
    summaryColumns: {
      firstSeenColumn: "first_seen_at",
      lastSeenColumn: "last_seen_at",
      countColumn: "view_count",
    },
    timeZone,
    keepDays: keepDays ?? null,
    maxRows: maxPosts ?? null,
    cutoffSync: {
      stateTable: "x_history_state",
      keepDaysColumn: "keep_days",
      maxRowsColumn: "max_posts",
      cutoffColumn: "retention_cutoff_at",
      deletedTable: "x_deleted_posts",
      deletedEpochColumn: "deleted_epoch",
      deletedAtColumn: "deleted_at",
      minAcceptedEpochColumn: "min_accepted_delete_epoch",
      deleteEpochColumn: "delete_epoch",
      tombstoneRetentionHours: 24,
    },
  };
}

/** Escape LIKE wildcards (`%`, `_`, `\`) safely. */
export function escapeLikeTerm(term) {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** Compute local calendar day UTC bounds `[startUtc, endUtc)` handling 23h/25h DST transitions. */
export function calendarDayUtcRange(nowMs, timeZone, offsetDays = 0) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const localParts = (ms) => {
    const map = {};
    for (const part of formatter.formatToParts(new Date(ms))) {
      if (part.type !== "literal") map[part.type] = Number(part.value);
    }
    return {
      year: map.year,
      month: map.month,
      day: map.day,
      hour: map.hour === 24 ? 0 : map.hour,
      minute: map.minute,
      second: map.second,
    };
  };
  const keyOf = (p) =>
    `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;

  const today = localParts(nowMs);
  const shiftDate = (delta) => {
    const d = new Date(Date.UTC(today.year, today.month - 1, today.day + delta));
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
  };
  const midnightMs = (d) => {
    const targetKey = `${String(d.year).padStart(4, "0")}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;
    const targetAsUtc = Date.UTC(d.year, d.month - 1, d.day, 0, 0, 0, 0);
    let guess = targetAsUtc;
    for (let i = 0; i < 4; i++) {
      const obs = localParts(guess);
      const obsAsUtc = Date.UTC(obs.year, obs.month - 1, obs.day, obs.hour, obs.minute, obs.second, 0);
      const diff = targetAsUtc - obsAsUtc;
      if (diff === 0) break;
      guess += diff;
    }
    while (keyOf(localParts(guess)) < targetKey) guess += 60_000;
    while (keyOf(localParts(guess - 60_000)) === targetKey) guess -= 60_000;
    return guess;
  };

  const start = midnightMs(shiftDate(offsetDays));
  const end = midnightMs(shiftDate(offsetDays + 1));
  return {
    startUtc: new Date(start).toISOString(),
    endUtc: new Date(end).toISOString(),
  };
}

const SEARCH_FIELDS = [
  "h.post_id",
  "h.body",
  "h.quote_body",
  "h.author_name",
  "h.repost_context",
  "'@' || h.handle",
  "'@' || h.quote_handle",
];
const CJK = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/u;

/** Search the whole dataset before paging. Calendar filters use view time, recent posts use publication time. */
export function buildRecallQuery({
  collection = "history",
  account = null,
  search = "",
  filter = "all",
  timeZone = "UTC",
  nowMs = Date.now(),
  countOnly = false,
  limit = 50,
  offset = 0,
}) {
  const terms = search
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0)
    .slice(0, 8);
  const where = [];
  const params = [];

  let fromSql = "FROM x_history AS h";
  let seenExpr = "h.last_seen_at";

  const calendar = filter === "today" || filter === "yesterday";
  if (collection !== "history") {
    const table = libraryTable(collection);
    const opened = collection === "opened";
    const time = opened ? "l.last_opened_at" : "l.saved_at";
    const fuller = preferBody("l", "p");
    fromSql = `FROM (
      SELECT l.post_id,COALESCE(p.url,l.url) url,COALESCE(l.handle,p.handle) handle,
        p.author_name,CASE WHEN ${fuller} THEN l.body ELSE p.body END body,
        p.quote_handle,p.quote_body,p.quote_url,p.repost_context,
        CASE WHEN ${fuller} THEN l.is_partial ELSE p.is_partial END is_partial,p.posted_at,
        ${opened ? "l.first_opened_at" : time} first_seen_at,${time} last_seen_at,
        ${opened ? "l.open_count" : "1"} view_count
      FROM ${table} l LEFT JOIN x_history p ON p.post_id=l.post_id WHERE l.account=?
    ) h`;
    params.push(normalizeAccount(account));
    if (calendar) {
      const { startUtc, endUtc } = calendarDayUtcRange(
        nowMs,
        timeZone,
        filter === "today" ? 0 : -1,
      );
      if (opened) {
        fromSql += ` JOIN (SELECT post_id,max(opened_at) AS opened_at FROM x_open_events
          WHERE account=? AND opened_at>=? AND opened_at<? GROUP BY post_id) o ON o.post_id=h.post_id`;
        params.push(normalizeAccount(account));
        seenExpr = "o.opened_at";
      } else {
        where.push("h.last_seen_at >= ? AND h.last_seen_at < ?");
      }
      params.push(startUtc, endUtc);
    }
  }
  if (calendar && collection === "history") {
    const range = calendarDayUtcRange(nowMs, timeZone, filter === "today" ? 0 : -1);
    fromSql = `
      FROM x_history AS h
      JOIN (
        SELECT post_id, MAX(seen_at) AS seen_at
        FROM x_views
        WHERE seen_at >= ? AND seen_at < ?
        GROUP BY post_id
      ) AS v ON v.post_id = h.post_id
    `;
    params.push(range.startUtc, range.endUtc);
    seenExpr = "v.seen_at";
  } else if (filter === "images" || filter === "videos") {
    where.push("EXISTS (SELECT 1 FROM x_previews WHERE post_id = h.post_id AND kind = ?)");
    params.push(filter === "images" ? "image" : "video");
  } else if (filter === "quotes") {
    where.push("COALESCE(h.quote_handle, h.quote_body, h.quote_url) IS NOT NULL");
  } else if (filter === "reposts") {
    where.push("h.repost_context IS NOT NULL");
  } else if (filter === "last2h") {
    const cutoff = new Date(nowMs - 2 * 60 * 60_000).toISOString();
    const nowIso = new Date(nowMs).toISOString();
    where.push("h.posted_at IS NOT NULL AND h.posted_at >= ? AND h.posted_at <= ?");
    params.push(cutoff, nowIso);
  }

  for (const term of terms) {
    const pattern = `%${escapeLikeTerm(term.toLowerCase())}%`;
    // Rewind ignores whitespace around CJK text such as "用 AI 写作".
    const compact = CJK.test(term);
    const predicates = SEARCH_FIELDS.map((field) => {
      const value = compact ? `REPLACE(REPLACE(${field}, ' ', ''), '　', '')` : field;
      params.push(pattern);
      return `LOWER(${value}) LIKE ? ESCAPE '\\'`;
    });
    where.push(`(${predicates.join(" OR ")})`);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  if (countOnly) return { sql: `SELECT COUNT(*) AS total ${fromSql} ${whereSql}`, params };
  const sql = `
    SELECT
      h.post_id, h.url, h.handle, h.author_name, h.body,
      h.quote_handle, h.quote_body, h.quote_url, h.repost_context,
      h.is_partial, h.posted_at, h.first_seen_at, h.last_seen_at, h.view_count,
      (SELECT data_url FROM x_previews WHERE post_id = h.post_id AND slot = 0) AS avatar,
      (SELECT json_group_array(json_object('kind', kind, 'dataUrl', data_url) ORDER BY slot)
        FROM x_previews WHERE post_id = h.post_id AND slot > 0 HAVING COUNT(*) > 0) AS media,
      ${seenExpr} AS matched_seen_at
    ${fromSql}
    ${whereSql}
    ORDER BY matched_seen_at DESC, h.post_id ASC
    LIMIT ? OFFSET ?
  `.trim();
  params.push(limit, offset);
  return { sql, params };
}
