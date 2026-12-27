/**
 * [INPUT]: Bottega sandbox SDK (`window.bottega.db`, `window.bottega.browser`), local `./parser.mjs`, and `./schema.mjs`.
 * [OUTPUT]: Interactive Recently Viewed recall panel, live sanitized card ingestion, atomic retention settings, and cleanup controls.
 * [POS]: Entry script for the self-contained X App package running inside Bottega's strict-sandbox iframe.
 * [PROTOCOL]: Update this header when making changes.
 */

import {
  createSessionViewTracker,
  meetsVisibilityThreshold,
  parseXCardEvent,
} from "./parser.mjs";
import {
  HIDDEN_HELPER_TABLES,
  X_MIGRATION_NAME,
  X_TABLE_METADATA,
  buildClearAllTransactionSteps,
  buildExpandBodyTransactionSteps,
  buildInitMigrationSql,
  buildRecallQuery,
  buildRetentionPolicyDescriptor,
  buildWriteViewTransactionSteps,
  classifyWriteStopReason,
} from "./schema.mjs";

const bottega = window.bottega;

const searchInput = document.getElementById("search-input");
const filterButtons = Array.from(document.querySelectorAll("[data-filter]"));
const settingsToggle = document.getElementById("settings-toggle");
const settingsPanel = document.getElementById("settings-panel");
const metaSummary = document.getElementById("meta-summary");
const keepDaysInput = document.getElementById("keep-days-input");
const maxPostsInput = document.getElementById("max-posts-input");
const previewRetentionBtn = document.getElementById("preview-retention-btn");
const applyRetentionBtn = document.getElementById("apply-retention-btn");
const clearHistoryBtn = document.getElementById("clear-history-btn");
const retentionPreviewBox = document.getElementById("retention-preview");
const statusBanner = document.getElementById("status-banner");
const listContainer = document.getElementById("list-container");

let activeFilter = "all";
let searchQuery = "";
let searchTimer = null;
let datasetTimeZone = "UTC";
let stateCache = {
  clearEpoch: 1,
  deleteEpoch: 1,
  minAcceptedDeleteEpoch: 1,
  paused: 0,
  keepDays: null,
  maxPosts: null,
};
let pendingRetentionPreview = null;
let tracker = createSessionViewTracker({ timeZone: datasetTimeZone });
let writeQueue = Promise.resolve();

function setBanner(text) {
  if (!text) {
    statusBanner.hidden = true;
    statusBanner.textContent = "";
    return;
  }
  statusBanner.hidden = false;
  statusBanner.textContent = text;
}

