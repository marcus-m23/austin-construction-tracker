// Early-stage sites: fenced lots that have no building permit yet.
//  - Cleared lots: commercial buildings demolished recently, with nothing new permitted since.
//  - Site plans: approved or in-review site plans whose case name includes a street address.
// Site plans with no street number (e.g. "7th & Pleasant Valley") are skipped on purpose.

import { CENTER, RADIUS_MILES, EARLY_STAGE_MONTHS } from "./config.mjs";
import { milesBetween, cleanDescription } from "./lib.mjs";

const num = (v) => (v === undefined || v === null || v === "" ? NaN : Number(v));
export const normAddr = (a = "") =>
  a.toUpperCase().replace(/\s+(BLDG|UNIT|STE|APT)\b.*$/, "").replace(/\s+/g, " ").trim();

export function monthsAgo(n, from = new Date()) {
  const d = new Date(from);
  d.setMonth(d.getMonth() - n);
  return d;
}

// ---------- Site plans ----------

const DEAD_STATUS = /expired|void|closed|withdrawn|denied|disapproved|inactive|cancel|abort/i;
// Conditional use permits approve a use (a bar, a food truck lot), not construction.
const NOT_CONSTRUCTION = /conditional use|c\.?u\.?p\b/i;

// "Voltera - 2730 Cesar Chavez" + street_name "CESAR CHAVEZ" -> { number: "2730", street: "CESAR CHAVEZ" }
export function sitePlanAddress(c) {
  const street = (c.street_name || "").toUpperCase().trim();
  if (!street) return null;
  const name = (c.case_name || "").toUpperCase();
  const m = name.match(new RegExp(`\\b(\\d{2,5})\\s+(?:[NSEW]\\.?\\s+)?${street.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`));
  return m ? { number: m[1], street } : null;
}

export function liveSitePlan(c, now = new Date()) {
  if (c.case_type && !/site plan/i.test(c.case_type)) return false;
  if (DEAD_STATUS.test(c.status || "")) return false;
  if (NOT_CONSTRUCTION.test(c.case_name || "")) return false;
  const since = monthsAgo(EARLY_STAGE_MONTHS, now);
  // Approved long ago means it has probably been built (or abandoned).
  if (/approved/i.test(c.status || "") && new Date(c.status_date) < since) return false;
  if (new Date(c.application_start_date) < monthsAgo(EARLY_STAGE_MONTHS * 2, now)) return false;
  return Boolean(sitePlanAddress(c));
}

// Case name minus the address, e.g. "Voltera - 2730 Cesar Chavez" -> "Voltera".
// Falls back to "Planned development" when nothing descriptive is left.
const STREET_TYPES = "street|avenue|boulevard|road|drive|lane|place|st|ave|blvd|rd|dr|ln|pl";
export function sitePlanTitle(c) {
  const a = sitePlanAddress(c);
  if (!a) return "Planned development";
  let t = (c.case_name || "")
    .replace(/\(.*?\)|w\/r\b.*$/gi, "")
    .replace(new RegExp(`(\\b\\d{2,5}\\s*(and|&)\\s*)?\\b${a.number}\\b.*?${a.street.replace(/ /g, "\\s+")}(\\s+(${STREET_TYPES})\\b)?\\.?`, "i"), "")
    .replace(/c\.u\.p\.?|\b(site plan|cup|c permit)\b/gi, "")
    .replace(/^[\s\-–:,&]+|[\s\-–:,&]+$|^(and)\b|\b(and)$/gi, "")
    .trim();
  if (t.replace(/[^a-z]/gi, "").length < 4) return "Planned development";
  if (t === t.toUpperCase()) t = t.charAt(0) + t.slice(1).toLowerCase();
  return t.length > 48 ? t.slice(0, 48).replace(/\s+\S*$/, "") + "…" : t;
}

// ---------- Cleared lots ----------

// Demolitions that don't clear a lot: pools, canopies, towers, sheds.
const NOT_A_LOT = /pool|canopy|balcon|press box|tower|\bsign\b|\bshed\b|interior|stair/i;
export const MIN_DEMO_SQFT = 1_500;

// "approximately 7284 sq ft", "3,600-square-foot", "2175sf" -> 7284 / 3600 / 2175 (NaN if none)
export function demoSqft(desc = "") {
  const m = desc.replace(/,/g, "").match(/(\d{3,7})\s*-?\s*(?:sq\.?\s*(?:ft|feet|foot)|square[\s-]*(?:feet|foot)|sf\b|sqft)/i);
  return m ? Number(m[1]) : NaN;
}

