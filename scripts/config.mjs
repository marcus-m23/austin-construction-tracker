// All the knobs live here. Tune these after looking at the first real run.

export const CENTER = { lat: 30.2682, lon: -97.7429 }; // Congress Ave & 6th St
export const RADIUS_MILES = 3;

export const MIN_VALUATION = 500_000;

// The city often enters $0 or $1 as a placeholder value, even on 30-story towers.
// Treat anything under this as "unknown" and judge the permit by size instead
// (5,000+ sq ft added, 5+ homes, or 3+ floors; sq ft is often blank too).
export const PLACEHOLDER_VALUATION = 1_000;
export const UNKNOWN_VALUE_MIN_SQFT = 5_000;

// Austin "Issued Construction Permits" dataset (Socrata)
export const DATASET_URL = "https://data.austintexas.gov/resource/3syk-w9eu.json";

// Building permits only (avoids duplicate pins from electrical/plumbing/mechanical permits)
export const PERMIT_TYPE = "BP";

// New construction and major remodels. "Remodel" only counts as major because of MIN_VALUATION.
export const WORK_CLASSES = ["New", "Shell", "Addition", "Addition and Remodel", "Remodel"];

export const ACTIVE_STATUS = "Active";

// Some permits stay "Active" for decades without being closed out. Hide anything older.
export const MAX_AGE_YEARS = 5;

// Early-stage sites (cleared lots, site plans) count for this many months.
export const EARLY_STAGE_MONTHS = 24;
export const SITE_PLAN_DATASET_URL = "https://data.austintexas.gov/resource/mavg-96ck.json";

// Drops houses, duplexes and home additions (every "R-" residential class, plus
// commercial-filed single/two-family), which are not the cranes-and-fenced-lots
// projects this map is for. Set to null to keep them.
export const EXCLUDE_CLASS_PATTERN = /^R-|single family|two family/i;

export const TITLE_MAX_CHARS = 48;
export const TITLE_MODEL = "claude-haiku-5-5";

export const CATEGORIES = [
  "residential", "office", "retail", "restaurant", "hotel", "mixed-use", "civic", "other",
];
