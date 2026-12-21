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
