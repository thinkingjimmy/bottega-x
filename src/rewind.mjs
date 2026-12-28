/**
 * [INPUT]: Saved post rows in view order, dataset time zone, and App actions.
 * [OUTPUT]: Rewind's grouped timeline, accessible post controls, and empty states.
 * [POS]: Drawer adapted from yetone/rewind-for-x content.js (MIT, see LICENSE).
 * [PROTOCOL]: Update this header when making changes.
 */
import { calendarDayUtcRange } from "./schema.mjs";

const SESSION_GAP = 10 * 60 * 1000;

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

function card(post, labels, t, actions) {
  const name = post.author_name || post.handle;
  const posted = Date.parse(post.posted_at);
  const hasQuote = post.quote_handle || post.quote_body || post.quote_url;
  const row = h(
    "article",
    { class: "post", "data-id": post.post_id },
    h(
      "button",
      { type: "button", class: "card" },
      h("span", {
        class: "avatar",
        "aria-hidden": "true",
        text: [...name][0]?.toUpperCase() || "",
      }),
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
          h("span", { class: "handle", text: "@" + post.handle }),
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
              post.quote_handle ? h("b", { text: "@" + post.quote_handle }) : null,
              post.quote_body ? h("span", { dir: "auto", text: post.quote_body }) : null,
            )
          : null,
        post.is_partial || post.view_count > 1
          ? h("span", {
              class: "info",
              text: [
                post.is_partial ? t("partial") : null,
                post.view_count > 1 ? t("views", { n: post.view_count }) : null,
              ]
                .filter(Boolean)
                .join(" · "),
            })
          : null,
      ),
    ),
  );
  const button = row.querySelector(".card");
  const seen = Date.parse(post.matched_seen_at);
  button.title = Number.isFinite(seen)
    ? t("post") + " · " + t("seen", { time: labels.sessionLabel(seen) })
    : t("post");
  button.addEventListener("click", () => actions.open(post, button));
  const controls = h("div", { class: "quick" });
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
