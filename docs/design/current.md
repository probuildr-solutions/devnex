# Design language: "Current", drawn as "Nexus HUD"

DevNex does not copy an IDE layout: there is no activity bar, file tree, tab strip or bottom panel.

| Idea | What it does |
| --- | --- |
| **Stream** | Every run is a card holding its statement and results, so earlier answers stay on screen. |
| **Composer** | One floating editor at the bottom. Reuse any card or history entry to load it back. |
| **Server hue** | The window takes the colour of the connected server, and each card keeps the colour it ran on. |
| **Atlas** | Databases as chips, tables as cards that unfold into columns, with a filter. |
| **Transaction glow** | An open transaction turns the composer amber until you commit or roll back. |

Shortcuts: `Ctrl+Enter` run, `Ctrl+K` command palette, `Ctrl+B` Atlas.

Tokens are CSS variables in `apps/desktop/renderer/src/styles.css`. Later modules (API Studio, SSH)
should add new card types to the stream rather than new window regions.

## Nexus HUD

DevNex joins databases, APIs and servers, so the window is drawn as the instrument panel of that
junction: one core with three links.

| Element | Where |
| --- | --- |
| **Nexus mark** | A hexagon with three spokes: header and start-up screen (`HudIcons.tsx`). |
| **Scene** | Behind the window: the core, a sign for each studio, a floor grid. The open studio's link is lit, and the packets speed up while something is running (`Nexus.tsx`). |
| **Nexus dial** | Fills an empty stream. Each node shows its live links and switches studio. |
| **Panels** | Two cut corners, two lit brackets and a magenta tick (`.glass`). Dialogs and menus get the same frame. |
| **Card badges** | SQL, HTTP, SOCKET, SHELL, TUNNEL, TRANSFER and ASSIST. AI cards are magenta. |
| **Type** | Bahnschrift for headings, buttons and labels, with system fallbacks. No font is downloaded. |

Rules for new screens:

- Use the classes in `styles.css` (`glass`, `btn`, `ghost`, `field`, `row`, `hud-label`); the shapes come with them.
- The hue still means "which server". Red, amber and magenta keep their own meanings: error, open transaction, AI.
- The scene moves with transforms only, and all motion stops under "reduce motion".
- Cut corners need Chromium's `corner-shape`, which the bundled Electron has.

## Window chrome

Nothing around the page is the system's, except the file open and save dialogs.

| Piece | Where |
| --- | --- |
| **Title bar, menus, window buttons** | `TitleBar.tsx`. The window is frameless; macOS keeps its own top-of-screen menu. |
| **Confirm box for risky actions** | `main/window.ts`: a window drawn by the main process, running no script, so the page cannot answer it. |
| **Delete confirmations** | `confirm.tsx`. Never use `window.confirm`. |
| **Tooltips** | `tooltips.ts` draws any `title` attribute. |
| **Lists, tick boxes, radios, number fields, scrollbars** | `styles.css`; write the plain HTML element. |
| **App icon** | `assets/icon.ico` and `icon.png`, drawn by `scripts/make-icon.cjs`. |

In development builds F12 opens the developer tools.

## Servers

A third position on the header switch. Server pills replace connections, the Atlas becomes the active
session\'s files with transfers underneath, and each shell is a card in the stream. There is no composer:
the terminal is where you type.

## API Studio

Same shape as data work: a **Data | API** switch in the header swaps server pills for environment
pills, the Atlas lists saved requests, and the composer takes a request instead of SQL. Both kinds of
card share one stream, and the window hue follows the selected environment.

## Limits

- The stream keeps the last 30 runs and is not restored after a restart; History keeps the statements.
- The amber state follows the Begin, Commit and Rollback controls. Typing `BEGIN` or `COMMIT` as SQL does not change it.
