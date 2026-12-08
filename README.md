# Biyaheng Pampanga

A mobile-first web directory for jeepney routes, terminals and fares in Pampanga. Plain HTML, CSS and JavaScript: no build step, no server.

## What's in this version

| Request | Where to find it |
|---|---|
| **Fares calculated automatically** when a trip is chosen (regular and Student/Senior/PWD, per ride and total) using the LTFRB distance matrix | Route planner cards, and *Signboards & fares → Fare calculator* (pick From/To, nothing to type) |
| **Report a correction has its own tab** | *Report a correction* in the menu |
| **Near me** sets your exact location as the starting point and lets you choose the destination | *Near me* button in the planner |
| **Administrator Module** with full instructions | [`docs/ADMIN_GUIDE.md`](docs/ADMIN_GUIDE.md) and `admin/` |
| **All routes sorted by distance or proximity** | *Signboards & fares → Route signboards → Sort* (also on *Terminals*) |
| **Live traffic and ETA** (Google Maps) | Set `GOOGLE_MAPS_API_KEY` in `config.js` (steps in the guide, section 6) |

## Folder map

```
index.html  style.css  app.js  maps.js  sw.js   the website
config.js                                        the ONLY file you edit to connect everything
stops.csv  routes.csv  settings.csv  advisories.csv   starter data / fallback
data.js                                          offline snapshot (python3 tools/build_data.py)
admin/Code.gs                                    Google Apps Script for the Admin Workbook
admin/templates/                                 CSV + Excel bulk-import templates
docs/ADMIN_GUIDE.md                              step-by-step administrator guide
```

## Try it on your computer

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

Open it through a web server (not by double-clicking `index.html`). GPS and offline mode need `https://` or `localhost`.

## Go live

1. Follow [`docs/ADMIN_GUIDE.md`](docs/ADMIN_GUIDE.md) parts A to C to create the Admin Workbook and paste its URL into `config.js`.
2. Publish the folder with GitHub Pages.
3. (Optional) add a restricted Google Maps key for live traffic.

Without any setup the site already works from the bundled CSV files, with typical (not live) travel times.

## Standards covered

Smart route search and filtering · Map with route visualisation and live traffic/ETA · Terminal and landmark guide · Mobile-first, lightweight (no frameworks; Tailwind and PapaParse CDN downloads removed) · GPS "near me" · LTFRB fare calculator · Service announcements · Admin: route/landmark CRUD, LTFRB fare configurator, report moderation, bulk CSV/Excel import · Offline caching for peak hours · Data accuracy checks.
