# X for Bottega (`bottega-x`)

Browse X inside Bottega Desktop with searchable, local-first reading history.

[![Install to Bottega](https://img.shields.io/badge/Install%20to-Bottega-111111?style=for-the-badge)](https://www.getbottega.app/apps/install/x-reader/)

> **Install link**: `https://www.getbottega.app/apps/install/x-reader/` (or paste this link into Bottega Desktop under **Apps → Install from link**).

## What it does

- **Browse X inside Bottega Desktop**: Uses your shared built-in browser profile. Sign-in stays local and uninstalling this App never signs you out.
- **Opt-in reading history**: Observation stays off until you explicitly allow it. Only visible cards on `/home` are parsed from Bottega's sanitized snapshots (ads, DMs, inputs, and dialogs are excluded).
- **Instant recall**: Search by keywords across post text, quoted posts, author names, and handles; filter by **Today**, **Yesterday**, or **Posted in the last 2 hours** using your dataset's fixed time zone.
- **You own your data**: Saved in a dedicated isolated SQLite database visible in Bottega **Space** (`X Reading History`). Uninstalling the App preserves your history and retention rules.

## Privacy & security

- **Zero external scripts or CDNs**: Everything in a release archive is self-contained static HTML/JS/CSS verified against SHA-256 and strict no-external-script CSP (`connect-src 'none'`).
- **No project, terminal, or AI access**: This App can only read/write its own isolated Space dataset and receive sanitized home-feed card snapshots when you allow recording.
- **Immutable releases**: Releases are published via GitHub Immutable Releases with verified `checksums.json` and whitelist-only packaging.

## Development & release

```bash
npm test
npm run pack:release
```

`npm run pack:release` packages only the static whitelist (`app.json`, `index.html`, `styles.css`, `app.mjs`, `parser.mjs`, `schema.mjs`) into `dist/x-reader-v<version>.zip` and `dist/checksums.json`, verifying zero external script/CDN URLs.

## License

MIT License (see [LICENSE](./LICENSE)). Includes MIT attribution for Rewind for X.
