import {
  CENTER, RADIUS_MILES, MIN_VALUATION, WORK_CLASSES, ACTIVE_STATUS,
  PERMIT_TYPE, EXCLUDE_CLASS_PATTERN, TITLE_MAX_CHARS, MAX_AGE_YEARS,
  PLACEHOLDER_VALUATION, UNKNOWN_VALUE_MIN_SQFT,
} from "./config.mjs";

const num = (v) => (v === undefined || v === null || v === "" ? NaN : Number(v));

export function milesBetween(a, b) {
  const R = 3958.8;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Rough lat/lon box around the radius, used to keep the API query small.
export function boundingBox() {
  const dLat = RADIUS_MILES / 69;
  const dLon = RADIUS_MILES / (69 * Math.cos((CENTER.lat * Math.PI) / 180));
  return {
    minLat: CENTER.lat - dLat, maxLat: CENTER.lat + dLat,
    minLon: CENTER.lon - dLon, maxLon: CENTER.lon + dLon,
  };
}

// Real value of $500K+, or a placeholder value on a sizeable new commercial building.
export function bigEnough(row) {
  const v = num(row.total_job_valuation);
  if (v >= MIN_VALUATION) return true;
  const placeholder = !Number.isFinite(v) || v < PLACEHOLDER_VALUATION;
  return (
    placeholder &&
    row.work_class !== "Remodel" &&
    /^C-/.test(row.permit_class || "") &&
    (num(row.total_new_add_sqft) >= UNKNOWN_VALUE_MIN_SQFT ||
      num(row.housing_units) >= 5 ||
      num(row.number_of_floors) >= 3)
  );
}

export function keep(row) {
  if (row.permittype && row.permittype !== PERMIT_TYPE) return false;
  if (row.status_current !== ACTIVE_STATUS) return false;
  if (!WORK_CLASSES.includes(row.work_class)) return false;
  if (!bigEnough(row)) return false;
  const cutoff = new Date();
  cutoff.setFullYear(cutoff.getFullYear() - MAX_AGE_YEARS);
  if (!row.issue_date || new Date(row.issue_date) < cutoff) return false;
  const lat = num(row.latitude), lon = num(row.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (milesBetween(CENTER, { lat, lon }) > RADIUS_MILES) return false;
  if (EXCLUDE_CLASS_PATTERN && EXCLUDE_CLASS_PATTERN.test(row.permit_class || "")) return false;
  return true;
}

// Austin permit class codes, e.g. "C- 105 Five or More Family Bldgs" -> 105
const classCode = (row) => Number((row.permit_class || "").match(/\d{3}/)?.[0]) || 0;

// Side permits (parking decks, site structures, accessory buildings) rank below the main building.
function primaryScore(row) {
  const code = classCode(row);
  const accessory = /enclosure|dumpster|trash|fence|sign\b|canopy|gas line/i.test(row.description || "");
  const tier = accessory || [321, 329].includes(code) ? 0 : [328, 437].includes(code) ? 1 : 2;
  return [tier, num(row.housing_units) || 0, num(row.number_of_floors) || 0, num(row.total_job_valuation) || 0];
}
const better = (a, b) => {
  const x = primaryScore(a), y = primaryScore(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};

// One pin per site. A project is filed as many permits under one master permit
// (project_id is unique per permit, so it can't be used to group).
export function dedupe(rows) {
  const groups = new Map();
  const keyOfMaster = new Map();
  const addr = (r) =>
    `a:${(r.original_address1 || r.permit_location || r.permit_number).toUpperCase().replace(/\s+(BLDG|UNIT|STE)\b.*$/, "").trim()}`;
  for (const r of rows) {
    const a = addr(r);
    const key = (r.masterpermitnum && keyOfMaster.get(r.masterpermitnum)) || a;
    if (r.masterpermitnum && !keyOfMaster.has(r.masterpermitnum)) keyOfMaster.set(r.masterpermitnum, key);
    const g = groups.get(key) || { rows: [] };
    g.rows.push(r);
    groups.set(key, g);
  }
  return [...groups.values()].map(({ rows: rs }) => {
    const main = rs.reduce((a, b) => (better(b, a) ? b : a));
    const earliest = rs.reduce((d, r) => (r.issue_date < d ? r.issue_date : d), main.issue_date);
    const text = rs.map((r) => `${r.permit_class} ${r.description}`).join(" ");
    return { ...main, issue_date: earliest, _groupText: text, _permits: rs.length };
  });
}

const DESC_RULES = [
  ["hotel", /\bhotel|motel|hospitality|lodging/i],
  ["restaurant", /restaurant|\bbar\b|cafe|café|coffee|brewery|dining|tavern|cocktail/i],
  ["civic", /school|church|worship|hospital|clinic|library|fire station|police|university|college|museum|public project|stadium|arena/i],
  ["retail", /retail|store|shop|grocery|pharmacy|gas station|fuel|bank|salon|gym|fitness|music venue|venue/i],
  ["office", /\boffice/i],
  ["residential", /apartment|multi[\s-]*family|condo|dwelling|townhome|townhouse|housing/i],
];

const CLASS_CATS = {
  103: "residential", 104: "residential", 105: "residential", 106: "mixed-use",
  213: "hotel", 214: "hotel",
  319: "civic", 323: "civic", 325: "civic", 326: "civic",
  324: "office", 327: "retail",
};

export function categorize(row) {
  const all = row._groupText || `${row.permit_class} ${row.description}`;
  const own = `${row.permit_class || ""} ${row.description || ""}`;
  if (/\bmix(ed)?[\s-]*use/i.test(all)) return "mixed-use";
  if (/\bhotel/i.test(all)) return "hotel";
  const byClass = CLASS_CATS[classCode(row)];
  // Stores class covers bars and restaurants too, so let the description refine it.
  if (byClass === "retail" && DESC_RULES[1][1].test(own)) return "restaurant";
  if (byClass) return byClass;
  for (const [cat, re] of DESC_RULES) if (re.test(own)) return cat;
  if (num(row.housing_units) > 1) return "residential";
  return "other";
}

// Strips the city's review boilerplate, e.g. "ePlan: Commercial Expedited Review - [APPROVED] "
export function cleanDescription(d = "") {
  return d
    .replace(/\s+/g, " ")
    .replace(/^.*?expedited review\s*[-:]\s*/i, "")
    .replace(/\[[^\]]*\]\s*/g, "")
    .replace(/\*+[^*]*\*+/g, "")
    .trim();
}

// Free fallback when no API key is set.
export function ruleTitle(description = "") {
  let t = cleanDescription(description)
    .replace(/^(public project\s+)?(new construction of|construction of|construct|build|erect|proposed)\s+(an?|the)?\s*/i, "")
    .replace(/\s*\([\d,]+\s*s\.?f\.?\)/gi, "")
    .replace(/\b(per plans?|see plans?|as per plans?).*$/i, "")
    .split(/[.;:]/)[0]
    .trim();
  if (!t) return "Construction project";
  t = t.charAt(0).toUpperCase() + t.slice(1).toLowerCase();
  if (t.length > TITLE_MAX_CHARS) t = t.slice(0, TITLE_MAX_CHARS).replace(/\s+\S*$/, "") + "…";
  return t;
}

export function toFeature(row, title, category) {
  return {
    type: "Feature",
    geometry: { type: "Point", coordinates: [num(row.longitude), num(row.latitude)] },
    properties: {
      id: row.permit_number,
      title,
      category,
      stage: "building",
      issued: (row.issue_date || "").slice(0, 10),
      description: cleanDescription(row.description).slice(0, 400),
      address: (row.original_address1 || row.permit_location || "").replace(/\s+(BLDG|UNIT|STE)\b.*$/, ""),
      link: row.link?.url || row.link || "",
    },
  };
}
