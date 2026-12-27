#!/usr/bin/env node
// PropertyPro.ng scraper → listings_data (asking prices).
//
// The third source named in the data strategy and the only one never built.
// Two sources carried the whole index until now, and both skew the same way —
// toward the premium end — so a third is worth more than more pages of the
// other two.
//
// Politeness rules (non-negotiable):
//   - robots.txt checked 2026-11-03. Listing PATHS are allowed. What it
//     disallows is query parameters: state=, area=, type=, sort=, order=,
//     limit=, min_price=, max_price=, baths=, toilets=, use=, axis=, mode=,
//     header=, poster=, plus /admin, /backend, /links and /thank-you. So this
//     scraper never filters by query string — every narrowing is a path, and
//     the only parameter used is ?page=, which is not disallowed. Re-check if
//     this starts failing.
//   - one request every ~3s with jitter, sequential, never parallel
//   - stores structured facts only: location, type, price, url (for dedupe)
//
// Reads the page's own ld+json rather than its markup. That is both sturdier
// than CSS classes and, by happy accident, the fix for a lesson this project
// already learned twice: the structured block carries the 20 real results and
// omits the promoted ads the markup mixes in beside them.
//
// Usage:
//   node scripts/scrapers/propertypro.mjs                      # priority states
//   node scripts/scrapers/propertypro.mjs --states=lagos --pages=4
//   node scripts/scrapers/propertypro.mjs --dry-run

const BASE = "https://propertypro.ng";
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const THROTTLE_MS = 2500;
const JITTER_MS = 1500;

// Pages of the state feed to read when --pages is not given. The state feed is
// only the seed: its job is to reveal which neighbourhoods exist, which are
// then walked individually below.
const PRIORITY_PAGES = {
  lagos: 6,
  abuja: 5,
  rivers: 3,
  ogun: 3,
  oyo: 3,
  enugu: 2,
  delta: 2,
  edo: 2,
  anambra: 2,
  kaduna: 2,
  "akwa-ibom": 2,
  kano: 2,
  plateau: 2,
  kwara: 2,
  osun: 2,
  ondo: 2,
  imo: 2,
};

// ── env + parsing ─────────────────────────────────────────────────────────────
import { SUPABASE_URL, SERVICE_KEY, startRun, finishRun, requireListings } from "./run-env.mjs";
import {
  titleCase, stateName, slugify, parseItems, annualRent, isResidential,
  propertyType, parseLocation,
} from "./propertypro-parse.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const throttle = () => sleep(THROTTLE_MS + Math.random() * JITTER_MS);

