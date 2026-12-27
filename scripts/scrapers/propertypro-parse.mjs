// Pure parsing for the PropertyPro scraper.
//
// Split out from propertypro.mjs for one reason: that file calls startRun() at
// module load, so importing it to test a regex would start a scrape run. These
// functions touch nothing and are exercised against real captured listing
// titles in tests/propertypro-parse.test.ts.

export const STATE_NAMES = {
  abuja: "FCT Abuja",
  "akwa-ibom": "Akwa Ibom",
  "cross-river": "Cross River",
};

// Every state name the site might append to a location line, longest first so
// "Akwa Ibom" is stripped before "Ibom" could be mistaken for a town.
const STATE_SUFFIXES = [
  "FCT Abuja", "Akwa Ibom", "Cross River", "Abuja", "Abia", "Adamawa",
  "Anambra", "Bauchi", "Bayelsa", "Benue", "Borno", "Delta", "Ebonyi", "Edo",
  "Ekiti", "Enugu", "Gombe", "Imo", "Jigawa", "Kaduna", "Kano", "Katsina",
  "Kebbi", "Kogi", "Kwara", "Lagos", "Nasarawa", "Niger", "Ogun", "Ondo",
  "Osun", "Oyo", "Plateau", "Rivers", "Sokoto", "Taraba", "Yobe", "Zamfara",
].sort((a, b) => b.length - a.length);

// The rent feed is not residential-only: "Office Space, Commercial Property"
// sits in it beside flats. This is a residential rent index, and a commercial
// lease in the same band as a two-bedroom would quietly wreck every median it
// touched.
export const RESIDENTIAL_CATEGORIES = ["flat apartment", "house"];

export const titleCase = (slug) =>
  slug.split(/[-\s]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");

export const stateName = (slug) => STATE_NAMES[slug] ?? titleCase(slug);
export const slugify = (s) => s.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** The 20 real results, read from the page's own structured data. */
export function parseItems(html) {
  const blocks = [...html.matchAll(
    /<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g
  )].map((m) => m[1]);

  for (const raw of blocks) {
    try {
      const json = JSON.parse(raw);
      if (json?.["@type"] === "RealEstateListing" && Array.isArray(json.itemListElement)) {
        return json.itemListElement;
      }
    } catch {
      /* the page also carries an FAQPage block and occasional malformed ones */
    }
  }
  return [];
}

/**
 * Annual rent in ₦, or null when the listing is not an annual rental.
 *
 * Monthly and daily prices are shortlets and serviced apartments — a different
 * product that would pollute an annual-rent index — so unlike Jiji, which
 * multiplies a monthly figure by twelve, nothing is converted here. A price
 * quoted per month on PropertyPro is a short let, not a flat let cheaply.
 */
export function annualRent(description) {
  const m = (description || "").match(/₦\s*([\d,]+)\s*\/\s*([a-z]+)/i);
  if (!m) return null;
  if (!/^year|^annum|^an$/i.test(m[2])) return null;
  const value = parseInt(m[1].replace(/,/g, ""), 10);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** Is this a home? See RESIDENTIAL_CATEGORIES. */
export function isResidential(name) {
  const head = (name || "").split(/\s+in\s+/i)[0] ?? "";
  const category = head.split(",").pop()?.trim().toLowerCase() ?? "";
  return RESIDENTIAL_CATEGORIES.some((c) => category.endsWith(c));
}

/**
 * Normalise to the vocabulary the index already uses, so norm_ptype() in the
 * database matches across all three sources without a translation table.
 */
export function propertyType(name) {
  const head = ((name || "").split(/\s+in\s+/i)[0] ?? "").toLowerCase();

  if (/self[\s-]?contain|studio/.test(head)) return "Self-contained";
  if (/mini[\s-]?flat/.test(head)) return "Mini flat";

  // Houses are classified before the bedroom count, not after it.
  //
  // PropertyPro names the kind explicitly — "3 bedroom Terraced Duplex, House"
  // — and reading the bedrooms first would file that as a "3 Bedroom flat". A
  // house costs considerably more than a flat with the same number of rooms, so
  // that single mistake pours house prices into every flat band it touches:
  // the same failure as mixing self-cons with duplexes, which this index has
  // been bitten by before.
  //
  // Note the Jiji scraper reads bedrooms first and would mislabel the same
  // listing. It has far less to go on — a bedroom attribute and a free-text
  // title — and 2,297 rows already classified its way, so changing it is a
  // measurement job rather than a quick reorder. Recorded in HANDOVER.md.
  if (/duplex|bungalow|terrace|detached|\bhouse\b/.test(head)) return "Duplex / Bungalow";

  const beds = head.match(/(\d+)\s*bedroom/);
  if (beds) {
    const n = parseInt(beds[1], 10);
    if (n >= 4) return "4+ bedroom";
    if (n >= 1) return `${n} Bedroom flat`;
  }

  return null;
}

/**
 * Location from the listing's own title, which reads "<type> in <Area> <City>
 * <State> | ...". Strip the state, and the last remaining token is the town
 * with the rest its neighbourhood: "Ikate Lekki Lagos" is Ikate within Lekki,
 * "Magodo Gra Phase 1 Ojodu Lagos" is Magodo GRA Phase 1 within Ojodu.
 *
 * When crawling a neighbourhood feed the town is known from the path, so that
 * wins over this guess — a parse is never allowed to rename a place we asked
 * for by name.
 */
export function parseLocation(name, expectedState) {
  const afterIn = (name || "").split(/\s+in\s+/i).slice(1).join(" in ");
  if (!afterIn) return null;
  let loc = afterIn.split("|")[0].trim();

  const suffix = STATE_SUFFIXES.find((s) => new RegExp(`\\s${s}$`, "i").test(loc));
  if (suffix) loc = loc.slice(0, -suffix.length).trim();
  if (!loc) return null;

  const words = loc.split(/\s+/);
  const city = words.length > 1 ? words[words.length - 1] : words[0];
  const area = words.length > 1 ? words.slice(0, -1).join(" ") : words[0];
  return { state: expectedState, city, area_raw: area };
}

