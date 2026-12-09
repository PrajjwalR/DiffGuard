# Browser testing: project folder mode

Automated tests cover all three folder methods with fakes (`packages/repo-scan`,
`apps/web/src/App.folder.test.tsx`, `apps/web/src/App.suggest.test.tsx`), and since Stage 4.5
the end-to-end suite (`pnpm e2e`, ADR-044) runs the real app in **Chromium, Firefox, and
WebKit** (Playwright engines), feeding a real temporary folder through the folder input.
Native folder dialogs and Finder drag and drop cannot be automated and still need manual
checks. **Do not claim full support for a browser until its manual row below is verified.**

## Status

| Browser          | Folder method used                          | Status                                                                                                |
| ---------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Chrome (desktop) | Folder picker API (`showDirectoryPicker`)   | ✅ Verified 2026-12-04, Stage 4.3 on 2026-12-05 (real worker and handle; picker dialog not automated) |
| Edge (desktop)   | Folder picker API                           | Not verified (same engine as Chrome)                                                                  |
| Firefox          | Folder input (`webkitdirectory`), drag/drop | Engine ✅ automated (Playwright Firefox 159, 2026-12-07); ⏳ dialog and drag/drop: owner checklist    |
| Safari (macOS)   | Folder input (`webkitdirectory`), drag/drop | Engine ✅ automated (Playwright WebKit 27.2, 2026-12-07, see note); ⏳ real Safari: owner checklist   |
| Mobile browsers  | None (desktop-only notice)                  | Notice covered by automated test                                                                      |

## Automated coverage (Stage 8.12, all three engines)

`pnpm e2e` (60 tests) runs in Chromium, Firefox, and WebKit:

- **Workflows:** compare, review, investigation, multi-file review, repository map and
  requested files, local Git history, GitHub pull requests, folder scan and suggestions, the
  keyboard file tree, secret notices (blocked, confirm, confirmed).
- **Drag and drop:** dropping files onto Related files (added, still checked for secrets) and
  dropping files instead of a folder (explained). A real folder cannot be put into a test's drop
  event; `apps/web/src/repo/folder-access.test.ts` covers folder drops with faked entries.
- **Layouts:** phone (390 px), tablet portrait (768 px) and landscape (1,024 px), desktop
  (1,440 px): no horizontal scrolling; buttons at least 24 × 24 px on tablets.
- **Accessibility:** axe-core WCAG 2.1 A/AA on every main screen and state in both themes;
  best-practice rules (headings, landmarks) in Chromium and WebKit; Firefox runs all rules
  except five that crash Playwright's Firefox (ADR-053). Keyboard-only secret confirmation.
- **Performance:** `pnpm e2e:perf` (10,000-file folder).

## Manual checks that remain (owner)

These need a real browser and a person:

1. Native folder dialogs and Finder drag and drop of a folder: the checklist below, in Firefox
   and Safari.
2. A short screen-reader pass with VoiceOver (Safari) or NVDA (Firefox), about 10 minutes:
   - the headings list shows one "AI Code Change Reviewer" h1, then the steps, findings as h3;
   - **AI provider settings** (public mode): the dialog is announced with its title, the key
     field and "Show key" are named, "The key works: N models available" is read after
     **Check key**, Esc closes it and focus returns to the button;
   - the secret notice and its checkbox are read;
   - "Answered on the second attempt" is read, and the review result is announced.
3. After deploying (`docs/DEPLOYMENT.md`): one review with your own key on the live site.

Record results (browser, version, date, pass/fail per item) in the Status table above.

## Test folder

Create a small folder, e.g. `~/folder-test`, containing:

```
folder-test/
  .gitignore          → contains:  tmp/
  .env                → API_KEY=test
  package.json        → {"name":"folder-test"}
  src/cart.ts         → import { price } from './price'; export const t = price(1);
  src/price.ts        → export const price = (n: number) => n * 2;
  src/db.ts           → const password = "hunter2hunter2";
  tmp/scratch.ts      → x
  node_modules/lib/index.js → module.exports = 1;
```

Expected result in every browser: **4 files can be analyzed** (`package.json`, `src/cart.ts`,
`src/db.ts`, `src/price.ts`), **3 excluded items** (`.env` possibly sensitive, `node_modules/`
dependencies, `tmp/` ignored by .gitignore), **1 file with possible secrets** (`src/db.ts`,
line 1), and **1 .gitignore file applied**.

## Checklist (run in Firefox, then in Safari)

1. Start the app (`pnpm dev`) and open `http://localhost:5173`.
2. Step 2 → **Project folder (preview)**. The privacy text is shown, including the note that
   the browser may ask to "upload" files.
3. Click **Select folder**, pick `folder-test`. If the browser asks to confirm an upload,
   accept. The summary matches the expected result above.
4. Open the browser's network panel: no request other than `/api/health` was made.
5. **Clear folder**: the summary disappears.
6. Drag `folder-test` from Finder onto the drop area: the same summary appears.
7. Drag a single file onto the drop area: an error says to drop a folder.
8. Select a large folder (for example a project with `node_modules` installed): progress is
   shown, **Cancel** stops it and says "Scan cancelled", and the page stays responsive.
9. Switch back to **Add files manually**: adding, pasting, Check context, and Review with AI
   work as before.
10. Manual secret check: paste a file containing `const password = "hunter2hunter2";` → a
    "Possible secret" message and a confirmation checkbox appear; Check context stays
    disabled until it is ticked.
11. Repeat steps 2–3 in the light theme.
12. **File tree (Stage 4.2):** the tree lists `node_modules` (Dependencies, not opened),
    `src`, `tmp` (.gitignore), `.env` (Sensitive), `package.json`. Open `src`, select
    `cart.ts` and then the `src` checkbox: the selection bar shows 3 files with characters and
    estimated tokens, and notes 1 file with possible secrets.
13. Keyboard only: Tab into the tree, use the arrow keys, Right/Left, Space, Enter, Home/End.
    Focus is always visible.
14. Search `price`, click **Select 1 shown**; untick **Show excluded items**; switch to
    **Add files manually** and back: the selection is kept. No request other than
    `/api/health` was made.

15. **Suggestions (Stage 4.3):** type `src/cart.ts` as the file name in Step 1 and select the
    folder: "Suggested related files" lists `src/price.ts` ("Imported by the changed file
    (line 1)"), preselected. Click **Add 1 file to the review**: it appears under Related files
    with a "project folder" badge and shows "In review" in the tree. Still no request other
    than `/api/health`. (Chrome: verified 2026-12-05 by automated browser testing; all three
    engines by `pnpm e2e` on 2026-12-07.)

16. **Repository map (Stage 4.4):** with `src/cart.ts` as the file name, the **Repository map**
    card lists `src/price.ts`; **Show exactly what is sent** shows only paths and relations.
    Untick **Send with the review**: the card says "Off".

**Safari-specific:** In Playwright's WebKit, hidden files (`.gitignore`, `.env`) are not
delivered by the folder input. In real Safari, check step 3: if the summary does **not** say
"1 .gitignore file applied", Safari omits hidden files, so `tmp/` would be scanned (it is still
never sent unless added). Record what you see. Safari's folder input is known to be unreliable in some versions (it may
let you choose individual files). Record the Safari version and what happened.

Record results (browser, version, date, pass/fail per step) in the Status table above.
