# Design language: "Current", drawn as "Operations"

DevNex does not copy an IDE layout: there is no activity bar, file tree, tab strip or bottom panel.

| Idea | What it does |
| --- | --- |
| **Stream** | Every run is a card holding its statement and results, so earlier answers stay on screen. |
| **Composer** | One floating editor at the bottom. Reuse any card or history entry to load it back. |
| **Atlas** | Databases as chips, tables as cards that unfold into columns, with a filter. A side panel, closed until asked for. |
| **Transaction glow** | An open transaction turns the composer amber until you commit or roll back. |

Shortcuts: `Ctrl+Enter` run, `Ctrl+K` command palette, `Ctrl+B` Atlas.

Tokens are CSS variables in `apps/desktop/renderer/src/styles.css`. Later modules (API Studio, SSH)
should add new card types to the stream rather than new window regions.

## Operations

The window is drawn as an operations terminal: every run is a numbered operation.

| Element | Where |
| --- | --- |
| **Title bar** | See-through, 52px: the core and double-lined wordmark, the current studio and connection in the middle, the time, then palette, theme, side panel and window buttons, spaced apart (`Hud.tsx`). No menu bar. |
| **Scene** | A radar behind the window, with faint movement that names the studio: record streams for Data, requests and replies for API, scrolling terminal lines for Shell. It is decoration, not real traffic, and speeds up while something runs (`Nexus.tsx`). |
| **Reactor** | A doughnut around the core, sliced into Data, API and Files & Shell with even cuts. A slice wraps itself in curved menus: actions, then saved connections, environments or servers, each with `•••` options. Its circles turn in alternating directions, and circuit traces on both sides carry pulses in and out. Its text is set in Bahnschrift, as in Kundriva; the double-lined letters are the logo’s alone (`Reactor.tsx`). The loading screen is its core alone, with a progress ring (`Boot` in `Nexus.tsx`). |
| **Voice core** | A brain inside turning rings on empty screens, and docked in the corner elsewhere while the microphone is on (`VoiceCore.tsx`). |
| **Panels and fields** | As in Kundriva: two cut corners and two lit brackets; panels add a hot tick, and a field’s base line sweeps in on focus (`.glass`, `.field`, `.btn`). Every button has the same two cuts, quiet ones and window buttons with a fainter edge (`.ghost`, `.win-button`). |
| **Operation tags** | Cards are numbered: OP-01 SQL, OP-02 HTTP, and so on. |
| **Loader** | A spinning reticle, a label and a segmented track (`Loader` in `Hud.tsx`). |
| **Type** | Cascadia Mono or Consolas. No font is downloaded. |

Rules for new screens:

- Use the classes in `styles.css` (`glass`, `btn`, `ghost`, `field`, `row`, `hud-label`).
- The whole interface is one blue; connections do not recolour it. Red and amber keep their meanings: error and open transaction.
- Show only real state in readouts; no decorative fake data.
- The scene moves with transforms only, and motion stops under "reduce motion".

## Window chrome

Nothing around the page is the system's, except the file open and save dialogs.

| Piece | Where |
| --- | --- |
| **Window buttons** | DevNex’s own icons at the right end of the title bar. Drag the bar to move the window; macOS keeps its own top-of-screen menu. |
| **Side panel** | Opened by its title bar button or `Ctrl+B`. In Data, pick the database there. Drag its right edge to resize it, or use the arrows on the edge; double-click resets. |
| **Confirm box for risky actions** | `main/window.ts`: a window drawn by the main process, running no script, so the page cannot answer it. |
| **Delete confirmations** | `confirm.tsx`. Never use `window.confirm`. |
| **Tooltips** | `tooltips.ts` draws any `title` attribute. |
| **Lists, tick boxes, radios, number fields** | `styles.css`; write the plain HTML element. |
| **Scrolling** | No scrollbars. A scrolling area takes the `fade-y` class, which fades the content at an edge that has more beyond it. Page Up, Page Down, the arrows, Home and End scroll the run stream. |
| **App icon** | `assets/icon.ico` and `icon.png`, drawn by `scripts/make-icon.cjs`. |

In development builds F12 opens the developer tools.

## Servers

A third studio. Server pills replace connections, the Atlas becomes the active
session\'s files with transfers underneath, and each shell is a card in the stream. There is no composer:
the terminal is where you type.

## API Studio

Same shape as data work: the **Data | API** switch swaps server pills for environment
pills, the Atlas lists saved requests, and the composer takes a request instead of SQL. Both kinds of
card share one stream.

## Limits

- The stream keeps the last 30 runs and is not restored after a restart; History keeps the statements.
- The amber state follows the Begin, Commit and Rollback controls. Typing `BEGIN` or `COMMIT` as SQL does not change it.

The command palette (`Ctrl+K`) carries what a menu bar would: file, edit, view and run actions.

## Voice commands

Started by the voice core, the title bar microphone, the palette or `Ctrl+Shift+Space`. The microphone is off until then.

- Windows speech recognition (`System.Speech`, en-US) runs on this computer in a PowerShell child process (`main/voice.ts`); no audio is sent anywhere. Other systems report that voice is unavailable.
- It only listens for the phrases the app gives it: every palette command (`open data studio`, `send request`, `commit transaction`) and `press <button name>` for buttons on screen.
- With the palette open its commands can still be said, one word being enough.
- Results below 55% confidence are not run; the voice core shows what was heard and how sure it was, or that the sound was too quiet or noisy.
- Buttons that delete or remove are never pressed by voice, a confirm box can only be cancelled by voice, and the database's risky-statement window still needs a click.
