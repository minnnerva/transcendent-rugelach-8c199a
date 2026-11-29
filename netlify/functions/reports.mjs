// Shared store for floor reports, so every visitor (any phone or laptop) sees the same data.
//   GET  /api/reports  -> { floors: { "<building>:<floor>": {s, at, note} }, log: [ {k, s, note, at}, ... ] }
//   POST /api/reports  body { bid, fid, s?, note? } -> { ok: true, floor: {s, at, note} }
// Each floor is its own blob, so two people updating different floors at once never overwrite each other.
// Every update is also appended to a log, so there is a record of who-said-what-when (anonymously).
import { getStore } from "@netlify/blobs";

const BUILDINGS = new Set(["cavendish","cavendish-older","gates","materials","maxwell","eed","ifm","whittle",
  "civil","nanoscience","needham","hauser","hub","vet","sports"]);
const FLOORS = new Set(["g","1","2","3"]);
const STATUSES = new Set(["ok","bad","unk","na"]);
const LOG_LIMIT = 30;

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export default async (req) => {
  const store = getStore({ name: "period-reports", consistency: "strong" });

  if (req.method === "GET") {
    const { blobs: floorBlobs } = await store.list({ prefix: "floor/" });
    const floors = {};
    await Promise.all(floorBlobs.map(async ({ key }) => {
      const v = await store.get(key, { type: "json" });
      if (v) floors[key.slice("floor/".length)] = v;
    }));
    // Log keys start with a zero-padded timestamp, so sorting the keys sorts by time.
    const { blobs: logBlobs } = await store.list({ prefix: "log/" });
    const recent = logBlobs.map(b => b.key).sort().slice(-LOG_LIMIT).reverse();
    const log = (await Promise.all(recent.map(k => store.get(k, { type: "json" })))).filter(Boolean);
    return json({ floors, log });
  }

  if (req.method === "POST") {
    let body;
    try { body = await req.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
    const { bid, fid } = body || {};
    if (!BUILDINGS.has(bid) || !FLOORS.has(fid)) return json({ error: "Unknown building or floor" }, 400);

    const patch = {};
    if (body.s !== undefined) {
      if (!STATUSES.has(body.s)) return json({ error: "Unknown status" }, 400);
      patch.s = body.s;
    }
    if (body.note !== undefined) patch.note = String(body.note).trim().slice(0, 120);
    if (!Object.keys(patch).length) return json({ error: "Nothing to update" }, 400);

    const k = bid + ":" + fid;
    const at = Date.now();
    const cur = (await store.get("floor/" + k, { type: "json" })) || { s: "unk", at: null, note: "" };
    // Only a status change counts as "checked"; editing the note alone keeps the old timestamp.
    const floor = { ...cur, ...patch, ...(patch.s !== undefined ? { at } : {}) };
    await store.setJSON("floor/" + k, floor);
    const rand = Math.random().toString(36).slice(2, 8);
    await store.setJSON(`log/${String(at).padStart(15, "0")}-${rand}`, { k, ...patch, at });
    return json({ ok: true, floor });
  }

  return json({ error: "Method not allowed" }, 405);
};

export const config = { path: "/api/reports" };
