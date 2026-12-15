# Book Bonsai

A 3D bookshelf of every book Pete has run through the **book tree** method
(Dave Lee's trunk → branches → leaves). An offline-first PWA built with Vite (v58+).

- `index.html`: the page (head metas, static DOM); Vite injects the hashed bundle
- `src/legacy/`: the app code (posture, motion, app, feedback + CSS). The build ships each JS file as its own guarded, minified, hashed classic script in the v57 order (`vite.config.js` legacyScripts); the CSS is linked from `index.html` and bundled into one file
- `src/sw.js`: the service worker (built to `sw.js` at the app root by vite-plugin-pwa, `injectManifest`)
- `public/`: copied unhashed into the build: `books.json` (**all content lives here**), `covers/`, `icons/`, `fonts/`, `audio/`, `explainer/` (promo video + narration), `screenshots/`, `manifest.webmanifest`, `apple-touch-icon.png`, `diag.js`
- `explainer/`: promo sources (script, fonts, references); `scripts/`: export, publish, audio, icons, promo tools
- `tests/parity/`: the Playwright parity suite (`python3 tests/parity/run.py --help`)
- `PWA_FEATURES.md`: capability matrix and iOS/Android/desktop support notes

## Develop and build

```sh
npm ci
npm run dev            # http://localhost:5173 (no service worker in dev)
npm run build          # private app -> www/   (never a folder named dist/build/out on the shared box)
npm run build:public   # public mode -> www/   (private notes stripped, sanitised books.json)
npx vite preview       # serve www/
```

## Add a book

1. Save a cover to `public/covers/<id>.jpg`. Open Library works well:
   `curl -L -o public/covers/<id>.jpg "https://covers.openlibrary.org/b/isbn/<ISBN>-L.jpg?default=false"`
2. Add an object to `public/books.json` → `books` (copy an existing one). Fields:
   - `id` (URL slug, e.g. `#/the-snowball`), `title`, `subtitle`, `author`, `year`, `kind` (`book`, `essay` or `article`; essays and articles get a thin booklet spine; articles may add `publication`, `linkLabel` and a private `pdfLink`)
   - `cover`, `coverCredit`, optional `link`
   - `spine`: `{ bg, fg, accent, width }` (width in px at a 380px-tall shelf; ~25 for a booklet, 50–70 for a book)
   - `theme`: `{ bg, fg, muted, accent, dark }`, the colour that floods the screen when the book opens
   - `trunk`, optional `trunkQuote: { text, by }`
   - `branches`: `[{ short, title, text, leaves: [ "...", "..." ] }]` (3–6 branches; `short` labels the tree node)
   - `recall`, `critique`, `verdict`
3. Deploy: serve the folder statically (e.g. GitHub Pages).

## Dual-screen / foldables

`@media (horizontal-viewport-segments: 2)` uses `env(viewport-segment-*)` to put
the book on the left screen and its tree on the right. The shelf centres the
selected spine in the right-hand screen so it never lands in the hinge.
Vertical folds (laptop posture) stack the book on top and the tree below.
