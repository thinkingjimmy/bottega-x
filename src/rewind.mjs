/**
 * [INPUT]: Saved post rows in view order, dataset time zone, and App actions.
 * [OUTPUT]: History filter transitions, timeline, local media, accessible post controls and empty states.
 * [POS]: Drawer adapted from yetone/rewind-for-x content.js (MIT, see LICENSE).
 * [PROTOCOL]: Update this header when making changes.
 */
import { isPreview, isPreviewRef } from "./parser.mjs";
import { calendarDayUtcRange } from "./schema.mjs";

const SESSION_GAP = 10 * 60 * 1000;
const timeFilters = new Set(["today", "yesterday", "last2h"]);

// Opened shares the history filter row but reads account-specific visits.
export function nextFilter(collection, current, choice) {
  if (choice === "opened") {
    return { collection: "opened", filter: timeFilters.has(current) ? current : "all" };
  }
  // The first chip clears the date before it becomes All again.
  const clearTime = choice === "all" && timeFilters.has(current);
  if (collection === "opened" && !timeFilters.has(choice) && !clearTime) {
    return { collection: "history", filter: choice };
  }
  return { collection, filter: choice };
}

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else el.setAttribute(k, v);
  }
  for (const k of kids) if (k) el.append(k);
  return el;
}

function icon(name) {
  const namespace = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(namespace, "svg");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(namespace, "use");
  use.setAttribute("href", "#" + name);
  svg.append(use);
  return svg;
}

export function timelineLabels(locale, timeZone, t, now) {
  const format = (options) => new Intl.DateTimeFormat(locale, { ...options, timeZone });
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "narrow" });
  const clock = format({ hour: "2-digit", minute: "2-digit" });
  const dayFmt = format({ month: "short", day: "numeric" });
  const yearFmt = format({ year: "numeric", month: "short", day: "numeric" });
  const year = format({ year: "numeric" });
  const today = Date.parse(calendarDayUtcRange(now, timeZone).startUtc);
  const yesterday = Date.parse(calendarDayUtcRange(now, timeZone, -1).startUtc);

  function posted(ts) {
    const s = Math.round((ts - now) / 1000);
    if (s > -60) return rtf.format(0, "second");
    if (s > -3600) return rtf.format(Math.round(s / 60), "minute");
    if (s > -86400) return rtf.format(Math.round(s / 3600), "hour");
    return (year.format(ts) === year.format(now) ? dayFmt : yearFmt).format(ts);
  }

  function sessionLabel(ts) {
    const day = ts >= today ? t("today") : ts >= yesterday ? t("yesterday") : dayFmt.format(ts);
    return `${day} ${clock.format(ts)}`;
  }

  function startsSession(previous, current) {
    return (
      previous === null ||
      previous - current > SESSION_GAP ||
      yearFmt.format(previous) !== yearFmt.format(current)
    );
  }

  return { posted, sessionLabel, startsSession };
}

