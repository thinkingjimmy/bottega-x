# X for Bottega (`bottega-x`)

Browse X inside Bottega Desktop with searchable, local-first reading history.

[![Install to Bottega](https://img.shields.io/badge/Install%20to-Bottega-111111?style=for-the-badge)](https://www.getbottega.app/apps/install/x-reader/)

X 1.2.0 requires Bottega Desktop 0.2.12 or later with support for image previews. On Bottega 0.2.11 or earlier, [install X 1.1.0](https://www.getbottega.app/apps/install/x-reader/?version=1.1.0) or keep your existing copy.

You can also paste the install link into Bottega Desktop under **Apps → Install from link**.

## What it does

- **Browse X inside Bottega Desktop**: Uses your shared built-in browser profile. Sign-in stays local and uninstalling this App never signs you out.
- **Opt-in reading history**: Observation stays off until you explicitly allow it. Only visible cards on `/home` are parsed from Bottega's sanitized snapshots (ads, DMs, inputs, and dialogs are excluded).
- **Recently seen** groups posts by viewing session. Search text or authors and filter by images, videos, quotes, or reposts. Select a card or its preview to read the original without leaving Home.
- **Time filters** sit at the end of the search box. Find posts you saw today or yesterday, or posts published in the last two hours.
- **History settings** let you preview retention rules before applying them. Clearing history pauses recording until you resume. Deleting a post removes its previews. Upgrades keep your history. Older posts can gain previews when you see them again on Home.
- **You own your data**: Saved in a dedicated isolated SQLite database visible in Bottega **Space** (`X Reading History`). Uninstalling the App preserves your history and retention rules.

## Privacy & security

- **Local previews.** With your permission, Bottega reads public avatars, images and video covers from `pbs.twimg.com` on visible Home cards. It uses the browser cache when possible. Requests omit cookies and the referrer. The App receives small WebP images and can display them offline. Original media addresses and video files stay outside the App.
- **Self-contained App.** The release includes all scripts and styles. Bottega verifies the archive against its SHA-256 checksum and blocks network requests from the App frame (`connect-src 'none'`).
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
