/**
 * [INPUT]: Bottega sandbox SDK (`window.bottega.db`, `window.bottega.browser`), local `./parser.mjs`, and `./schema.mjs`.
 * [OUTPUT]: Rewind search, filters, private preview storage, retention settings, and cleanup controls.
 * [POS]: Entry script for the self-contained X App package running inside Bottega's strict-sandbox iframe.
 * [PROTOCOL]: Update this header when making changes.
 */

import { createSessionViewTracker, meetsVisibilityThreshold, parseXCardEvent } from "./parser.mjs";
import {
  HIDDEN_HELPER_TABLES,
  REPOST_MIGRATION,
  PREVIEW_MIGRATION,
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

import { timeline, timelineLabels, emptyState } from "./rewind.mjs";
import { translator } from "./strings.mjs";

const bottega = window.bottega;
const byId = (id) => document.getElementById(id);
const search = byId("search-input");
const filters = document.querySelectorAll("[data-filter]");
const list = byId("list-container");
const options = byId("options");
const settings = byId("settings-panel");
const rules = byId("rules");
const confirmation = byId("confirm");
const previewBox = byId("retention-preview");
const status = byId("status-banner");
const PAGE = 80;
let locale = "en";
let t = translator(locale);
let activeFilter = "all";
let searchTimer;
let statusTimer;
let revision = 0;
let posts = [];
let pageSize = PAGE;
let savedScroll = 0;
let hasMore = false;
let total = 0;
let pendingRetentionPreview = null;
let browserState;
let datasetTimeZone = "UTC";
let stateCache;
let tracker = createSessionViewTracker({ timeZone: datasetTimeZone });
let writeQueue = Promise.resolve();

function localize(value) {
  locale = value || "en";
  document.documentElement.lang = locale;
  t = translator(locale);
  for (const element of document.querySelectorAll("[data-label]")) {
    element.textContent = t(element.dataset.label);
  }
  for (const element of document.querySelectorAll("[data-placeholder]")) {
    element.placeholder = t(element.dataset.placeholder);
    element.setAttribute("aria-label", element.placeholder);
  }
  for (const element of document.querySelectorAll("[data-hint]")) {
    const hint = t(element.dataset.hint);
    if (element.tagName === "BUTTON") element.title = hint;
    element.setAttribute("aria-label", hint);
  }
  updateFilterLabels();
}

function notify(key) {
  status.textContent = t(key);
  status.hidden = false;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    status.hidden = true;
  }, 3200);
}

async function refreshStateCache() {
  const result = await bottega.db.query(
    "SELECT clear_epoch, delete_epoch, paused, time_zone, keep_days, max_posts FROM x_history_state WHERE id = 1",
    [],
  );
  const [row] = result.rows;
  stateCache = {
    clearEpoch: row.clear_epoch,
    deleteEpoch: row.delete_epoch,
    paused: Boolean(row.paused),
    keepDays: row.keep_days,
    maxPosts: row.max_posts,
  };
  if (row.time_zone && row.time_zone !== datasetTimeZone) {
    datasetTimeZone = row.time_zone;
    tracker = createSessionViewTracker({ timeZone: datasetTimeZone });
  }
}

async function copy(post) {
  const snippet = [
    `@${post.handle}`,
    post.body,
    [post.quote_handle && "@" + post.quote_handle, post.quote_body].filter(Boolean).join(" "),
    post.url,
  ]
    .filter(Boolean)
    .join("\n\n");
  try {
    await navigator.clipboard.writeText(snippet);
    notify("copied");
  } catch {
    // Sandboxed frames may only copy the current selection during a click.
    const previous = document.activeElement;
    const field = document.createElement("textarea");
    field.readOnly = true;
    field.value = snippet;
    field.className = "copy-source";
    document.body.append(field);
    field.select();
    try {
      notify(document.execCommand("copy") ? "copied" : "copyFailed");
    } catch {
      notify("copyFailed");
    } finally {
      field.remove();
      previous?.focus({ preventScroll: true });
    }
  }
}

const actions = {
  copy,
  remove: confirmRemoval,
  open(post, button) {
    button.focus({ preventScroll: true });
    bottega.browser
      .openDetail(`/${post.handle}/status/${post.post_id}`)
      .catch(() => notify("openFailed"));
  },
};

// Bottega keeps the App mounted at 1px wide while the panel is collapsed.
list.addEventListener("scroll", () => {
  if (list.clientWidth > 1) savedScroll = list.scrollTop;
});