function formatTimestamp(iso) {
  if (!iso) return "";
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: datasetTimeZone,
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

async function refreshStateCache() {
  const result = await bottega.db.query(
    "SELECT clear_epoch, delete_epoch, min_accepted_delete_epoch, paused, time_zone, keep_days, max_posts FROM x_history_state WHERE id = 1",
    [],
  );
  const row = result.rows?.[0];
  if (!row) return;
  stateCache = {
    clearEpoch: Number(row.clear_epoch ?? 1),
    deleteEpoch: Number(row.delete_epoch ?? 1),
    minAcceptedDeleteEpoch: Number(row.min_accepted_delete_epoch ?? 1),
    paused: Number(row.paused ?? 0),
    keepDays: row.keep_days === null || row.keep_days === undefined ? null : Number(row.keep_days),
    maxPosts: row.max_posts === null || row.max_posts === undefined ? null : Number(row.max_posts),
  };
  if (typeof row.time_zone === "string" && row.time_zone.trim()) {
    datasetTimeZone = row.time_zone.trim();
    tracker = createSessionViewTracker({ timeZone: datasetTimeZone });
  }
  keepDaysInput.value = stateCache.keepDays === null ? "" : String(stateCache.keepDays);
  maxPostsInput.value = stateCache.maxPosts === null ? "" : String(stateCache.maxPosts);
  metaSummary.textContent = `Time zone: ${datasetTimeZone}`;
}

async function loadPosts() {
  const { sql, params } = buildRecallQuery({
    search: searchQuery,
    filter: activeFilter,
    timeZone: datasetTimeZone,
    nowMs: Date.now(),
    limit: 50,
    offset: 0,
  });
  const result = await bottega.db.query(sql, params);
  renderPosts(result.rows ?? []);
}

function renderPosts(rows) {
  const prevScrollTop = listContainer.scrollTop;
  listContainer.textContent = "";
  if (rows.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent =
      searchQuery.trim().length > 0
        ? "No matching posts found."
        : "No posts recorded yet. Browse your X Home timeline with recording enabled.";
    listContainer.appendChild(empty);
    return;
  }

  for (const row of rows) {
    const card = document.createElement("article");
    card.className = "post-card";

    const meta = document.createElement("div");
    meta.className = "post-meta";

    const author = document.createElement("span");
    author.className = "post-author";
    author.textContent = row.author_name || `@${row.handle}`;
    meta.appendChild(author);

    const handle = document.createElement("span");
    handle.className = "muted";
    handle.textContent = `@${row.handle}`;
    meta.appendChild(handle);

    const seen = document.createElement("span");
    seen.className = "muted";
    seen.textContent = `· Seen ${formatTimestamp(row.matched_seen_at || row.last_seen_at)}`;
    meta.appendChild(seen);

    if (Number(row.view_count) > 1) {
      const views = document.createElement("span");
      views.className = "badge";
      views.textContent = `${row.view_count} views`;
      meta.appendChild(views);
    }

    if (Number(row.is_partial) === 1) {
      const partial = document.createElement("span");
      partial.className = "badge";
      partial.textContent = "Partial";
      meta.appendChild(partial);
    }
    card.appendChild(meta);

    if (row.body) {
      const body = document.createElement("p");
      body.className = "post-body";
      body.textContent = row.body;
      card.appendChild(body);
    }

    if (row.quote_body || row.quote_handle) {
      const quote = document.createElement("div");
      quote.className = "quote-box";
      quote.textContent = [row.quote_handle ? `@${row.quote_handle}` : "", row.quote_body || ""]
        .filter(Boolean)
        .join(": ");
      card.appendChild(quote);
    }

    const actions = document.createElement("div");
    actions.className = "post-actions";

    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "btn";
    openBtn.textContent = "Open post";
    openBtn.addEventListener("click", async () => {
      try {
        const path = `/${row.handle}/status/${row.post_id}`;
        await bottega.browser.openDetail(path);
      } catch (err) {
        setBanner(err?.message || "Could not open post detail.");
      }
    });
    actions.appendChild(openBtn);

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "btn btn-ghost";
    copyBtn.textContent = "Copy snippet";
    copyBtn.addEventListener("click", async () => {
      const snippet = [
        `${row.author_name || row.handle} (@${row.handle})`,
        row.body || "",
        row.url,
      ]
        .filter(Boolean)
        .join("\n");
      try {
        await navigator.clipboard.writeText(snippet);
        copyBtn.textContent = "Copied";
        window.setTimeout(() => {
          copyBtn.textContent = "Copy snippet";
        }, 1500);
      } catch {
        setBanner("Could not copy to clipboard.");
      }
    });
    actions.appendChild(copyBtn);

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn btn-danger";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", async () => {
      try {
        await bottega.db.exec("DELETE FROM x_history WHERE post_id = ?", [row.post_id]);
        await refreshStateCache();
        await loadPosts();
      } catch (err) {
        setBanner(err?.message || "Could not delete post.");
      }
    });
    actions.appendChild(delBtn);

    card.appendChild(actions);
    listContainer.appendChild(card);
  }
  listContainer.scrollTop = prevScrollTop;
}

function enqueueDbWrite(task) {
  writeQueue = writeQueue.then(task).catch((err) => {
    setBanner(err?.message || "Could not save reading history.");
  });
}

function handleObserveEvent(event) {
  if (!event) return;
  if (event.kind === "reset") {
    tracker.reset();
    return;
  }
  if (event.kind === "leave") {
    tracker.handleLeave(event.itemKey);
    return;
  }
  if (
    !meetsVisibilityThreshold(
      event.visibleHeight,
      event.itemHeight,
      event.viewportHeight,
    )
  ) {
    return;
  }
  const parsed = parseXCardEvent(event);
  if (!parsed) return;

  const decision = tracker.handleCard(event.itemKey, parsed, Date.now());
  if (decision.action === "ignore") return;

  if (decision.action === "expand") {
    const clearEpoch = stateCache.clearEpoch;
    const deleteEpoch = stateCache.deleteEpoch;
    enqueueDbWrite(async () => {
      await bottega.db.transaction(
        buildExpandBodyTransactionSteps({ post: decision.post, clearEpoch, deleteEpoch }),
      );
    });
    return;
  }

  const eventId =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const clearEpoch = stateCache.clearEpoch;
  const deleteEpoch = stateCache.deleteEpoch;

  enqueueDbWrite(async () => {
    const tx = await bottega.db.transaction(
      buildWriteViewTransactionSteps({
        eventId,
        post: decision.post,
        seenAt: decision.seenAt,
        clearEpoch,
        deleteEpoch,
      }),
    );
    if (tx.stoppedAt === 1) {
      const step0Row = tx.results?.[0]?.rows?.[0];
      const reason = classifyWriteStopReason(step0Row, clearEpoch, deleteEpoch, decision.seenAt);
      if (reason === "stale_clear_epoch" || reason === "deleted_post" || reason === "paused") {
        await refreshStateCache();
      }
      return;
    }
    await loadPosts();
  });
}

