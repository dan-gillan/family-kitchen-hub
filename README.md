# Family Kitchen Hub (PWA)

An offline-first Progressive Web App for managing household kitchen stock, 7-day meal planning & batch leftovers, Aldi/Lidl shopping lists, and Gemini AI cooking assistance.

## What Was Enhanced

- **True Offline-First PWA (Zero CDN Dependencies)**
  - Removed the runtime `cdn.tailwindcss.com` dependency and replaced it with a lightweight, self-contained dark design system ([styles.css](./styles.css)) so the app loads instantaneously offline.
  - Added a complete [manifest.webmanifest](./manifest.webmanifest) with custom PNG/SVG icons (`192×192`, `512×512`, `maskable`, and `apple-touch-icon`), Home Screen shortcuts (`Shop`, `Week`, `Stock`, `Add Dish`), and Android Web Share Target support.
  - Added an offline-first Service Worker ([sw.js](./sw.js)) with app-shell precaching and an automatic **Update Available** banner.
  - Added an in-app **Install App** button (Android/Desktop Chrome & Edge) plus iOS Safari Add to Home Screen guidance.
  - Added **Offline Sync Queueing** — edits saved while offline (e.g. in Aldi/Lidl with no signal) queue automatically and push to your Google Sheet the moment you reconnect.
- **Native-Style Mobile Navigation**
  - Bottom tab bar on phones (`Stock`, `Week`, `Shop`, `Recipes`) with live badges (expiring fridge items, planned nights, items left to buy, saved recipes) and safe-area notch padding.
  - Touch-friendly **Move Zone (`⇄`)** modal for moving stock between Fridge, Freezer, Cupboard, and Out of Stock on mobile touchscreens (alongside desktop drag-and-drop).
- **Smarter Aldi / Lidl Shopping List**
  - **Persistent trolley checkboxes** — checked items stay saved offline across app reloads.
  - **Live Trolley Progress Bar** + **✅ Finish Shop & Restock** button that moves purchased items directly back into Fridge/Freezer/Cupboard with fresh timestamps.
- **Upgraded Kitchen Counter Cooking Mode**
  - **Tap-to-tick cooking steps** so you never lose your place.
  - **Auto-detected Step Timers** + quick `+5m / +10m / +15m` countdown timers with an audio chime when done.
  - **Live Batch Scaler** (`0.5x`, `1x`, `2x`) right inside Cook View.
  - **Auto-reacquiring Screen Wake Lock** when switching back to the app.
- **Regulars Bank Upgrades & Data Safety**
  - Live **Search** by dish name or ingredient, plus **Edit** and **Delete** buttons on every recipe.
  - Full HTML escaping & delegated event handling (dishes with apostrophes like *Shepherd's Pie* work cleanly).
  - **Export / Restore JSON Backup** inside **Sync & AI** settings.
  - 100% backwards compatible with your existing `gillanFamilyMealState_v9` local storage, Google Sheet webhook, and `?sync=` Family Setup Link.

## Hosting & Installing on Your Phones (HTTPS Required for PWA)

PWAs require HTTPS (or `localhost` during testing) to register the Service Worker and enable **Install App**:

1. **GitHub Pages (Free, 1 minute)**: Push this folder to a GitHub repository and enable **Settings → Pages → Deploy from branch (`main` / root)**.
2. **Netlify Drop (Free, 10 seconds)**: Drag and drop the `family-kitchen-hub` folder onto [app.netlify.com/drop](https://app.netlify.com/drop).
3. **Cloudflare Pages**: Upload the folder as a direct upload project.

Once hosted on HTTPS:
- **Android (Chrome)**: Open the URL and tap **📲 Install App** in the header.
- **iPhone / iPad (Safari)**: Open the URL, tap **Share (⬆️)**, then **Add to Home Screen**.
