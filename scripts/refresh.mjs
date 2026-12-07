// Daily job: pull permits -> filter -> dedupe -> categorise -> short titles -> public/projects.geojson
// Run: node scripts/refresh.mjs   (Node 18+, no dependencies)
// Optional env: ANTHROPIC_API_KEY (nicer titles), SOCRATA_APP_TOKEN (higher rate limits)

import { readFile, writeFile, mkdir } from "node:fs/promises";
import {
  DATASET_URL, PERMIT_TYPE, ACTIVE_STATUS, MIN_VALUATION, WORK_CLASSES,
  TITLE_MAX_CHARS, TITLE_MODEL, PLACEHOLDER_VALUATION,
  EARLY_STAGE_MONTHS, SITE_PLAN_DATASET_URL,
} from "./config.mjs";
import { boundingBox, keep, dedupe, categorize, ruleTitle, toFeature, cleanDescription } from "./lib.mjs";
import { earlyStageFeatures, liveSitePlan, sitePlanAddress, sitePlanTitle, monthsAgo, normAddr } from "./early.mjs";

const OUT = new URL("../public/projects.geojson", import.meta.url);
const CACHE = new URL("../data/titles.json", import.meta.url);

const headers = process.env.SOCRATA_APP_TOKEN ? { "X-App-Token": process.env.SOCRATA_APP_TOKEN } : {};
const soql = (s) => s.replace(/'/g, "''");
const day = (d) => d.toISOString().slice(0, 10);

async function query(base, where, { select, order = ":id" } = {}) {
  const rows = [];
  const pageSize = 5000;
  for (let offset = 0; ; offset += pageSize) {
    const url = new URL(base);
    url.searchParams.set("$where", where);
    if (select) url.searchParams.set("$select", select);
    url.searchParams.set("$limit", pageSize);
    url.searchParams.set("$offset", offset);
    url.searchParams.set("$order", order);
    const res = await fetch(url, { headers });
    if (!res.ok) throw new Error(`City API ${res.status}: ${await res.text()}`);
    const page = await res.json();
    rows.push(...page);
    if (page.length < pageSize) break;
  }
  return rows;
}

const inBox = () => {
  const b = boundingBox();
  return `latitude between ${b.minLat.toFixed(5)} and ${b.maxLat.toFixed(5)} AND longitude between ${b.minLon.toFixed(5)} and ${b.maxLon.toFixed(5)}`;
};

// Inputs for early-stage sites: live site plans (+ their locations), recent commercial demolitions,
// and any building permits filed at those demolition addresses since.
async function fetchEarlyStage() {
  const since = day(monthsAgo(EARLY_STAGE_MONTHS * 2));
  const sitePlans = (await query(SITE_PLAN_DATASET_URL, `application_start_date > '${since}'`)).filter((c) => liveSitePlan(c));

  // Site plans have a street name but no coordinates: borrow them from any permit at that address.
  const geocode = new Map();
  const wanted = [...new Map(sitePlans.map((c) => { const a = sitePlanAddress(c); return [`${a.number}|${a.street}`, a]; })).values()];
  for (let i = 0; i < wanted.length; i += 25) {
    const chunk = wanted.slice(i, i + 25);
    const where = `latitude IS NOT NULL AND (${chunk.map((a) => `original_address1 like '${a.number} %${soql(a.street)}%'`).join(" OR ")})`;
    const hits = await query(DATASET_URL, where, { select: "original_address1,latitude,longitude", order: "issue_date DESC" });
    for (const a of chunk) {
      const re = new RegExp(`^${a.number} (?:[NSEW] )?${a.street}\\b`);
      const h = hits.find((x) => re.test(normAddr(x.original_address1)));
      if (h) geocode.set(`${a.number}|${a.street}`, { lat: Number(h.latitude), lon: Number(h.longitude), address: h.original_address1 });
    }
  }

  const demos = await query(DATASET_URL,
    `permittype='BP' AND work_class='Demolition' AND permit_class like 'C-%' AND status_current in ('Active','Final') AND issue_date > '${day(monthsAgo(EARLY_STAGE_MONTHS))}' AND ${inBox()}`);
  const laterBuilds = [];
  const addrs = [...new Set(demos.map((d) => d.original_address1).filter(Boolean))];
  for (let i = 0; i < addrs.length; i += 40) {
    const list = addrs.slice(i, i + 40).map((a) => `'${soql(a)}'`).join(",");
    laterBuilds.push(...await query(DATASET_URL,
      `permittype='BP' AND work_class in ('New','Shell','Addition','Addition and Remodel') AND original_address1 in (${list})`,
      { select: "original_address1,issue_date,work_class" }));
  }
  return { sitePlans, geocode, demos, laterBuilds };
}

async function fetchPermits() {
  const b = boundingBox();
  const where = [
    `permittype='${PERMIT_TYPE}'`,
    `status_current='${ACTIVE_STATUS}'`,
    `(total_job_valuation >= ${MIN_VALUATION} OR total_job_valuation IS NULL OR total_job_valuation < ${PLACEHOLDER_VALUATION})`,
    `work_class in (${WORK_CLASSES.map((w) => `'${w}'`).join(",")})`,
    `latitude between ${b.minLat.toFixed(5)} and ${b.maxLat.toFixed(5)}`,
    `longitude between ${b.minLon.toFixed(5)} and ${b.maxLon.toFixed(5)}`,
  ].join(" AND ");
  return query(DATASET_URL, where, { order: "permit_number" });
}

const BUILD_PROMPT = (max) =>
  `Rewrite this Austin building permit description as a plain title of at most ${max} characters ` +
  `saying what is being built (e.g. "32-story mixed-use tower", "Restaurant fit-out").`;
const SITE_PLAN_PROMPT = (max) =>
  `Rewrite this Austin site plan case name as a plain title of at most ${max} characters saying what is planned ` +
  `(e.g. "Office building", "EV charging site"). If the name says nothing about what is planned, reply "Planned development".`;
const DEMO_PROMPT = (max) =>
  `Rewrite this Austin demolition permit as a plain title of at most ${max} characters saying what was torn down ` +
  `(e.g. "Retail building demolished", "Apartments demolished").`;

async function aiTitle(description, prompt = BUILD_PROMPT) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: TITLE_MODEL,
      max_tokens: 40,
      messages: [{
        role: "user",
        content:
          `${prompt(TITLE_MAX_CHARS)} No address, no permit jargon, no quotes. Reply with the title only.\n\n` +
          cleanDescription(description),
      }],
    }),
  });
  if (!res.ok) throw new Error(`Anthropic ${res.status}`);
  const data = await res.json();
  const t = data.content?.[0]?.text?.trim().replace(/^"|"$/g, "");
  return t && t.length <= TITLE_MAX_CHARS + 10 ? t : null;
}