function render() {
  const top = list.scrollTop;
  const focused = document.activeElement.closest(".post");
  const visibleTop =
    list.getBoundingClientRect().top + (list.querySelector(".sep")?.offsetHeight || 0);
  const anchor =
    top > 0
      ? Array.from(list.querySelectorAll(".post")).find(
          (row) => row.getBoundingClientRect().bottom > visibleTop,
        )
      : null;
  const anchorY = anchor?.offsetTop;
  byId("count").textContent = total ? String(total) : "";
  byId("clear-history-btn").disabled = !posts.length;
  if (!posts.length) {
    list.replaceChildren(
      emptyState({
        filtered: activeFilter !== "all" || Boolean(search.value.trim()),
        paused: stateCache.paused,
        canRecord: browserState?.capabilities.observe === "granted",
        t,
        reset: () => {
          search.value = "";
          filterBy("all");
          search.focus();
        },
        resume: async () => {
          try {
            await bottega.db.exec("UPDATE x_history_state SET paused = 0 WHERE id = 1", []);
            await refresh();
          } catch {
            notify("saveFailed");
          }
        },
      }),
    );
    return;
  }
  const labels = timelineLabels(locale, datasetTimeZone, t, Date.now());
  const fragment = timeline(posts, labels, t, actions);
  if (hasMore) {
    const more = document.createElement("button");
    more.className = "more";
    more.textContent = t("more");
    more.addEventListener("click", () => {
      more.disabled = true;
      pageSize = posts.length + PAGE;
      void loadPosts(posts.length);
    });
    fragment.append(more);
  }
  list.replaceChildren(fragment);
  const find = (row) => list.querySelector(`[data-id="${CSS.escape(row.dataset.id)}"]`);
  if (focused) find(focused)?.querySelector(".card").focus({ preventScroll: true });
  const nextAnchor = anchor && find(anchor);
  list.scrollTop = nextAnchor ? top + nextAnchor.offsetTop - anchorY : top;
}

async function loadPosts(offset = 0) {
  const current = ++revision;
  if (browserState?.panelOpen === false) return;
  list.setAttribute("aria-busy", "true");
  try {
    const next = posts.slice(0, offset);
    const criteria = {
      search: search.value,
      filter: activeFilter,
      timeZone: datasetTimeZone,
      nowMs: Date.now(),
    };
    let moreAvailable = false;
    // Refresh every page already opened so the current post survives a close and reopen.
    while (next.length < pageSize) {
      const limit = Math.min(PAGE, pageSize - next.length);
      const { sql, params } = buildRecallQuery({
        ...criteria,
        limit: limit + 1,
        offset: next.length,
      });
      const result = await bottega.db.query(sql, params, { limit });
      if (current !== revision || browserState?.panelOpen === false) return;
      next.push(...result.rows);
      moreAvailable = result.hasMore;
      if (!moreAvailable || !result.rows.length) break;
    }
    if (moreAvailable && !offset) {
      const { sql, params } = buildRecallQuery({ ...criteria, countOnly: true });
      const count = await bottega.db.query(sql, params);
      if (current !== revision || browserState?.panelOpen === false) return;
      total = count.rows[0].total;
    } else if (!moreAvailable) {
      total = next.length;
    }
    hasMore = moreAvailable;
    posts = next;
    render();
    if (offset > 0) list.querySelectorAll(".card")[offset]?.focus({ preventScroll: true });
  } catch {
    if (current === revision) showError(() => loadPosts(offset));
  } finally {
    if (current === revision) list.setAttribute("aria-busy", "false");
  }
}

function showError(retry) {
  const button = document.createElement("button");
  button.className = "reset";
  button.textContent = t("retry");
  button.addEventListener("click", retry);
  list.replaceChildren(t("loadFailed"), button);
  list.setAttribute("aria-busy", "false");
}

async function refresh() {
  await refreshStateCache();
  await loadPosts();
}

function enqueueDbWrite(task) {
  writeQueue = writeQueue.then(task).catch(() => {
    notify("saveFailed");
  });
}

function handleObserveEvent(event) {
  if (!event || stateCache.paused) return;
  if (event.kind === "reset") {
    tracker.reset();
    return;
  }
  if (event.kind === "leave") {
    tracker.handleLeave(event.itemKey);
    return;
  }
  if (!meetsVisibilityThreshold(event.visibleHeight, event.itemHeight, event.viewportHeight)) {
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
  });
}

function selectFilter(value) {
  clearTimeout(searchTimer);
  pageSize = PAGE;
  savedScroll = 0;
  activeFilter = value;
  for (const chip of filters) {
    chip.setAttribute("aria-pressed", String(chip.dataset.filter === value));
  }
  updateFilterLabels();
  list.scrollTop = 0;
}

function updateFilterLabels() {
  const time = options.querySelector('[aria-pressed="true"]');
  const all = document.querySelector('[data-filter="all"]');
  all.textContent = time ? time.textContent + " ×" : t("all");
  all.setAttribute("aria-pressed", String(activeFilter === "all" || Boolean(time)));
  if (time) all.setAttribute("aria-label", t("showAll"));
  else all.removeAttribute("aria-label");
}

function filterBy(value) {
  selectFilter(value);
  void loadPosts();
}

search.addEventListener("input", () => {
  revision++;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => filterBy(activeFilter), 140);
});
for (const chip of filters) {
  chip.addEventListener("click", () => {
    if (options.contains(chip)) {
      options.hidePopover();
      byId("options-toggle").focus();
    }
    filterBy(chip.dataset.filter);
  });
}

