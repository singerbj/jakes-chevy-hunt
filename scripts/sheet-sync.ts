// Pulls the listings Sheet (shared view-only by link) and writes the site's data files:
//   data/listings.json, data/hunt.json, data/photos/<id>.<ext>
// Run: node scripts/sheet-sync.ts   (Node 23.6+ runs TypeScript directly)
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";

const SHEET_ID = process.env.SHEET_ID ?? "1WLEEG_8uLR5YPBC7nP0pcvOspro3V2Z9Y8aHLtxd3hQ";
const TABS = { listings: 0, hunt: 1 } as const; // sheet gids
const DATA = "data";
const PHOTOS = `${DATA}/photos`;

type Row = Record<string, string>;

/** RFC 4180 CSV parser: quoted fields, escaped quotes, newlines inside quotes. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') inQuotes = false;
      else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

async function fetchTab(gid: number): Promise<Row[]> {
  const url = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&gid=${gid}`;
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`Sheet tab ${gid}: HTTP ${res.status}`);
  if (!(res.headers.get("content-type") ?? "").includes("text/csv")) {
    throw new Error(`Sheet tab ${gid}: expected CSV, got ${res.headers.get("content-type")} (is the Sheet still shared by link?)`);
  }
  const [head = [], ...body] = parseCsv(await res.text());
  const keys = head.map((h) => h.trim());
  return body
    .filter((r) => r.some((v) => v.trim() !== ""))
    .map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? "").trim()])));
}

const num = (v?: string): number | null => {
  if (!v) return null;
  const n = Number(v.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) ? n : null;
};
const str = (v?: string): string | null => (v ? v : null);

const NUMERIC = ["year", "price", "miles", "allInLow", "allInHigh", "hagertyLow", "hagertyHigh", "suggestedOffer", "valueGap"];
const TEXT = ["id", "postedAt", "model", "trim", "title", "location", "engine", "transmission", "condition", "titleStatus", "details", "link", "source"];

/** Keeps an existing photo, or downloads one when the Sheet gives an https URL. Returns the site-relative path. */
async function photoFor(id: string, url: string | undefined, have: Map<string, string>): Promise<string | null> {
  if (have.has(id)) return `${PHOTOS}/${have.get(id)}`;
  if (!url || !/^https:\/\//.test(url)) return null;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const ct = res.headers.get("content-type") ?? "";
    if (!ct.startsWith("image/")) return null;
    const ext = ct.includes("png") ? "png" : ct.includes("webp") ? "webp" : "jpg";
    const file = `${id}.${ext}`;
    await writeFile(`${PHOTOS}/${file}`, Buffer.from(await res.arrayBuffer()));
    have.set(id, file);
    return `${PHOTOS}/${file}`;
  } catch {
    return null;
  }
}

async function writeIfChanged(path: string, value: unknown): Promise<boolean> {
  const next = JSON.stringify(value, null, 1) + "\n";
  const prev = await readFile(path, "utf8").catch(() => "");
  if (prev === next) return false;
  await writeFile(path, next);
  return true;
}

await mkdir(PHOTOS, { recursive: true });
const have = new Map((await readdir(PHOTOS)).map((f) => [f.replace(/\.[a-z]+$/i, ""), f]));

const [listingRows, huntRows] = await Promise.all([fetchTab(TABS.listings), fetchTab(TABS.hunt)]);

const listings = [];
for (const r of listingRows) {
  if (!r.id) continue;
  const out: Record<string, unknown> = {};
  for (const k of TEXT) out[k] = str(r[k]);
  for (const k of NUMERIC) out[k] = num(r[k]);
  out.obo = /^true$/i.test(r.obo ?? "");
  if (out.valueGap == null && out.hagertyLow != null && out.allInHigh != null) {
    out.valueGap = (out.hagertyLow as number) - (out.allInHigh as number);
  }
  out.photo = await photoFor(r.id, r.photoUrl ?? r.photo, have);
  listings.push(out);
}

const h = huntRows[0] ?? {};
const hunt = {
  listings: listings.length,
  searchArea: str(h.searchArea),
  shippingLow: num(h.shippingLow ?? h.transportLow),
  shippingHigh: num(h.shippingHigh ?? h.transportHigh),
};

const changed = [
  await writeIfChanged(`${DATA}/listings.json`, listings),
  await writeIfChanged(`${DATA}/hunt.json`, hunt),
].some(Boolean);
console.log(`${listings.length} listings from the Sheet; data ${changed ? "updated" : "unchanged"}.`);
