# Austin Construction Tracker

A full-screen map of active major construction within 3 miles of downtown Austin, built from the City of Austin's issued building permits and refreshed daily.

## How it works

- `scripts/refresh.mjs` pulls permits from data.austintexas.gov (dataset `3syk-w9eu`), keeps active building permits for new construction or major remodels at $500K and up inside the radius, drops single-family homes and similar small residential work, merges multiple permits on one site into one pin, picks a category, writes a short title, and saves `public/projects.geojson`.
- It also adds **early-stage sites** (dashed pins, "Early stage" in the filter), for fenced lots that don't have a building permit yet:
  - cleared lots: commercial buildings demolished in the last 2 years (1,500+ sq ft, not pools, towers or canopies) with nothing new permitted at that address since
  - site plans that are approved or in review and whose case name includes a street address. These get their location from other permits at that address. Site plans with only a street name are skipped.
- The city often enters $0 or $1 as a project's value. Those permits are judged by size instead (5,000+ sq ft, 5+ homes or 3+ floors), so big projects with placeholder values still show up.
- `public/index.html` is the whole app: a MapLibre map with OpenFreeMap tiles (free, no key), one pin per project, a detail card, and a category filter.
- `.github/workflows/refresh.yml` runs the refresh every morning and commits the new data. Vercel redeploys on each commit.
- Short titles are cached in `data/titles.json`, so each permit is only titled once.

All tuning lives in `scripts/config.mjs` (radius, value threshold, placeholder values, age limit, early-stage window, the single-family exclusion). Early-stage rules are in `scripts/early.mjs`.

## Run it on your Mac

Needs Node 18 or newer.

```
cd austin-construction-tracker
node scripts/refresh.mjs     # creates public/projects.geojson
npm run dev                  # opens a local server, visit the URL it prints
```

Check the pin count the script prints. Dozens to a few hundred is right. If it's far more, raise `MIN_VALUATION`.

Optional: set `ANTHROPIC_API_KEY` before running for AI-written titles. Without it, titles are trimmed from the permit description.

## Online

The map is published with GitHub Pages. `.github/workflows/refresh.yml` runs every morning (and on demand from the Actions tab → "Refresh and publish" → Run workflow): it pulls the latest permits, commits the new data, and republishes the site. Pushing a code change to `main` republishes without refreshing.

Optional repo secrets (Settings → Secrets and variables → Actions):
- `ANTHROPIC_API_KEY` for AI-written titles on new projects. Without it, new titles are trimmed from the permit text.
- `SOCRATA_APP_TOKEN`, free from data.austintexas.gov, for higher rate limits.

## Things to check on the first real run

- The category rules in `scripts/lib.mjs` are keyword guesses. Scan the pins and fix any that land in the wrong category.
- The single-family exclusion pattern assumes Austin's permit class names contain words like "Single Family" or "Duplex". Confirm against real `permit_class` values.
- "Other" should be a small share. If it's large, add keywords.

## Later

Enrichment layer (project names, renderings, completion dates), a database once that arrives, and public launch prep.
