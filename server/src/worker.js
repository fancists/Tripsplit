/**
 * TripSplit sync API — Cloudflare Worker + D1
 *
 * ไม่มีระบบ login: ใครรู้ share code คนนั้นเข้าถึงทริปนั้นได้ (แนวเดียวกับลิงก์เชิญ)
 * code 6 ตัวจากตัวอักษร 31 ตัว = ~8.9 แสนล้านความเป็นไปได้ เดาสุ่มไม่ไหว
 *
 * เส้นทาง
 *   POST /api/trips              สร้างทริปใหม่ → { code }
 *   GET  /api/trips/:code        ดึงทั้งทริป (?since=ms = เอาแต่ที่เปลี่ยนหลังจากนั้น)
 *   POST /api/trips/:code/sync   ส่งของขึ้น + รับของลง ในรอบเดียว
 *   GET  /api/health             เช็คว่ายังตื่นอยู่ (ใช้กับ cron ping ก็ได้)
 */

const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"; // ตัด 0/O/1/I/L ที่คนอ่านสับสน
const CODE_LEN = 6;
const MAX_BODY = 1_000_000;   // 1MB ต่อ request
const MAX_ROWS = 500;         // รายการต่อ request

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...cors },
  });

const bad = (msg, status = 400) => json({ error: msg }, status);

function makeCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LEN));
  let out = "";
  for (const b of bytes) out += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return out;
}

const isCode = (s) => typeof s === "string" && s.length === CODE_LEN && /^[2-9A-HJ-NP-Z]+$/.test(s);

async function readJSON(req) {
  const len = Number(req.headers.get("content-length") || 0);
  if (len > MAX_BODY) throw new Error("payload ใหญ่เกิน 1MB");
  const text = await req.text();
  if (text.length > MAX_BODY) throw new Error("payload ใหญ่เกิน 1MB");
  try {
    return JSON.parse(text || "{}");
  } catch {
    throw new Error("JSON ไม่ถูกต้อง");
  }
}

/**
 * อ่านทริป + รายการที่เปลี่ยนหลัง rev ที่ client เคยเห็น
 * ตัวชี้ตำแหน่งเป็น rev ที่ server นับเอง ไม่ใช่เวลา — นาฬิกาเครื่องใครเพี้ยนก็ไม่ทำให้ของหลุด
 */
async function readTrip(db, code, sinceRev = 0) {
  // อ่านสองคำสั่งใน batch เดียว = ภาพนิ่งเดียวกัน ไม่มีการเขียนแทรกกลางระหว่าง rev กับรายการ
  const [tripRes, expRes] = await db.batch([
    db.prepare("SELECT code, meta, updated_at, rev FROM trips WHERE code = ?").bind(code),
    db
      .prepare("SELECT id, data, deleted, updated_at, rev FROM expenses WHERE code = ? AND rev > ? ORDER BY rev")
      .bind(code, sinceRev),
  ]);
  const trip = tripRes.results && tripRes.results[0];
  if (!trip) return null;
  const results = expRes.results;
  return {
    code: trip.code,
    meta: JSON.parse(trip.meta),
    meta_updated_at: trip.updated_at,
    rev: trip.rev,
    expenses: (results || []).map((r) => ({
      id: r.id,
      data: r.data ? JSON.parse(r.data) : null,
      deleted: !!r.deleted,
      updated_at: r.updated_at,
      rev: r.rev,
    })),
  };
}

/**
 * เขียนของที่ส่งมา — ทับเฉพาะแถวที่ของใหม่กว่า (last-write-wins ต่อแถว ตัดสินด้วย updated_at ของ client)
 * ทุกแถวที่เขียนได้จะถูกประทับ rev ก้อนใหม่ เพื่อให้เครื่องอื่นดึงต่อจาก rev เดิมได้ครบเสมอ
 */