function thumbnail(src, fallback, ref, readThumbnail) {
  if (!isPreview(src)) return fallback;
  const img = h("img", { src, loading: "lazy", alt: "" });
  img.addEventListener("error", () => {
    if (img.src !== src) img.src = src;
    else img.replaceWith(fallback);
  });
  if (readThumbnail && isPreviewRef(ref)) {
    // Native lazy loading keeps full-size reads out of the initial history query.
    img.addEventListener("load", async () => {
      if (!img.isConnected) return;
      try {
        const detail = await readThumbnail(ref);
        if (img.isConnected && typeof detail === "string" &&
            /^data:image\/(?:png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(detail)) {
          img.src = detail;
        }
      } catch {
        // Keep the inline preview when the local cache is unavailable.
      }
    }, { once: true });
  }
  return img;
}

function showPhoto(source, t) {
  const close = h("button", { class: "icon", "aria-label": t("close") }, icon("close"));
  const photo = h("img", { src: source.src, alt: t("image") });
  const view = h("dialog", { class: "photo-view", "aria-label": t("image") }, close, photo);
  // The inline version can finish loading before the encrypted preview is available.
  const update = () => {
    photo.src = source.src;
  };
  source.addEventListener("load", update);
  view.addEventListener("click", (event) => {
    if (event.target === photo) view.classList.toggle("actual");
    else view.close();
  });
  view.addEventListener("close", () => {
    source.removeEventListener("load", update);
    view.remove();
  });
  document.body.append(view);
  view.showModal();
}

function mediaGrid(raw, t, readThumbnail) {
  if (!raw) return null;
  let items;
  try {
    items = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(items)) return null;
  const cells = items.slice(0, 4)
    .filter((item) => ["video", "image", "card"].includes(item?.kind))
    .map(({ kind, dataUrl }) => {
      const [src, ref] = typeof dataUrl === "string" ? dataUrl.split("#") : [];
      return { kind, dataUrl: src, ref };
    });
  if (!cells.length) return null;
  if (!cells.some(({ dataUrl }) => isPreview(dataUrl))) {
    const kinds = new Set(cells.map((item) => item.kind));
    return h(
      "span",
      { class: "media-label" },
      icon(kinds.has("video") ? "play" : "image"),
      [...kinds].map((kind) => t(kind)).join(" · "),
    );
  }
  const singlePhoto = cells.length === 1 && cells[0].kind === "image";
  return h(
    "span",
    { class: singlePhoto ? "media n1 single-photo" : "media n" + cells.length },
    ...cells.map(({ kind, dataUrl, ref }) =>
      h(
        "span",
        { class: kind === "image" ? "cell photo" : "cell", role: "img", "aria-label": t(kind) },
        thumbnail(dataUrl, kind === "video" ? "" : icon("image"), ref, readThumbnail),
        kind === "video" ? h("span", { class: "play" }, icon("play")) : null,
      ),
    ),
  );
}

function card(post, labels, t, actions) {
  const name = post.author_name || post.handle || t("idOnly", { id: post.post_id });
  const posted = Date.parse(post.posted_at);
  const hasQuote = post.quote_handle || post.quote_body || post.quote_url;
  const row = h(
    "article",
    { class: "post", "data-id": post.post_id },
    h(
      "button",
      { type: "button", class: "card" },
      h(
        "span",
        { class: "avatar", "aria-hidden": "true" },
        thumbnail(post.avatar, [...name][0]?.toUpperCase() || ""),
      ),
      h(
        "span",
        { class: "body" },
        post.repost_context
          ? h("span", { class: "ctx" }, icon("repost"), post.repost_context)
          : null,
        h(
          "span",
          { class: "meta" },
          h("b", { class: "name", dir: "auto", text: name }),
          post.handle ? h("span", { class: "handle", text: "@" + post.handle }) : null,
          Number.isFinite(posted)
            ? h("time", {
                class: "ago",
                datetime: post.posted_at,
                text: "· " + labels.posted(posted),
              })
            : null,
        ),
        post.body ? h("span", { class: "text", dir: "auto", text: post.body }) : null,
        hasQuote
          ? h(
              "span",
              { class: "quote" },
              h("b", {
                text: post.quote_handle
                  ? t("quotedAuthor", { handle: post.quote_handle })
                  : t("quotedPost"),
              }),
              post.quote_body ? h("span", { dir: "auto", text: post.quote_body }) : null,
            )
          : null,
        mediaGrid(post.media, t, actions.readThumbnail),
        actions.collection === "opened"
          ? h("span", { class: "opens", text: t("openings", { n: post.view_count }) })
          : null,
      ),
    ),
  );
  const button = row.querySelector(".card");
  const seen = Date.parse(post.matched_seen_at);
  button.setAttribute(
    "aria-description",
    [
      t("post"),
      Number.isFinite(seen) ? t("seen", { time: labels.sessionLabel(seen) }) : null,
      post.is_partial ? t("partial") : null,
      post.view_count > 1 ? t("views", { n: post.view_count }) : null,
    ]
      .filter(Boolean)
      .join(" · "),
  );
  button.addEventListener("click", (event) => {
    if (event.target.matches(".photo img")) return showPhoto(event.target, t);
    if (!event.target.closest(".avatar,.media,.media-label")) actions.open(post, button);
  });
  const controls = h("div", { class: "quick" });
  const photos = row.querySelectorAll(".photo img");
  for (const [index, photo] of photos.entries()) {
    const single = photos.length === 1;
    const label = single ? t("image") : t("image") + " " + (index + 1) + "/" + photos.length;
    const open = h(
      "button",
      { class: "icon", title: label, "aria-label": label },
      single ? icon("image") : document.createTextNode(String(index + 1)),
    );
    open.addEventListener("click", () => showPhoto(photo, t));
    controls.append(open);
  }
  for (const [action, glyph] of [
    ["copy", "copy"],
    ["remove", "trash"],
  ]) {
    const label = t(action);
    const control = h(
      "button",
      { class: "icon " + action, title: label, "aria-label": label },
      icon(glyph),
    );
    control.addEventListener("click", () => actions[action](post));
    controls.append(control);
  }
  row.append(controls);
  return row;
}

export function timeline(rows, labels, t, actions) {
  const frag = document.createDocumentFragment();
  let last = null;
  for (const post of rows) {
    const seen = Date.parse(post.matched_seen_at);
    if (Number.isFinite(seen)) {
      if (labels.startsSession(last, seen)) {
        frag.append(h("div", { class: "sep", text: labels.sessionLabel(seen) }));
      }
      last = seen;
    }
    if (!Number.isFinite(seen) && last !== undefined) {
      frag.append(h("div", { class: "sep", text: t("unknown") }));
      last = undefined;
    }
    frag.append(card(post, labels, t, actions));
  }
  return frag;
}

export function emptyState({ filtered, paused, canRecord, t, reset, resume }) {
  const note = h(
    "div",
    { class: "note", role: "status" },
    icon(filtered ? "magnify" : "rewind"),
    h("h2", { text: t(filtered ? "noMatch" : paused ? "paused" : "empty") }),
  );
  if (filtered || paused) {
    const action = h("button", { class: "reset", text: t(filtered ? "showAll" : "resume") });
    action.addEventListener("click", filtered ? reset : resume);
    note.append(action);
  } else {
    note.append(h("p", { text: t(canRecord ? "closeToRecord" : "browse") }));
  }
  return note;
}
