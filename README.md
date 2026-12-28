# X for Bottega (`bottega-x`)

Browse X inside Bottega Desktop with searchable, local-first reading history.

[![Install to Bottega](https://img.shields.io/badge/Install%20to-Bottega-111111?style=for-the-badge)](https://www.getbottega.app/apps/install/x-reader/)

> **Install link**: `https://www.getbottega.app/apps/install/x-reader/` (or paste this link into Bottega Desktop under **Apps → Install from link**).

## What it does

- **Browse X inside Bottega Desktop**: Uses your shared built-in browser profile. Sign-in stays local and uninstalling this App never signs you out.
- **Opt-in reading history**: Observation stays off until you explicitly allow it. Only visible cards on `/home` are parsed from Bottega's sanitized snapshots (ads, DMs, inputs, and dialogs are excluded).
- **Reading history** groups posts by viewing session. Search post text, authors, quoted handles, and repost context. Filter by viewing day, publication in the last two hours, quotes, or reposts. Open a card to read the original without leaving Home.
- **History settings** let you preview a retention rule, clear saved posts, and resume saving after a clear. Existing posts stay in place on upgrade. Only new views can supply repost context.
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

`npm run pack:release` bundles the manifest, allowlisted static files and `LICENSE.txt` into `dist/x-reader-v<version>.zip`. It checks for external scripts and CDN URLs and writes `dist/checksums.json`.

## License

The drawer, icons, session grouping and post cards adapt [Rewind for X](https://github.com/yetone/rewind-for-x/blob/main/content.js) by yetone (source blob `43fe17c969c93d7ecef2cb778cb2eb62ad15ab72`). Both projects use the [MIT License](./LICENSE).