async function writeChanges(db, code, meta, metaUpdatedAt, expenses) {
  const rows = expenses.filter((e) => e && typeof e.id === "string" && Number.isFinite(e.updated_at));
  const touchMeta = meta && Number.isFinite(metaUpdatedAt);
  if (!rows.length && !touchMeta) return;

  // เดิน rev ของทริปไปหนึ่งขั้น แล้วใช้เลขนั้นประทับทุกแถวในรอบนี้
  // ต้องอยู่ใน batch (= transaction) เดียวกับการเขียนแถว ไม่งั้นมีคนอ่านแทรกหลัง rev ขึ้นแต่แถวยังไม่เข้า
  // แล้วจำ rev ใหม่ไว้ แถวที่เพิ่งเข้าทีหลังจะหลุดจากเขาถาวร
  const stmts = [db.prepare("UPDATE trips SET rev = rev + 1 WHERE code = ?").bind(code)];
  if (touchMeta) {
    stmts.push(
      db
        .prepare("UPDATE trips SET meta = ?, updated_at = ? WHERE code = ? AND updated_at < ?")
        .bind(JSON.stringify(meta), metaUpdatedAt, code, metaUpdatedAt)
    );
  }
  for (const e of rows) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO expenses (code, id, data, deleted, updated_at, rev) VALUES (?, ?, ?, ?, ?, (SELECT rev FROM trips WHERE code = ?))
           ON CONFLICT(code, id) DO UPDATE SET
             data       = excluded.data,
             deleted    = excluded.deleted,
             updated_at = excluded.updated_at,
             rev        = excluded.rev
           WHERE excluded.updated_at > expenses.updated_at`
        )
        .bind(code, e.id, e.deleted ? null : JSON.stringify(e.data ?? null), e.deleted ? 1 : 0, e.updated_at, code)
    );
  }
  await db.batch(stmts);
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "");
    const db = env.DB;

    try {
      if (path === "/api/health") return json({ ok: true, now: Date.now() });

      // สร้างทริปใหม่
      if (path === "/api/trips" && request.method === "POST") {
        const body = await readJSON(request);
        const meta = body.meta ?? {};
        const expenses = Array.isArray(body.expenses) ? body.expenses.slice(0, MAX_ROWS) : [];
        const now = Date.now();

        let code = null;
        for (let attempt = 0; attempt < 5 && !code; attempt++) {
          const candidate = makeCode();
          const res = await db
            .prepare("INSERT INTO trips (code, meta, updated_at, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(code) DO NOTHING")
            .bind(candidate, JSON.stringify(meta), now, now)
            .run();
          if (res.meta.changes > 0) code = candidate;
        }
        if (!code) return bad("สร้าง share code ไม่สำเร็จ ลองอีกครั้ง", 503);

        await writeChanges(db, code, null, null, expenses);
        const fresh = await db.prepare("SELECT rev FROM trips WHERE code = ?").bind(code).first();
        return json({ code, now, rev: fresh ? fresh.rev : 0 });
      }

      const m = path.match(/^\/api\/trips\/([^/]+)(\/sync)?$/);
      if (m) {
        const code = m[1].toUpperCase();
        if (!isCode(code)) return bad("share code ไม่ถูกต้อง", 404);

        // ดึงข้อมูล
        if (!m[2] && request.method === "GET") {
          const since = Number(url.searchParams.get("since") || 0) || 0;
          const trip = await readTrip(db, code, since);
          if (!trip) return bad("ไม่พบทริปนี้", 404);
          return json({ ...trip, now: Date.now() });
        }

        // ส่งขึ้น + รับลง รอบเดียว
        if (m[2] && request.method === "POST") {
          const body = await readJSON(request);
          const exists = await db.prepare("SELECT 1 AS ok FROM trips WHERE code = ?").bind(code).first();
          if (!exists) return bad("ไม่พบทริปนี้", 404);

          const expenses = Array.isArray(body.expenses) ? body.expenses.slice(0, MAX_ROWS) : [];
          await writeChanges(db, code, body.meta ?? null, Number(body.meta_updated_at) || null, expenses);

          const since = Number(body.since || 0) || 0;
          const trip = await readTrip(db, code, since);
          return json({ ...trip, now: Date.now() });
        }
      }

      return bad("ไม่พบเส้นทางนี้", 404);
    } catch (err) {
      return bad(err.message || "server error", 500);
    }
  },
};
