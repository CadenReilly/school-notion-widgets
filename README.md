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
/widgets/             Optional home for new widgets (only if existing embeds are not affected)
/assets/              Custom covers, icons, dividers, banners, and other images
  /assets/covers/
  /assets/icons/
  /assets/dividers/
```

**Rule:** do not move or rename the root `.html` files. Live Notion embeds point to those exact URLs and would break.

## Deploying

GitHub Pages publishes from the `main` branch root. Any commit to `main` redeploys automatically, usually within a minute.