function resetPreview() {
  pendingRetentionPreview = null;
  previewBox.hidden = true;
  byId("apply-retention-btn").hidden = true;
  byId("preview-retention-btn").hidden = false;
}

byId("settings-toggle").addEventListener("click", () => {
  if (!stateCache) return;
  options.hidePopover();
  resetPreview();
  byId("keep-days-input").value = stateCache.keepDays ?? "";
  byId("max-posts-input").value = stateCache.maxPosts ?? "";
  byId("meta-summary").textContent = t("zone", { zone: datasetTimeZone });
  settings.showModal();
});
for (const close of document.querySelectorAll("[data-close]")) {
  close.addEventListener("click", () => close.closest("dialog").close());
}

rules.addEventListener("input", resetPreview);
rules.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (rules.inert) return;
  rules.inert = true;
  try {
    if (!pendingRetentionPreview) {
      const policy = buildRetentionPolicyDescriptor({
        timeZone: datasetTimeZone,
        keepDays: byId("keep-days-input").valueAsNumber || null,
        maxPosts: byId("max-posts-input").valueAsNumber || null,
      });
      const preview = await bottega.db.previewRetentionPolicy(policy);
      pendingRetentionPreview = { policy, preview };
      previewBox.textContent = t("impact", {
        posts: preview.rowsToDelete,
        views: preview.eventRowsToDelete,
      });
      previewBox.hidden = false;
      byId("preview-retention-btn").hidden = true;
      byId("apply-retention-btn").hidden = false;
      return;
    }
    const { policy, preview } = pendingRetentionPreview;
    await bottega.db.applyRetentionPolicy({
      policy,
      expectedDataVersion: preview.dataVersion,
      expectedDayKey: preview.dayKey,
    });
    settings.close();
    notify("applied");
    await refresh();
  } catch (error) {
    resetPreview();
    const stale = ["conflict", "day_changed"].includes(error?.code?.toLowerCase());
    previewBox.textContent = t(stale ? "stale" : "saveFailed");
    previewBox.hidden = false;
  } finally {
    rules.inert = false;
  }
});

function confirmRemoval(post) {
  byId("confirm-title").textContent = t(post ? "removeTitle" : "clearTitle");
  byId("confirm-body").textContent = post ? post.body || "@" + post.handle : t("clearBody");
  const submit = byId("confirm-delete");
  submit.textContent = t(post ? "delete" : "clear");
  submit.onclick = async () => {
    submit.disabled = true;
    try {
      if (post) {
        await bottega.db.exec("DELETE FROM x_history WHERE post_id = ?", [post.post_id]);
      } else {
        await bottega.db.transaction(buildClearAllTransactionSteps());
        tracker.reset();
        search.value = "";
        selectFilter("all");
      }
      confirmation.close("deleted");
      await refresh();
    } catch {
      byId("confirm-body").textContent = t("saveFailed");
    } finally {
      submit.disabled = false;
    }
  };
  confirmation.showModal();
}
byId("clear-history-btn").addEventListener("click", () => confirmRemoval(null));

async function boot() {
  try {
    const context = await bottega.init();
    localize(context.locale);
    const tables = await bottega.db.tables();
    const history = tables.find((table) => table.name === "x_history");
    if (!history) {
      const metadata = await bottega.db.getMetadata();
      await bottega.db.migrate({
        name: X_MIGRATION_NAME,
        sql: buildInitMigrationSql(metadata?.timeZone || datasetTimeZone),
        tables: X_TABLE_METADATA,
      });
    }
    if (!history?.columns.some((column) => column.name === "repost_context")) {
      await bottega.db.migrate(REPOST_MIGRATION);
    }
    if (!tables.some((table) => table.name === "x_previews")) {
      await bottega.db.migrate(PREVIEW_MIGRATION);
    }
    for (const table of HIDDEN_HELPER_TABLES) {
      if (!tables.find((item) => item.name === table)?.hidden) {
        await bottega.db.setTableVisibility(table, true);
      }
    }
    await refresh();
    bottega.on("localechange", (locale) => {
      localize(locale);
      render();
    });
    bottega.db.subscribe(["x_history", "x_views", "x_history_state", "x_previews"], () => {
      void refresh().catch(() => notify("loadFailed"));
    });
    bottega.browser.onStateChange((next) => {
      const previous = browserState;
      browserState = next;
      if (next.panelOpen && !previous?.panelOpen) {
        list.scrollTop = savedScroll;
        void loadPosts();
      } else if (previous?.detailOpen && !next.detailOpen && next.panelOpen) {
        list.scrollTop = savedScroll;
      } else if (!posts.length && next.capabilities.observe !== previous?.capabilities.observe) {
        render();
      }
    });
    bottega.browser.observe(handleObserveEvent);
  } catch {
    showError(boot);
  }
}

void boot();
