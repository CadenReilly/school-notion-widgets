# school-notion-widgets

Central repo for Gumball's custom Notion widgets and assets, served via GitHub Pages at:

**https://cadenreilly.github.io/school-notion-widgets/**

> Note: the GitHub username changed from `Monkeygeneral` to `CadenReilly` (Dec 21, 2026). Old `monkeygeneral.github.io` URLs no longer work; use `cadenreilly.github.io`.

## Live widgets

| File | What it is | Live URL |
| --- | --- | --- |
| `pomodoro.html` | Pomodoro focus timer (embedded on the School dashboard, left column) | https://cadenreilly.github.io/school-notion-widgets/pomodoro.html |
| `right-panel.html` | Spring 2027 countdown + Pomona weather combined panel (right column) | https://cadenreilly.github.io/school-notion-widgets/right-panel.html |
| `countdown.html` | Standalone Spring 2027 countdown (days until Jan 23, 2027) | https://cadenreilly.github.io/school-notion-widgets/countdown.html |
| `weather.html` | Standalone live Pomona weather | https://cadenreilly.github.io/school-notion-widgets/weather.html |
| `index.html` | Landing page linking all widgets | https://cadenreilly.github.io/school-notion-widgets/ |

To embed a widget in Notion, use `/embed` and paste its live URL. Add `?v=2` (or bump the number) to force Notion to reload a cached version after an edit.

## Game menu homepage (`widgets/game-menu/`)

Three widgets for the Notion page **Main Menu - Spring 2027**. Each is one plain HTML file with its fonts built in, so there is nothing to install or build.

| File | What it is | Live URL (works after merging to `main`) | Height it needs: wide / medium / phone |
| --- | --- | --- | --- |
| `title.html` | Title, today's date, countdown or current week, and semester progress | https://cadenreilly.github.io/school-notion-widgets/widgets/game-menu/title.html | 300 / 300 / 270 px |
| `menu.html` | Six main menu buttons | https://cadenreilly.github.io/school-notion-widgets/widgets/game-menu/menu.html | 222 / 308 / 270 px |
| `classes.html` | Four class cards linking to each Course and Noting page | https://cadenreilly.github.io/school-notion-widgets/widgets/game-menu/classes.html | 228 / 409 / 383 px |

- **Preview another day:** add `?date=2027-03-29` to the end of the `title.html` URL.
- **Change the semester dates:** edit the dates at the top of the script in `title.html`. The bar assumes 17 full weeks: 15 class weeks, spring break and finals.
- **Change a link:** edit the `href="..."` in `menu.html` or `classes.html`.
- **Keyboard:** click inside a widget (or Tab into it), then use the arrow keys and Enter. Arrow keys stay inside one widget.
- **Sound** is off until you press the Sound button, and it goes back to off when the page reloads.
- Homework and to-do lists are native Notion views, not widgets, so no private data is in this repo.

## Folder convention

```
/                     Active widgets embedded in Notion (keep existing root .html files here)
/api/                 Vercel serverless functions (not served by GitHub Pages)
/widgets/             Optional home for new widgets (only if existing embeds are not affected)
/assets/              Custom covers, icons, dividers, banners, and other images
  /assets/covers/
  /assets/icons/
  /assets/dividers/
```

**Rule:** do not move or rename the root `.html` files. Live Notion embeds point to those exact URLs and would break.

## Deploying

GitHub Pages publishes from the `main` branch root. Any commit to `main` redeploys automatically, usually within a minute.

## Notes importer (`api/import-notes.js`)

A small, zero-dependency Vercel serverless function. A Notion `/button` → **Send webhook** on a class **Noting** page calls it, and it:

1. Reads the 4 writing areas on that class's Noting page: **Scratchpad**, **Quick Formulas, Commands & Snippets**, **Questions to Ask**, **Ideas & Reminders**.
2. Creates a new row in **Lecture Intake & Notes** titled like `MAT 1250 — Mon, Jan 26, 2027`, dated today (Pacific time), linked to that course, with **Input Type** = `Live Notes` and **Status** = `Raw Dump`. Each non-empty area becomes its own section.
3. Only after the row is saved, clears just those 4 areas and puts back their blank starter layout. Nothing else on the page (button, My Notebook, Quick Links, columns) is touched.
4. If all 4 areas are blank, it does nothing (no empty row).

Endpoint: `https://<your-vercel-project>.vercel.app/api/import-notes`
Opening that URL in a browser (GET) returns `{"ok":true,"service":"school-notion-notes-importer"}` when it is live.

