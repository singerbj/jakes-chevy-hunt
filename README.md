# Jake's Chevy Hunt

A live board of classic Chevy trucks for sale, ranked by how far under Hagerty fair value they land once shipping and known fixes are counted.

- `index.html`: the whole site (no build step), served by GitHub Pages.
- `data/listings.json`, `data/hunt.json`, `data/photos/`: generated from the listings Google Sheet by `scripts/sheet-sync.ts`.
- `.github/workflows/sync.yml`: runs that script every 6 hours on `ubuntu-slim` and commits only when the data changed. Use **Actions → Sync listings from Sheet → Run workflow** to refresh right away.