// ── storage ───────────────────────────────────────────────────────────────────
async function insertListings(rows) {
  if (rows.length === 0) return 0;
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/listings_data?on_conflict=source_site,listing_url`,
    {
      method: "POST",
      headers: {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        "Content-Type": "application/json",
        Prefer: "resolution=ignore-duplicates,return=minimal",
      },
      body: JSON.stringify(rows),
    }
  );
  if (!res.ok) throw new Error(`Supabase insert failed (${res.status}): ${await res.text()}`);
  return rows.length;
}

// ── main ──────────────────────────────────────────────────────────────────────
async function main() {
  const args = Object.fromEntries(
    process.argv.slice(2).map((a) => {
      const [k, v] = a.replace(/^--/, "").split("=");
      return [k, v ?? true];
    })
  );
  const dryRun = Boolean(args["dry-run"]);
  const states = args.states ? String(args.states).split(",") : Object.keys(PRIORITY_PAGES);
  const fixedPages = args.pages ? parseInt(String(args.pages), 10) : null;
  const areaPages = args["area-pages"] ? parseInt(String(args["area-pages"]), 10) : 2;
  const maxAreas = args["max-areas"] ? parseInt(String(args["max-areas"]), 10) : 40;
  const skipAreas = Boolean(args["no-areas"]);

  if (!dryRun && (!SUPABASE_URL || !SERVICE_KEY)) {
    console.error("Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY in .env");
    process.exit(1);
  }

  let totalParsed = 0;
  let totalSent = 0;
  let skippedNonAnnual = 0;
  let skippedCommercial = 0;
  const perArea = new Map();

  async function fetchHtml(url, label) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA } });
      if (res.status === 404) {
        console.log(`  · ${label}: no such feed — skipping`);
        return null;
      }
      if (!res.ok) {
        console.error(`  ✗ ${label}: HTTP ${res.status}`);
        return null;
      }
      return await res.text();
    } catch (err) {
      console.error(`  ✗ ${label}: ${err.message}`);
      return null;
    }
  }

  /**
   * Read one feed, page by page.
   *
   * `requireMention` is the guard against the oldest bug in this index. A
   * neighbourhood feed must actually return that neighbourhood's listings; if
   * the site ever starts serving the state feed for an unrecognised path, every
   * row would be filed under a place it has nothing to do with. An unknown slug
   * returns nothing today, which is the safe failure, but this does not rely on
   * that staying true.
   */
  async function harvest(path, label, pages, stateSlug, knownCity, requireMention, towns) {
    for (let page = 1; page <= pages; page++) {
      const url = `${BASE}${path}${page > 1 ? `?page=${page}` : ""}`;
      const html = await fetchHtml(url, `${label} p${page}`);
      if (!html) return;

      const items = parseItems(html);
      if (items.length === 0) {
        console.log(`  · ${label} p${page}: no listings — end of results`);
        return;
      }

      if (requireMention) {
        const hits = items.filter((it) =>
          new RegExp(requireMention.replace(/-/g, "[\\s-]"), "i").test(it.name || "")
        ).length;
        if (hits / items.length < 0.5) {
          console.error(
            `  ✗ ${label} p${page}: only ${hits}/${items.length} mention "${requireMention}" — ` +
              `this feed is not area-specific, discarding`
          );
          return;
        }
      }

      const rows = [];
      for (const it of items) {
        if (!isResidential(it.name)) {
          skippedCommercial++;
          continue;
        }
        const rent = annualRent(it.description);
        if (rent == null) {
          skippedNonAnnual++;
          continue;
        }
        const loc = parseLocation(it.name, stateName(stateSlug));
        if (!loc || !it.url) continue;

        const city = knownCity ?? loc.city;
        rows.push({
          source_site: "propertypro",
          listing_url: it.url.split("?")[0],
          state: loc.state,
          city,
          area_raw: loc.area_raw,
          property_type: propertyType(it.name),
          annual_rent: rent,
          is_outlier: rent < 50_000 || rent > 100_000_000,
        });
        const key = `${loc.state} — ${loc.area_raw}`;
        perArea.set(key, (perArea.get(key) ?? 0) + 1);
        // The state feed is also the discovery pass: PropertyPro links property
        // types from it ("mini-flat", "self-contain") and never places, so the
        // towns have to be read off the listings themselves.
        if (towns && loc.city) towns.add(slugify(loc.city));
      }

      totalParsed += rows.length;
      if (dryRun) {
        console.log(`  ✓ ${label} p${page}: parsed ${rows.length} (dry run)`);
        if (page === 1 && rows[0]) console.log(JSON.stringify(rows[0], null, 2));
      } else {
        totalSent += await insertListings(rows);
        console.log(`  ✓ ${label} p${page}: ${rows.length} listings`);
      }

      await throttle();
    }
  }

  for (const stateSlug of states) {
    const statePages = fixedPages ?? PRIORITY_PAGES[stateSlug] ?? 2;
    console.log(`\n${stateName(stateSlug)}:`);

    // The state feed first. It serves two purposes at once — the listings it
    // returns are worth keeping, and they are the only way to learn which towns
    // exist, so every page of it widens the set of neighbourhoods walked below.
    // Reading towns from one seed page found seven in Lagos; reading them from
    // all six finds far more, and costs one request fewer than fetching a seed
    // separately did.
    const towns = new Set();
    await harvest(
      `/property-for-rent/${stateSlug}`, stateSlug, statePages, stateSlug, null, null, towns
    );

    // Then each town on its own. Breadth beats depth for a representative
    // sample: one page from each of a state's neighbourhoods says far more
    // about the market than ten more pages of the same premium corridor.
    if (!skipAreas) {
      const slugs = [...towns].sort().slice(0, maxAreas);
      console.log(`  ${slugs.length} towns discovered from listings`);
      for (const slug of slugs) {
        await harvest(
          `/property-for-rent/${stateSlug}/${slug}`,
          `${stateSlug}/${slug}`,
          areaPages,
          stateSlug,
          titleCase(slug),
          slug,
          null
        );
      }
    }
  }

  console.log(
    `\nDone. Parsed ${totalParsed}, skipped ${skippedNonAnnual} non-annual and ` +
      `${skippedCommercial} non-residential` +
      `${dryRun ? " (dry run)" : `, sent ${totalSent} (dupes ignored by db)`}.`
  );
  const top = [...perArea.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
  if (top.length) {
    console.log("\nMost-covered areas this run:");
    for (const [area, n] of top) console.log(`  ${String(n).padStart(4)}  ${area}`);
  }

  return { parsed: totalParsed, sent: totalSent };
}

const runId = await startRun("propertypro");
try {
  const summary = requireListings(await main(), "propertypro");
  await finishRun(runId, { ok: true, ...summary });
} catch (err) {
  console.error("Fatal:", err);
  await finishRun(runId, { ok: false, error: err?.message ?? err });
  process.exit(1);
}
