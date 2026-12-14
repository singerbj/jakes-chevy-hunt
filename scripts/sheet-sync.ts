// Pulls the listings Sheet (shared view-only by link) and writes the site's data files:
//   data/listings.json, data/hunt.json, data/photos/<id>.<ext>
// Run: node scripts/sheet-sync.ts   (Node 23.6+ runs TypeScript directly)
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";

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

/** Google Drive "view" links serve an HTML page; rewrite them to the direct-download endpoint. */
function directUrl(url: string): string {
  const id = url.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:.*&)?id=)([\w-]+)/)?.[1];
  return id ? `https://drive.usercontent.google.com/download?id=${id}&export=view` : url;
}

/** Listing ids become filenames; keep them to characters the site accepts (e.g. "2.48649E+15" -> "2.48649E_15"). */
const fileKey = (id: string) => id.replace(/[^\w.-]/g, "_");

const warn = (msg: string) => console.warn(process.env.GITHUB_ACTIONS ? `::warning::${msg}` : `warning: ${msg}`);

/**
 * Downloads a listing's photo when it is new or its Sheet URL changed; otherwise keeps the file on disk.
 * `sources` maps listing id -> the Sheet URL the current file came from. Returns the site-relative path.
 */
async function photoFor(rowId: string, url: string | undefined, have: Map<string, string>, sources: Record<string, string>): Promise<string | null> {
  const id = fileKey(rowId);
  const kept = have.has(id) ? `${PHOTOS}/${have.get(id)}` : null;
  if (!url || !/^https:\/\//.test(url)) return kept;
  if (kept && sources[id] === url) return kept;
  try {
    const res = await fetch(directUrl(url), { redirect: "follow" });
    const ct = res.headers.get("content-type") ?? "";
    if (!res.ok || !ct.startsWith("image/")) {
      warn(`Photo for ${id} not downloaded (HTTP ${res.status}, ${ct || "no type"}). If it is a Drive file, share it as "Anyone with the link".`);
      return kept;
    }
    const ext = ct.includes("png") ? "png" : ct.includes("webp") ? "webp" : "jpg";
    const file = `${id}.${ext}`;
    if (have.has(id) && have.get(id) !== file) await rm(`${PHOTOS}/${have.get(id)}`, { force: true });
    await writeFile(`${PHOTOS}/${file}`, Buffer.from(await res.arrayBuffer()));
    have.set(id, file);
    sources[id] = url;
    return `${PHOTOS}/${file}`;
  } catch (e) {
    warn(`Photo for ${id} failed: ${(e as Error).message}`);
    return kept;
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
const SOURCES = `${PHOTOS}/sources.json`;
const have = new Map((await readdir(PHOTOS)).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).map((f) => [f.replace(/\.[a-z]+$/i, ""), f]));
const sources: Record<string, string> = JSON.parse(await readFile(SOURCES, "utf8").catch(() => "{}"));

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
  out.photo = await photoFor(r.id, r.photoUrl ?? r.photo, have, sources);
  listings.push(out);
}

// Drop photos of listings that left the Sheet.
const live = new Set(listings.map((l) => fileKey(l.id as string)));
for (const [id, file] of have) if (!live.has(id)) { await rm(`${PHOTOS}/${file}`, { force: true }); delete sources[id]; }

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
  await writeIfChanged(SOURCES, Object.fromEntries(Object.entries(sources).filter(([id]) => live.has(id)).sort())),
].some(Boolean);
console.log(`${listings.length} listings from the Sheet; data ${changed ? "updated" : "unchanged"}.`);
