// Tests for the PropertyPro parsers.
//
// Every title below is a real one captured from the live site on 2026-11-03.
// The scraper reads the page's own ld+json, so what it actually has to get
// right is turning those titles and descriptions into a location, a type and
// an annual rent — and refusing the ones that are not residential annual lets.

import { test } from "node:test";
import assert from "node:assert/strict";

// Plain JavaScript on purpose — the scrapers are standalone .mjs scripts so
// they can run in CI with no build step. tsconfig's allowJs means TypeScript
// still infers and checks their signatures from here.
import * as pp from "../scripts/scrapers/propertypro-parse.mjs";

// ─── property type ───────────────────────────────────────────────────────────

test("a flat with a bedroom count keeps that count", () => {
  assert.equal(pp.propertyType("2 bedroom Flat Apartment in Ikate Lekki Lagos | x"), "2 Bedroom flat");
  assert.equal(pp.propertyType("3 bedroom Flat Apartment in Yaba Lagos | x"), "3 Bedroom flat");
  assert.equal(pp.propertyType("1 bedroom Flat Apartment in Ikoyi Lagos | x"), "1 Bedroom flat");
});

test("four bedrooms and up collapse into one bucket, as the index already does", () => {
  assert.equal(pp.propertyType("4 bedroom Flat Apartment in Ologolo Lekki Lagos | x"), "4+ bedroom");
  assert.equal(pp.propertyType("6 bedroom Flat Apartment in Ikoyi Lagos | x"), "4+ bedroom");
});

test("a house is never filed as a flat, whatever its bedroom count", () => {
  // The bug the first dry run caught. "3 bedroom house ... Abraham Adesanya
  // Estate" came back as "3 Bedroom flat". A house costs considerably more than
  // a flat with the same rooms, so one mislabel pours house prices into every
  // flat band it lands in — the same failure as mixing self-cons with duplexes.
  for (const title of [
    "3 bedroom House in Abraham Adesanya Estate Ajah Lagos | x",
    "3 bedroom Terraced Duplex, House in Abraham Adesanya Estate Ajah Lagos | x",
    "2 bedroom Detached Duplex, House in Ologolo Lekki Lagos | x",
    "4 bedroom Semi-Detached Duplex, House in Ikate Lekki Lagos | x",
    "5 bedroom Bungalow, House in Ikorodu Lagos | x",
  ]) {
    assert.equal(pp.propertyType(title), "Duplex / Bungalow", title);
  }
});

test("self-contained and mini flats are recognised before anything else", () => {
  assert.equal(pp.propertyType("Self Contain, Flat Apartment in Yaba Lagos | x"), "Self-contained");
  assert.equal(pp.propertyType("Studio Apartment, Flat Apartment in Ikoyi Lagos | x"), "Self-contained");
  assert.equal(pp.propertyType("Mini Flat, Flat Apartment in Badore Ajah Lagos | x"), "Mini flat");
  assert.equal(pp.propertyType("1 bedroom mini flat Flat Apartment in Mushin Lagos | x"), "Mini flat");
});

test("an unrecognisable type is left null rather than guessed", () => {
  assert.equal(pp.propertyType("Something Unusual in Yaba Lagos | x"), null);
  assert.equal(pp.propertyType(""), null);
});

// ─── residential filter ──────────────────────────────────────────────────────

test("commercial listings in the rent feed are excluded", () => {
  // They really are mixed in: "Office Space, Commercial Property" appears in
  // the ordinary Lagos rent feed. A commercial lease sitting in the same band
  // as a two-bedroom would wreck every median it touched.
  assert.equal(pp.isResidential("Office Space, Commercial Property in Ogba Lagos | x"), false);
  assert.equal(pp.isResidential("Warehouse, Commercial Property in Apapa Lagos | x"), false);
});

test("flats and houses are kept", () => {
  assert.equal(pp.isResidential("2 bedroom Flat Apartment in Ikate Lekki Lagos | x"), true);
  assert.equal(pp.isResidential("3 bedroom Terraced Duplex, House in Ajah Lagos | x"), true);
  assert.equal(pp.isResidential("Mini Flat, Flat Apartment in Mushin Lagos | x"), true);
});

// ─── annual rent ─────────────────────────────────────────────────────────────

test("an annual rent is read from the description", () => {
  assert.equal(
    pp.annualRent("Rent 2 bedroom Flat Apartment for rent at ₦5,000,000/year. More text."),
    5_000_000
  );
  assert.equal(pp.annualRent("... at ₦47,200,000/year ..."), 47_200_000);
});

test("anything not quoted per year is skipped, never converted", () => {
  // A price per month here is a short let, not a flat let cheaply, so unlike
  // the Jiji scraper nothing is multiplied up into an annual figure.
  for (const d of [
    "... at ₦350,000/month ...",
    "... at ₦45,000/day ...",
    "... at ₦120,000/week ...",
    "... at ₦5,000,000/sqm ...",
  ]) {
    assert.equal(pp.annualRent(d), null, d);
  }
});