function parseOptionalPositiveInt(inputEl) {
  const raw = inputEl.value.trim();
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) return null;
  return n;
}

async function previewRetention() {
  const keepDays = parseOptionalPositiveInt(keepDaysInput);
  const maxPosts = parseOptionalPositiveInt(maxPostsInput);
  const policy = buildRetentionPolicyDescriptor({
    timeZone: datasetTimeZone,
    keepDays,
    maxPosts,
  });
  const preview = await bottega.db.previewRetentionPolicy({ policy });
  pendingRetentionPreview = { policy, preview };
  retentionPreviewBox.hidden = false;
  retentionPreviewBox.textContent = `Preview (${preview.dayKey}): will delete ${preview.rowsToDelete} posts and ${preview.eventRowsToDelete} view records.`;
  applyRetentionBtn.hidden = false;
}

async function applyRetention() {
  if (!pendingRetentionPreview) return;
  const { policy, preview } = pendingRetentionPreview;
  try {
    await bottega.db.applyRetentionPolicy({
      policy,
      expectedDataVersion: preview.dataVersion,
      expectedDayKey: preview.dayKey,
    });
    pendingRetentionPreview = null;
    retentionPreviewBox.hidden = true;
    applyRetentionBtn.hidden = true;
    setBanner("Retention rule updated.");
    await refreshStateCache();
    await loadPosts();
  } catch (err) {
    if (err?.code === "CONFLICT" || err?.code === "DAY_CHANGED") {
      setBanner("Data or date changed while confirming. Preview refreshed.");
      await previewRetention();
      return;
    }
    setBanner(err?.message || "Could not apply retention rule.");
  }
}

async function clearAllHistory() {
  await bottega.db.transaction(buildClearAllTransactionSteps());
  await refreshStateCache();
  await loadPosts();
  setBanner("History cleared and recording paused.");
}

searchInput.addEventListener("input", () => {
  searchQuery = searchInput.value;
  window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => {
    void loadPosts();
  }, 140);
});

for (const btn of filterButtons) {
  btn.addEventListener("click", () => {
    activeFilter = btn.dataset.filter || "all";
    for (const candidate of filterButtons) {
      candidate.classList.toggle("active", candidate === btn);
    }
    void loadPosts();
  });
}

settingsToggle.addEventListener("click", () => {
  settingsPanel.hidden = !settingsPanel.hidden;
});
previewRetentionBtn.addEventListener("click", () => {
  void previewRetention().catch((err) => setBanner(err?.message || "Preview failed."));
});
applyRetentionBtn.addEventListener("click", () => {
  void applyRetention();
});
clearHistoryBtn.addEventListener("click", () => {
  void clearAllHistory().catch((err) => setBanner(err?.message || "Could not clear history."));
});

async function boot() {
  if (!bottega?.db) {
    setBanner("Bottega SDK is unavailable.");
    return;
  }
  try {
    const metadata = await bottega.db.getMetadata();
    if (metadata?.timeZone) {
      datasetTimeZone = metadata.timeZone;
      tracker = createSessionViewTracker({ timeZone: datasetTimeZone });
    }
    await bottega.db.migrate({
      name: X_MIGRATION_NAME,
      sql: buildInitMigrationSql(datasetTimeZone),
      tables: X_TABLE_METADATA,
    });
    for (const table of HIDDEN_HELPER_TABLES) {
      await bottega.db.setTableVisibility({ table, hidden: true });
    }
    await refreshStateCache();
    await loadPosts();

    if (typeof bottega.db.subscribe === "function") {
      bottega.db.subscribe(["x_history", "x_views", "x_history_state"], () => {
        void refreshStateCache().then(() => loadPosts());
      });
    }
    if (bottega.browser && typeof bottega.browser.observe === "function") {
      bottega.browser.observe(handleObserveEvent);
    }
  } catch (err) {
    setBanner(err?.message || "Could not initialize X Reading History.");
  }
}

void boot();
