# Design language: "Current"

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
