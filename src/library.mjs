/**
 * [INPUT]: Confirmed user actions, an explicit account and selected X archive data files.
 * [OUTPUT]: Account-scoped library tables, idempotent archive writes and removal guards.
 * [POS]: Local-only data layer. No account credentials, website requests or script execution.
 * [PROTOCOL]: Update this header when making changes.
 */
const savedTable = (name) => `
  CREATE TABLE ${name} (
    account TEXT NOT NULL, post_id TEXT NOT NULL, url TEXT NOT NULL,
    handle TEXT, body TEXT, saved_at TEXT, source TEXT NOT NULL,
    PRIMARY KEY (account, post_id)
  );
  CREATE INDEX ${name}_by_time ON ${name}(account, saved_at DESC, post_id);`;

export const LIBRARY_MIGRATION = {
  name: "004_x_library",
  tables: [
    { name: "x_opened", description: "Posts opened in this installation, by account." },
    { name: "x_bookmarks", description: "Local bookmarks and archive entries, by account." },
    { name: "x_likes", description: "Local likes and archive entries, by account." },
    { name: "x_open_events", description: "Internal opening times for calendar filters." },
    { name: "x_removed", description: "Local removals that an older archive must not undo." },
  ],
  sql: `
    CREATE TABLE x_opened (
      account TEXT NOT NULL, post_id TEXT NOT NULL, url TEXT NOT NULL,
      handle TEXT, body TEXT, first_opened_at TEXT NOT NULL,
      last_opened_at TEXT NOT NULL, open_count INTEGER NOT NULL,
      PRIMARY KEY (account, post_id)
    );
    CREATE INDEX x_opened_by_time ON x_opened(account, last_opened_at DESC, post_id);
    CREATE TABLE x_open_events (
      event_id TEXT PRIMARY KEY, account TEXT NOT NULL, post_id TEXT NOT NULL, opened_at TEXT NOT NULL,
      FOREIGN KEY (account,post_id) REFERENCES x_opened(account,post_id) ON DELETE CASCADE
        DEFERRABLE INITIALLY DEFERRED
    );
    CREATE INDEX x_open_events_by_post ON x_open_events(account, post_id);
    CREATE INDEX x_opened_dates ON x_open_events(account, opened_at, post_id);
    ${savedTable("x_bookmarks")}
    ${savedTable("x_likes")}
    CREATE TABLE x_removed (
      account TEXT NOT NULL, post_id TEXT NOT NULL, collection TEXT NOT NULL,
      PRIMARY KEY (account, post_id, collection)
    );
  `,
};

export function normalizeAccount(value) {
  const account = typeof value === "string" ? value.trim().replace(/^@/, "").toLowerCase() : "";
  return /^[a-z0-9_]{1,15}$/.test(account) ? account : null;
}

export function libraryTable(collection) {
  if (!["opened", "bookmarks", "likes"].includes(collection)) throw Error("Unknown collection");
  return "x_" + collection;
}

function checkedKey(account, id) {
  if (
    !account ||
    account !== normalizeAccount(account) ||
    typeof id !== "string" ||
    !/^[1-9]\d{0,19}$/.test(id)
  ) {
    throw Error("Invalid account or post");
  }
}

export function postFromPath(path) {
  const match = /^\/([a-z0-9_]{1,15})\/status\/([1-9]\d{0,19})$/i.exec(path);
  if (!match) throw Error("Invalid post");
  return { id: match[2], handle: match[1] === "i" ? null : match[1], url: "https://x.com" + path };
}

export function openSteps({ account, path }, at, eventId, clearEpoch) {
  const { id, url, handle } = postFromPath(path);
  checkedKey(account, id);
  return [
    {
      sql: `INSERT OR IGNORE INTO x_open_events(event_id,account,post_id,opened_at)
        SELECT ?,?,?,? FROM x_history_state WHERE id=1 AND paused=0 AND clear_epoch=?`,
      params: [eventId, account, id, at, clearEpoch],
      onZeroChanges: "stop",
    },
    {
      sql: `INSERT INTO x_opened(account,post_id,url,handle,body,first_opened_at,last_opened_at,open_count)
        VALUES(?,?,?,?,(SELECT body FROM x_history WHERE post_id=?),?,?,1)
        ON CONFLICT(account,post_id) DO UPDATE SET
          handle=COALESCE(excluded.handle,handle),body=COALESCE(excluded.body,body),
          first_opened_at=min(first_opened_at,excluded.first_opened_at),
          last_opened_at=max(last_opened_at,excluded.last_opened_at),open_count=open_count+1`,
      params: [account, id, url, handle, id, at, at],
    },
  ];
}

