# reader

This is the Vue 3 and Vite web app for the RSS reader at `/reader`. It lets you read the feeds you follow in newsboat on your phone. Its backend is [reader-gas](https://github.com/freddiefujiwara/reader-gas), which runs on Google Apps Script.

## How it works

- In v2, the browser gets every feed when you open the app or choose Update (`更新`). It saves articles and read status in IndexedDB on the device so it can show them right away.
- Each feed has a saved fetch method (`fetch_mode`). If the browser can fetch a feed directly, it tries that first. For other feeds, it tries url-fetch-gas first. If the first method fails, it tries the other one. reader-gas stores the learned method in its `feeds` sheet and sends it to all devices in the `list` response.
- YouTube feeds use the same format. Their `fetchUrl` points to the reader-gas RSS endpoint (`<exec>?rss=<feedId>`). reader-gas stores and manages the main feed list.
- Read status stays on the device and does not sync to the server. The app imports read status from the v1 server once, on first use.
- v2 still supports stars. The audio picker uses each feed's star settings: mode, item count, and minimum length in seconds.

## Design and sign-in

- The app shares xuexi's design tokens: an off-white background, vermilion as the primary color, and white cards.
- Sign in with Google. reader-gas checks the ID token and creates a session. Only the server checks which accounts are allowed.
- A temporary access link (`#share=<トークン>`) gives you a read-only session. The app removes the token from the URL as soon as it has exchanged it. Read-only users do not see controls for marking articles as read.

## WebMCP tools

The app registers [WebMCP](https://developer.chrome.com/docs/ai/webmcp) tools, so an AI agent in the browser can read and update your feeds without clicking through the screen.

Read tools (read-only). They read only what the app has already loaded and do not call the server.

| Tool | Returns |
| --- | --- |
| `list_feeds` | Followed feeds with category and unread count (optional `category` filter) |
| `list_articles` | Articles, newest first, with short summaries. Filters: `feed_id`, `category`, `unread_only`, `starred_only`, `query`, `limit` (default 20, max 100) |
| `get_article` | One article by `id`, with its full text (trimmed to about 4,000 characters) |

Write tools. They do what the screen does, with the same API calls and the same local updates, and only while the owner is signed in with Google. A read-only share link cannot write, as on the screen.

| Tool | Does |
| --- | --- |
| `mark_article_read` | Marks one article read (or unread with `read: false`), like the read button |
| `mark_all_read` | Marks all unread articles read: everything, one `feed_id` or one `category`. Needs `confirm: true` for 100 or more, like the screen's confirmation |
| `star_article` | Stars or unstars a YouTube article (`set_star`). Starring also asks the home server to extract the audio, like the star button |
| `add_feed` | Adds a feed by `url` (and optional `category`), taking the title from the feed like the add form |
| `update_feed` | Changes a feed's title, category, order and star / past-article / cleanup settings |
| `delete_feed` | Deletes a feed and its articles. Cannot be undone; needs `confirm: true`. YouTube channel feeds are not deleted here |
| `move_feed` | Moves a feed to a `position` in the feed order |
| `update_star_settings` | Changes the global star rule (`mode`, `count`, `min_sec`) |
| `revoke_share_link` | Turns off the current share link. Cannot be undone; needs `confirm: true` |

Before every request, and again after it returns, a write tool checks that the page is still signed in with the same session, that it matches the session saved on this device and that it has not expired. Otherwise it stops with `{ "error": "..." }` and nothing is shown on the screen. Issuing a share link is not a tool, because it would hand the agent a sign-in link.

Feeds are named the same way as on the screen (title, else the feed's host name, else its id). Feed URLs, session tokens and share links are never returned, because a subscription URL can contain a token or password.

The code is in `src/lib/webmcp.js` (shared helper), `src/lib/webmcpTools.js` (read tools) and `src/lib/webmcpWriteTools.js` (write tools). WebMCP is a Chrome origin trial. It works when the WebMCP flag is on in Chrome or after an origin-trial token is added. Other browsers ignore it.

## API URL

At build time, CI replaces `"<API>"` in `src/config.js` with the GitHub secret `API`, which holds the reader-gas /exec URL. This is the same setup as the other apps. If the placeholder is not replaced, `API_URL` is empty and the app shows a setup message.

## Development

```sh
npm install
npm test               # Run unit tests with Vitest
npm run build          # Build for production (dist/, base=/reader/)
npm run build:staging  # Build for staging (dist-staging/, base=/reader/staging/)
npm run test:staging   # Check the deployed staging site with Playwright (e2e/staging.check.js)
```

| Storage | Production | Staging |
| --- | --- | --- |
| Session key in localStorage | `reader:session:v1` | `reader:session:v1:staging` |
| IndexedDB database | `reader:db:v1` | `reader:db:v1:staging` |

## CI

The workflow files are in `.github/workflows/`.

- `node.js.yml` (Node.js CI) runs unit tests and builds on pushes to main and on pull requests. It deploys to production on gh-pages only on pushes to main. The production build also includes the staging build at `dist/staging`.
- `staging.yml` (Deploy Staging Preview) deploys to staging on pushes to other branches. Playwright end-to-end tests must pass.