test("a description with no price yields nothing", () => {
  assert.equal(pp.annualRent("Contact the agent for the price"), null);
  assert.equal(pp.annualRent(""), null);
  assert.equal(pp.annualRent(null), null);
});

// ─── location ────────────────────────────────────────────────────────────────

test("the neighbourhood and the town are separated, state stripped", () => {
  const cases: [string, string, string][] = [
    ["2 bedroom Flat Apartment in Ikate Lekki Lagos | x", "Ikate", "Lekki"],
    ["2 bedroom Flat Apartment in Magodo Gra Phase 1 Ojodu Lagos | x", "Magodo Gra Phase 1", "Ojodu"],
    ["3 bedroom House in Abraham Adesanya Estate Ajah Lagos | x", "Abraham Adesanya Estate", "Ajah"],
    ["2 bedroom Flat Apartment in Old Ikoyi Ikoyi Lagos | x", "Old Ikoyi", "Ikoyi"],
  ];
  for (const [title, area, city] of cases) {
    const loc = pp.parseLocation(title, "Lagos")!;
    assert.equal(loc.area_raw, area, title);
    assert.equal(loc.city, city, title);
    assert.equal(loc.state, "Lagos");
  }
});

test("a single-word location is both the area and the town", () => {
  // Not an invented neighbourhood: when the listing says only "Ikoyi", that is
  // all we know, and recording it at both levels is what the lookup expects.
  const loc = pp.parseLocation("House in Ikoyi Lagos | x", "Lagos")!;
  assert.equal(loc.area_raw, "Ikoyi");
  assert.equal(loc.city, "Ikoyi");
});

test("longer state names are stripped before shorter ones they contain", () => {
  // "Akwa Ibom" must not leave "Akwa" behind as a town, and the suffix list is
  // sorted longest-first for exactly this.
  const loc = pp.parseLocation("2 bedroom Flat Apartment in Shelter Afrique Uyo Akwa Ibom | x", "Akwa Ibom")!;
  assert.equal(loc.area_raw, "Shelter Afrique");
  assert.equal(loc.city, "Uyo");
});

test("a title with no location yields nothing rather than a guess", () => {
  assert.equal(pp.parseLocation("2 bedroom Flat Apartment", "Lagos"), null);
  assert.equal(pp.parseLocation("", "Lagos"), null);
});

test("only the part before the pipe is treated as the location", () => {
  // The title repeats itself after a pipe — "... in Ikate Lekki Lagos | Flat
  // Apartment for rent in Lekki | ..." — and reading past it would concatenate
  // two places into one.
  const loc = pp.parseLocation(
    "2 bedroom Flat Apartment in Ikate Lekki Lagos | Flat Apartment for rent in Lekki | 2 bedroom",
    "Lagos"
  )!;
  assert.equal(loc.area_raw, "Ikate");
  assert.equal(loc.city, "Lekki");
});

// ─── structured data ─────────────────────────────────────────────────────────

test("the listing block is found among the page's other ld+json", () => {
  // The page also carries an FAQPage block, and has carried malformed ones.
  const html = `
    <script type="application/ld+json">{"@type":"FAQPage","mainEntity":[]}</script>
    <script type="application/ld+json">{"@type":"RealEstateListing","itemListElement":[
      {"@type":"ListItem","url":"https://propertypro.ng/property/a","name":"n","description":"d"}
    ]}</script>`;
  const items = pp.parseItems(html);
  assert.equal(items.length, 1);
  assert.equal(items[0].url, "https://propertypro.ng/property/a");
});

test("a malformed block does not take the page down with it", () => {
  const html = `
    <script type="application/ld+json">{not json at all</script>
    <script type="application/ld+json">{"@type":"RealEstateListing","itemListElement":[{"url":"u"}]}</script>`;
  assert.equal(pp.parseItems(html).length, 1);
});

test("a page with no listing block yields an empty list", () => {
  assert.deepEqual(pp.parseItems("<html><body>nothing here</body></html>"), []);
  assert.deepEqual(pp.parseItems(""), []);
});

// ─── slugs ───────────────────────────────────────────────────────────────────

test("towns read off listings become the paths that are crawled next", () => {
  assert.equal(pp.slugify("Lekki"), "lekki");
  assert.equal(pp.slugify("Port Harcourt"), "port-harcourt");
  assert.equal(pp.slugify("Ojodu "), "ojodu");
  assert.equal(pp.titleCase("port-harcourt"), "Port Harcourt");
  assert.equal(pp.stateName("abuja"), "FCT Abuja");
  assert.equal(pp.stateName("lagos"), "Lagos");
});