export function isCommercialDemo(r, now = new Date()) {
  const sqft = demoSqft(r.description);
  return (
    !NOT_A_LOT.test(r.description || "") &&
    !(sqft < MIN_DEMO_SQFT) &&
    r.work_class === "Demolition" &&
    /^C-/.test(r.permit_class || "") &&
    ["Active", "Final"].includes(r.status_current) &&
    new Date(r.issue_date) >= monthsAgo(EARLY_STAGE_MONTHS, now)
  );
}

// ---------- Combine ----------

const near = (a, b) => milesBetween(a, b) < 0.04; // ~60 m

/**
 * @param sitePlans  raw site plan cases
 * @param geocode    Map "2730|CESAR CHAVEZ" -> { lat, lon, address }
 * @param demos      raw demolition permits
 * @param laterBuilds raw building permits (New/Shell/Addition) at the demo addresses
 * @param existing   features already on the map (building-permit projects)
 */
export function earlyStageFeatures({ sitePlans, geocode, demos, laterBuilds, existing, now = new Date() }) {
  const taken = existing.map((f) => ({
    lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0], addr: normAddr(f.properties.address),
  }));
  const isTaken = (p, addr) => taken.some((t) => (addr && t.addr === addr) || near(t, p));
  const inRadius = (p) => milesBetween(CENTER, p) <= RADIUS_MILES;
  const out = [];

  // Site plans first: they say what is coming.
  const seenPlans = new Set();
  for (const c of sitePlans.filter((c) => liveSitePlan(c, now)).sort((a, b) => (a.status_date < b.status_date ? 1 : -1))) {
    const a = sitePlanAddress(c);
    const g = geocode.get(`${a.number}|${a.street}`);
    if (!g || !inRadius(g)) continue;
    const addr = normAddr(g.address);
    if (seenPlans.has(addr) || isTaken(g, addr)) continue;
    seenPlans.add(addr);
    const approved = /approved/i.test(c.status || "");
    out.push(feature({
      id: c.permit_number || `SP-${c.folderrsn}`,
      lat: g.lat, lon: g.lon, address: g.address,
      title: sitePlanTitle(c),
      stage: approved ? "site-plan-approved" : "site-plan-review",
      date: ((approved ? c.status_date : c.application_start_date) || "").slice(0, 10),
      description: `Site plan: ${c.case_name} (${c.status}).`,
      link: c.link?.url || c.link || "",
    }));
    taken.push({ lat: g.lat, lon: g.lon, addr });
  }

  // Then cleared lots with nothing new permitted since the demolition.
  const builtSince = (d) =>
    laterBuilds.some((b) => normAddr(b.original_address1) === normAddr(d.original_address1) && b.issue_date >= d.issue_date);
  // One pin per site: demolitions that cite the same site plan, or sit within ~80 m, are one lot.
  const demoGroups = [];
  for (const d of demos.filter((d) => isCommercialDemo(d, now))) {
    const p = { lat: num(d.latitude), lon: num(d.longitude) };
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon) || !inRadius(p)) continue;
    if (builtSince(d)) continue;
    const addr = normAddr(d.original_address1);
    if (isTaken(p, addr)) continue;
    const sp = (d.description || "").match(/\bSP-\d{4}-\d{4}/i)?.[0]?.toUpperCase();
    const g = demoGroups.find((g) => (sp && g.sp === sp) || g.rows.some((r) => milesBetween(p, { lat: num(r.latitude), lon: num(r.longitude) }) < 0.05));
    if (g) { g.rows.push(d); g.sp ||= sp; } else demoGroups.push({ p, addr, sp, rows: [d] });
  }
  for (const { addr, ...g } of demoGroups) {
    const latest = g.rows.reduce((a, b) => (b.issue_date > a.issue_date ? b : a));
    out.push(feature({
      id: latest.permit_number,
      lat: g.p.lat, lon: g.p.lon, address: addr,
      title: "Cleared lot",
      stage: "cleared",
      date: latest.issue_date.slice(0, 10),
      description: [...new Set(g.rows.map((r) => cleanDescription(r.description)
        .replace(/\s*(\*{3}|The building shall not).*$/i, "")
        .replace(/\s*\d{4}[\s-]\d{6}\s*DA\b.*$/i, "")
        .replace(/\s*\.{3}$/, "")))].join(" ").slice(0, 400),
      link: latest.link?.url || latest.link || "",
    }));
  }
  return out;
}

function feature({ id, lat, lon, address, title, stage, date, description, link }) {
  return {
    type: "Feature",
    geometry: { type: "Point", coordinates: [lon, lat] },
    properties: { id, title, category: "early", stage, issued: date, description, address: normAddr(address), link },
  };
}
