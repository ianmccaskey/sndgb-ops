# docs — public helper pages and design notes

## Purpose

- GitHub Pages serves this folder from `main` at `https://ianmccaskey.github.io/sndgb-ops/`, and the repository is public: everything committed here is on the open web
- Holds the helper pages the app opens and the design / plan notes behind parts of the app

## Ownership

- `index.html`: the landing page listing the helper pages
- `printer/index.html`: the Niimbot B1 label printer page. The app's Print button opens it by URL (`PRINTER_PAGE_URL` in `src/lib/niimbotPrint.ts`); moving or renaming it breaks printing
- `retheme-and-mobile-plan.md`: the approved "Ops console" theme and mobile plan (`src/index.css` follows it)
- `design-brief-receiving-overview.md`: the design brief for the Receiving per-address overview
- `shipment-emails.md`: why labels link to Shippo Orders, and why the Resend fallback was removed (a missing datasource breaks UI Bakery's sync)

## Local Contracts

- Nothing goes in that may not be public: no member data, keys, credentials, or internal-only guides
- `printer/` keeps its path and its URL contract with `src/lib/niimbotPrint.ts`

## Work Guidance

## Verification

## Child DOX Index

- None
