# X for Bottega (`bottega-x`)

Browse X inside Bottega Desktop with searchable, local-first reading history.

[![Install to Bottega](https://img.shields.io/badge/Install%20to-Bottega-111111?style=for-the-badge)](https://www.getbottega.app/apps/install/x-reader/)

This development version targets Bottega Desktop 0.2.13 with App panels and scoped interaction events. X 1.2.0 requires Desktop 0.2.12.

You can also paste the install link into Bottega Desktop under **Apps → Install from link**.

## What it does

- **Browse X inside Bottega Desktop**: Uses your shared built-in browser profile. Sign-in stays local and uninstalling this App never signs you out.
- **Opt-in reading history**: Observation stays off until you explicitly allow it. Only visible cards on `/home` are parsed from Bottega's sanitized snapshots (ads, DMs, inputs, and dialogs are excluded).
- **Recently seen** groups posts by viewing session. Choose **Opened** next to **All** to find posts whose detail pages you visited with the selected account. You can search by text or author and filter visits by day. Other filters show images, videos, quotes, or reposts. Select a card to read the original without leaving Home.
- **Time filters** sit at the end of the search box. Find posts you saw today or yesterday, or posts published in the last two hours.
- **History settings** let you preview retention rules before applying them. Clearing history pauses recording until you resume. Deleting a post removes its previews. Upgrades keep your history. Older posts can gain previews when you see them again on Home.
- **You own your data**: Saved in a dedicated isolated SQLite database visible in Bottega **Space** (`X Reading History`). Uninstalling the App preserves your history and retention rules.

## The History tab

History opens beside the feed on first use. Use the panel button to collapse it. The panel keeps your search and place while you use browser tabs. Select a post to open a detail page over the feed. Close the detail to return. Command-click or Control-click an external link to use your system browser.

- **Recently seen** keeps your existing Home history. No other lists are inferred from it.
- **Opened posts** records an explicit visit when the requested post appears. It stores the first visit, latest visit and number of opens. Refreshes, previews and media clicks do not count.
- **Bookmarks and Likes** record changes you make to visible posts on Home or a post detail. The control must switch state and stay there. This is a local signal. X can reject a change later. Other devices, unsupported pages and missing account information can leave gaps.

Personal lists are grouped by public username and post ID. Renames are not merged. These groups are local filters. Anyone with access to the dataset can select another username. Clearing reading history pauses recording and removes its previews. Manage each personal list separately. Removing a bookmark or like locally keeps a key to prevent old archives restoring it. Clearing the list removes those keys. Turning off recording leaves saved records in place.

### Add older bookmarks and likes

Open the official list to check X directly, or use **Save or import** to save a post link or ID. The computer where you installed the app stores these records, even when you use the app from another device. For an [X archive](https://help.x.com/en/managing-your-account/how-to-download-your-x-archive), unzip the download yourself. Choose the username and select only available like or bookmark sections from the data folder, such as `like.js` and `bookmark.js`. You can also select `account.js` to check the username. JSON and numbered parts are supported up to 128 MB per selection. The importer parses the data as JSON without executing scripts. It ignores unrelated files and fields. Some archives omit bookmarks, text or dates. Unknown dates stay unknown and do not match date filters.

Closing the import dialog stops further batches. A batch already in progress can finish. Retry an interrupted import to fill in missing records. Repeated imports fill gaps without duplicating posts or treating missing entries as removals. Saving and removing local records never modifies X. Opening an official list does not import it. There is no background paging, polling, API subscription, API key or additional service.

## Privacy & security

- **Local previews.** With your permission, Bottega reads public avatars, images and video covers from `pbs.twimg.com` on visible Home cards. It uses the browser cache when possible. Requests omit cookies and the referrer. The App saves small WebP images and private references for offline viewing. On the same computer and browser profile, Bottega can load sharper pictures and video covers from its bounded local cache. Other devices and evicted entries use the small previews. Clearing history deletes the references. Original media addresses and video files stay outside the App.
- **Self-contained App.** The release includes all scripts and styles. Bottega verifies the archive against its SHA-256 checksum and blocks network requests from the App frame (`connect-src 'none'`).
- **Recording permission.** The host asks again when the observation scope changes. After approval it can send visible Home cards, the public username, opened post paths and confirmed button changes. No credentials, browser tabs or private messages are available to the App.
- **Read-only Base access.** Each of `x_history`, `x_opened`, `x_bookmarks` and `x_likes` needs its own grant. An all-record grant covers all usernames in the selected table. Event logs, removal keys, settings and previews stay private. Revoke Base access separately from recording.
- **Immutable releases**: Releases are published via GitHub Immutable Releases with verified `checksums.json` and whitelist-only packaging.

## Development & release

Run `npm run check` with Node.js 22.16 or later and `unzip`. CI runs the same command on pull requests, pushes to `main`, and manual runs. It runs the tests, builds the ZIP, checks the checksum and recording scope, and links the packaged modules without opening X. Only a version tag triggers publication.

To run the tests or package the App separately, use the following commands.

```bash
npm test
npm run pack:release
```

`npm run pack:release` bundles the manifest, allowlisted static files and `LICENSE.txt` into `dist/x-reader-v<version>.zip`. It checks for external scripts and CDN URLs and writes `dist/checksums.json`.

## License

The drawer, icons, session grouping and post cards adapt [Rewind for X](https://github.com/yetone/rewind-for-x/blob/main/content.js) by yetone (source blob `43fe17c969c93d7ecef2cb778cb2eb62ad15ab72`). Both projects use the [MIT License](./LICENSE).