async function main() {
  const raw = await fetchPermits();
  const projects = dedupe(raw.filter(keep));

  let cache = {};
  try { cache = JSON.parse(await readFile(CACHE, "utf8")); } catch {}

  let generated = 0;
  const features = [];
  for (const row of projects) {
    let title = cache[row.permit_number];
    if (!title) {
      if (process.env.ANTHROPIC_API_KEY) {
        try { title = await aiTitle(row.description || ""); } catch (e) { console.warn(e.message); }
      }
      title ||= ruleTitle(row.description);
      cache[row.permit_number] = title;
      generated++;
    }
    features.push(toFeature(row, title, categorize(row)));
  }

  // Early-stage sites: cleared lots and site plans that have no building permit yet.
  const early = earlyStageFeatures({ ...(await fetchEarlyStage()), existing: features });
  for (const f of early) {
    const p = f.properties;
    if (cache[p.id]) { p.title = cache[p.id]; continue; }
    if (process.env.ANTHROPIC_API_KEY) {
      const prompt = p.stage === "cleared" ? DEMO_PROMPT : SITE_PLAN_PROMPT;
      try { p.title = (await aiTitle(p.description, prompt)) || p.title; } catch (e) { console.warn(e.message); }
    }
    cache[p.id] = p.title;
    generated++;
  }
  features.push(...early);

  // Keep the cache to permits still on the map so it doesn't grow forever.
  const live = new Set(features.map((f) => f.properties.id));
  for (const k of Object.keys(cache)) if (!live.has(k)) delete cache[k];

  await mkdir(new URL("../public/", import.meta.url), { recursive: true });
  await mkdir(new URL("../data/", import.meta.url), { recursive: true });
  await writeFile(OUT, JSON.stringify({
    type: "FeatureCollection",
    updated: new Date().toISOString(),
    features,
  }));
  await writeFile(CACHE, JSON.stringify(cache, null, 1));

  const byCat = features.reduce((m, f) => ((m[f.properties.category] = (m[f.properties.category] || 0) + 1), m), {});
  console.log(`Fetched ${raw.length} permits -> ${features.length} pins incl. ${early.length} early-stage (${generated} new titles)`);
  console.log(byCat);
  if (features.length > 400) console.warn("Over 400 pins: consider raising MIN_VALUATION in scripts/config.mjs");
}

main().catch((e) => { console.error(e); process.exit(1); });