### Environment variables (set in Vercel → Project → Settings → Environment Variables)

| Name | What it is |
| --- | --- |
| `NOTION_TOKEN` | Secret of a Notion **internal integration** that has been added as a connection on all 4 Noting pages and on **Lecture Intake & Notes**. |
| `IMPORT_SECRET` | A long random password you choose. The Notion button sends it as the header `Authorization: Bearer <IMPORT_SECRET>` (or `x-import-secret`). |

Never commit these values to the repo.

### Notion button setup (once per class Noting page)

1. On the Noting page, type `/button`, name it `Import Today's Notes`.
2. Optional: **Add action → Show confirmation**.
3. **Add action → Send webhook**
   - URL: `https://<your-vercel-project>.vercel.app/api/import-notes`
   - Custom header: `Authorization` = `Bearer <IMPORT_SECRET>`
   - Custom header: `X-Course` = `MAT1250`, `MHR3010`, `IBM3012`, or `PLS2010` (matching the page's class)
4. Copy the button to the other 3 Noting pages and change only `X-Course`.

If `X-Course` is missing, the function also accepts the Noting page's ID or the course code in the webhook body.

`vercel.json` only sets a 30-second time limit for the function; it does not change the GitHub Pages widgets.

## Whisper lecture recorder (`recorder.html` + `api/append-transcript.js`)

A free, standalone lecture recorder that runs **Whisper inside your browser** (via Transformers.js). No accounts, no per-minute limits, and audio never leaves your device. Only the finished transcript text is sent to Notion, through `api/append-transcript.js` on the same Vercel project as the notes importer.

### Embed it on each class Noting page

On each **Noting** page, type `/embed` and paste the URL for that class (use your Vercel domain, so the recorder can call the API on the same site):

| Class | Embed URL |
| --- | --- |
| MAT 1250 | `https://<your-vercel-project>.vercel.app/recorder.html?course=MAT1250` |
| MHR 3010 | `https://<your-vercel-project>.vercel.app/recorder.html?course=MHR3010` |
| IBM 3012 | `https://<your-vercel-project>.vercel.app/recorder.html?course=IBM3012` |
| PLS 2010 | `https://<your-vercel-project>.vercel.app/recorder.html?course=PLS2010` |

You can also switch classes with the dropdown inside the recorder.

### How to use it

1. Inside Notion, the embed shows a small card. Click **Open Whisper Recorder ↗** to open a compact recorder window beside Notion (browsers only allow microphone access in a real window, not inside Notion's embed). You can also drop an audio file (for example a recording from your phone) straight onto the card; it is transcribed right there.
2. Pick a model: **Tiny** (fast, ~40 MB, default) or **Base** (more accurate, ~75 MB). The model downloads once and is cached by your browser.
3. Click **Start Recording** (the level bar shows your mic is picking up sound), **Pause / Resume** if needed, then **Stop & Transcribe**. Or use **Upload or drop an audio file** (`.m4a`, `.mp3`, `.wav`, `.webm`, `.ogg`).
4. Review and edit the transcript, optionally add a topic label, then choose:
   - **Send to Noting Page**: adds the transcript under a bold `🎙️ Whisper Transcript — time` header inside that class's **Scratchpad**, so you can tidy it and then press your existing **Import Today's Notes** button.
   - **Save as Lecture Row**: creates a new row in **Lecture Intake & Notes** titled like `MAT 1250 — Mon, Jan 26, 2027`, dated today (Pacific time), linked to the class, with **Input Type** = `Transcript / Audio` and **Status** = `Raw Dump`.
   - **Copy**: copies the transcript to your clipboard.
5. A green message confirms the save and links to the Notion page.

### One-time connection setup

Open **Notion Connection** at the bottom of the recorder and paste your `IMPORT_SECRET` (the same password your Import button uses). It is saved only in that browser. If you open the recorder from GitHub Pages instead of Vercel, also paste the full API address: `https://<your-vercel-project>.vercel.app/api/append-transcript`.

No new environment variables are needed: `api/append-transcript.js` uses the existing `NOTION_TOKEN` and `IMPORT_SECRET`.

Endpoint check: opening `https://<your-vercel-project>.vercel.app/api/append-transcript` in a browser returns `{"ok":true,"service":"school-notion-transcript-uploader"}`.

Long lectures are safe: transcripts are split into paragraphs of at most 1,800 characters and written 100 blocks at a time, within Notion's API limits.
