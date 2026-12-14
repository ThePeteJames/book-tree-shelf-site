# Book Bonsai

A 3D bookshelf of every book Pete has run through the **book tree** method
(Dave Lee's trunk → branches → leaves). Plain HTML/CSS/JS, no build step.

- `index.html`, `styles.css`, `app.js`, `sw.js`, `manifest.webmanifest`: the PWA & offline service worker
- `PWA_FEATURES.md`: capability matrix and iOS/Android/desktop support notes
- `books.json`: **all content lives here**
- `covers/`: local cover images
- `icons/`, `screenshots/`, `apple-touch-icon.png`: SVG masters, maskable/shortcut PNGs, and install screenshots

## Add a book

1. Save a cover to `covers/<id>.jpg`. Open Library works well:
   `curl -L -o covers/<id>.jpg "https://covers.openlibrary.org/b/isbn/<ISBN>-L.jpg?default=false"`
2. Add an object to `books.json` → `books` (copy an existing one). Fields:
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