export function removeSteps(collection, account, id) {
  const table = libraryTable(collection);
  checkedKey(account, id);
  const remove = {
    sql: `DELETE FROM ${table} WHERE account=? AND post_id=?`,
    params: [account, id],
  };
  if (collection === "opened") return [remove];
  return [
    { sql: "INSERT OR IGNORE INTO x_removed VALUES(?,?,?)", params: [account, id, collection] },
    remove,
  ];
}

export function saveSteps({
  collection,
  account,
  id,
  handle,
  body,
  at,
  source,
  saved = true,
  clearEpoch,
}) {
  checkedKey(account, id);
  if (collection !== "bookmarks" && collection !== "likes") throw Error("Invalid collection");
  // Validate the action against the current pause/clear state under the same write lock.
  const guard =
    source === "action"
      ? [
          {
            sql: "UPDATE x_history_state SET paused=paused WHERE id=1 AND paused=0 AND clear_epoch=?",
            params: [clearEpoch],
            onZeroChanges: "stop",
          },
        ]
      : [];
  if (!saved) return [...guard, ...removeSteps(collection, account, id)];
  const table = libraryTable(collection);
  const archive = source === "archive";
  const author = normalizeAccount(handle);
  const url = `https://x.com/${author || "i"}/status/${id}`;
  return [
    ...guard,
    ...(!archive
      ? [
          {
            sql: "DELETE FROM x_removed WHERE account=? AND post_id=? AND collection=?",
            params: [account, id, collection],
          },
        ]
      : []),
    {
      sql: `INSERT INTO ${table}(account,post_id,url,handle,body,saved_at,source)
        SELECT ?,?,?,?,COALESCE(?,(SELECT body FROM x_history WHERE post_id=?)),?,?
        WHERE NOT EXISTS (SELECT 1 FROM x_removed WHERE account=? AND post_id=? AND collection=?)
        ON CONFLICT(account,post_id) DO UPDATE SET
          handle=COALESCE(handle,excluded.handle),
          body=CASE WHEN length(excluded.body)>COALESCE(length(body),0)
                    THEN excluded.body ELSE body END,
          saved_at=${archive ? "COALESCE(saved_at,excluded.saved_at)" : "excluded.saved_at"},
          source=${archive ? "source" : "excluded.source"}`,
      params: [
        account,
        id,
        url,
        author,
        body || null,
        id,
        at || null,
        source,
        account,
        id,
        collection,
      ],
    },
  ];
}

function archiveRows(name, text) {
  const file = /^(like|bookmark|account)s?(?:-part\d+)?\.(?:js|json)$/i.exec(name);
  if (!file) throw Error("Unsupported file");
  const kind = file[1].toLowerCase();
  const raw = text.trim();
  const assignment = /^window\.YTD\.(like|bookmark|account)s?\.part\d+\s*=\s*/.exec(raw);
  if (assignment && assignment[1] !== kind) throw Error("Wrong archive section");
  const rows = JSON.parse(raw.slice(assignment?.[0].length ?? 0).replace(/;\s*$/, ""));
  if (!Array.isArray(rows)) throw Error("Expected an array");
  return { kind, rows };
}

export async function readArchive(files, selectedAccount) {
  let account = normalizeAccount(selectedAccount);
  const records = new Map();
  let bytes = 0;
  for (const file of files) {
    if (!/^(?:like|bookmark|account)s?(?:-part\d+)?\.(?:js|json)$/i.test(file.name)) continue;
    bytes += file.size;
    if (bytes > 128 * 1024 * 1024) throw Error("Archive selection too large");
    const { kind, rows } = archiveRows(file.name, await file.text());
    if (kind === "account") {
      const owner = normalizeAccount(rows[0]?.account?.username);
      if (!owner || rows.length !== 1 || (account && owner !== account))
        throw Error("Wrong account");
      account = owner;
      continue;
    }
    for (const row of rows) {
      const item = row?.[kind] ?? row;
      const id = item?.tweetId ?? item?.tweet_id ?? item?.id_str ?? item?.id ?? item;
      if (typeof id !== "string" || !/^[1-9]\d{0,19}$/.test(id)) continue;
      const key = kind + ":" + id;
      const previous = records.get(key);
      const time = item.savedAt ?? (kind === "like" ? item.likedAt : item.bookmarkedAt);
      const at =
        typeof time === "string" &&
        /^\d{4}-\d\d-\d\dT/.test(time) &&
        Number.isFinite(Date.parse(time))
          ? new Date(time).toISOString()
          : null;
      const body = typeof item.fullText === "string" ? item.fullText.slice(0, 16000) : null;
      records.set(key, {
        collection: kind + "s",
        id,
        body: (previous?.body?.length ?? 0) > (body?.length ?? 0) ? previous.body : body,
        at: at || previous?.at,
        source: "archive",
      });
    }
  }
  if (!account || !records.size) throw Error("Missing account or posts");
  return { account, records: [...records.values()] };
}
