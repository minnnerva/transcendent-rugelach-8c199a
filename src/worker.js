// Cloudflare Worker: serves the site and a shared store for floor reports, so every visitor
// (any phone or laptop) sees the same data. Data lives in a D1 database bound as `DB`.
//   GET  /api/reports  -> { floors: { "<building>:<floor>": {s, at, note} }, log: [ {k, s?, note?, at}, ... ] }
//   POST /api/reports  body { bid, fid, s?, note? } -> { ok: true, floor: {s, at, note} }
// Everything else falls through to the static files (index.html).

const BUILDINGS = new Set(["cavendish","cavendish-older","gates","materials","maxwell","eed","ifm","whittle",
  "civil","nanoscience","needham","hauser","hub","vet","sports"]);
const FLOORS = new Set(["g","1","2","3"]);
const STATUSES = new Set(["ok","bad","unk","na"]);
const LOG_LIMIT = 30;

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

let schemaReady = false;
async function ensureSchema(db) {
  if (schemaReady) return;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS floors (k TEXT PRIMARY KEY, s TEXT NOT NULL, at INTEGER, note TEXT NOT NULL DEFAULT '')"),
    db.prepare("CREATE TABLE IF NOT EXISTS log (id INTEGER PRIMARY KEY AUTOINCREMENT, k TEXT NOT NULL, s TEXT, note TEXT, at INTEGER NOT NULL)"),
  ]);
  schemaReady = true;
}

async function handleApi(req, db) {
  await ensureSchema(db);

  if (req.method === "GET") {
    const [floorRows, logRows] = await db.batch([
      db.prepare("SELECT k, s, at, note FROM floors"),
      db.prepare("SELECT k, s, note, at FROM log ORDER BY id DESC LIMIT ?").bind(LOG_LIMIT),
    ]);
    const floors = {};
    for (const r of floorRows.results) floors[r.k] = { s: r.s, at: r.at, note: r.note };
    // Leave out fields that weren't part of an update, so the page can tell a status change from a note edit.
    const log = logRows.results.map(r => {
      const u = { k: r.k, at: r.at };
      if (r.s !== null) u.s = r.s;
      if (r.note !== null) u.note = r.note;
      return u;
    });
    return json({ floors, log });
  }

  if (req.method === "POST") {
    let body;
    try { body = await req.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
    const { bid, fid } = body || {};
    if (!BUILDINGS.has(bid) || !FLOORS.has(fid)) return json({ error: "Unknown building or floor" }, 400);

    let s = null, note = null;
    if (body.s !== undefined) {
      if (!STATUSES.has(body.s)) return json({ error: "Unknown status" }, 400);
      s = body.s;
    }
    if (body.note !== undefined) note = String(body.note).trim().slice(0, 120);
    if (s === null && note === null) return json({ error: "Nothing to update" }, 400);

    const k = bid + ":" + fid;
    const at = Date.now();
    // One atomic upsert: only the fields sent are changed, and only a status change moves the "updated" time.
    const [upsert] = await db.batch([
      db.prepare(`INSERT INTO floors (k, s, at, note) VALUES (?1, COALESCE(?2, 'unk'), CASE WHEN ?2 IS NULL THEN NULL ELSE ?3 END, COALESCE(?4, ''))
        ON CONFLICT(k) DO UPDATE SET s = COALESCE(?2, s), at = CASE WHEN ?2 IS NULL THEN at ELSE ?3 END, note = COALESCE(?4, note)
        RETURNING s, at, note`).bind(k, s, at, note),
      db.prepare("INSERT INTO log (k, s, note, at) VALUES (?1, ?2, ?3, ?4)").bind(k, s, note, at),
    ]);
    return json({ ok: true, floor: upsert.results[0] });
  }

  return json({ error: "Method not allowed" }, 405);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/api/reports") {
      try { return await handleApi(req, env.DB); }
      catch (e) { return json({ error: "Server error", detail: String(e && e.message || e) }, 500); }
    }
    return env.ASSETS.fetch(req);
  },
};
