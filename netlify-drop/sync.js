/* TripSplit live sync — เพื่อนเปิดลิงก์ ?trip=CODE แล้วกรอกทริปเดียวกันได้
 *
 * หลักการ: localStorage เป็นหลักเสมอ (เน็ตหลุดก็กรอกต่อได้) แล้วค่อยซิงก์ขึ้น Worker
 * เทียบ snapshot ครั้งก่อนเพื่อรู้ว่ารายการไหนเพิ่ม/แก้/ลบ แล้วส่งเฉพาะที่เปลี่ยน
 *
 * ต่อกับแอปผ่าน window.TSSync.attach({ read, write }) ที่เรียกจาก App() ใน index.html
 */
(function () {
  "use strict";

  // ── ตั้งค่า ────────────────────────────────────────────────────────────────
  // หลัง deploy worker แล้วเอา URL มาใส่ตรงนี้ (ลงท้ายด้วย /api ไม่ต้องมี / ปิดท้าย)
  var SYNC_API = "https://tripsplit-sync.vee-fancyhp.workers.dev/api";

  var LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  var API = localStorage.getItem("ts_api") || (LOCAL ? "http://127.0.0.1:8787/api" : SYNC_API);

  var POLL_MS = 8000;       // ดึงของใหม่ทุก 8 วิ ระหว่างเปิดแอปอยู่
  var PUSH_DEBOUNCE = 1200; // รอ 1.2 วิหลังหยุดพิมพ์ค่อยส่ง
  var SYNC_KEY = "ts_sync";

  // ── สถานะภายใน ────────────────────────────────────────────────────────────
  var app = null;        // { read, write } ที่ App() ส่งมาให้
  var pending = null;    // งานที่ต้องทำหลังแอป attach (เช่น join จากลิงก์)
  var pushTimer = null;
  var pollTimer = null;
  var busy = false;
  var sharing = {};      // ทริปที่กำลังสร้างลิงก์อยู่ กันกดซ้ำแล้วได้ทริปซ้ำ

  // นาฬิกา server − นาฬิกาเครื่องนี้ (ms) — updated_at ใช้ตัดสินว่าใครแก้ทีหลัง ถ้าเครื่องไหนนาฬิกาช้า
  // server จะเมินการแก้ของเครื่องนั้นเงียบ ๆ จึงประทับเวลาด้วยนาฬิกา server แทน
  var skew = 0;
  try { skew = Number(localStorage.getItem("ts_skew")) || 0; } catch (e) {}
  var nowMs = function () { return Date.now() + skew; };

  var gid = function () { return Math.random().toString(36).slice(2, 9); };
  var stable = function (o) { return JSON.stringify(o); };
  var metaOf = function (trip) { var m = {}; for (var k in trip) if (k !== "expenses") m[k] = trip[k]; return m; };

  function loadSync() {
    try { return JSON.parse(localStorage.getItem(SYNC_KEY)) || { trips: {} }; }
    catch (e) { return { trips: {} }; }
  }
  function saveSync(s) {
    try { localStorage.setItem(SYNC_KEY, JSON.stringify(s)); } catch (e) {}
  }

  // เก็บ snapshot ของทริปหลังซิงก์เสร็จ ใช้เทียบรอบถัดไป
  // rev = เลขรุ่นล่าสุดที่ server บอกว่าเราเห็นแล้ว (ห้ามใช้เวลาเป็นตัวชี้ นาฬิกาแต่ละเครื่องไม่ตรงกัน)
  function snapshot(trip, code, rev, metaUpdatedAt) {
    var exp = {};
    (trip.expenses || []).forEach(function (e) { exp[e.id] = stable(e); });
    return { code: code, rev: Number(rev) || 0, metaHash: stable(metaOf(trip)), metaUpdatedAt: metaUpdatedAt, exp: exp };
  }

  var FETCH_TIMEOUT = 20000; // เน็ตค้าง/server ไม่ตอบ → ตัดทิ้งหลัง 20 วิ ไม่งั้น busy ค้างและซิงก์ไม่ทำงานอีกจนกว่าจะปิดแอป

  function api(path, opts) {
    var t0 = Date.now();
    var ctl = typeof AbortController === "function" ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, FETCH_TIMEOUT) : null;
    var init = Object.assign({ headers: { "content-type": "application/json" } }, opts);
    if (ctl) init.signal = ctl.signal;
    return fetch(API + path, init)
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (body) {
          if (!r.ok) throw Object.assign(new Error(body.error || ("HTTP " + r.status)), { status: r.status });
          if (typeof body.now === "number") {
            skew = Math.round(body.now - (t0 + Date.now()) / 2);
            try { localStorage.setItem("ts_skew", String(skew)); } catch (e) {}
          }
          return body;
        });
      })
      .then(function (body) { clearTimeout(timer); return body; }, function (err) {
        clearTimeout(timer);
        throw err && err.name === "AbortError" ? new Error("the server took too long to respond") : err;
      });
  }

  // ── UI: ป้ายบอกสถานะ + กล่องแชร์ลิงก์ (DOM ล้วน — iOS PWA บล็อก alert/prompt) ──
  var pill = null, pillTimer = null;
  function status(text, sticky) {
    if (!pill) {
      pill = document.createElement("div");
      pill.style.cssText =
        "position:fixed;left:50%;transform:translateX(-50%);bottom:calc(76px + env(safe-area-inset-bottom));" +
        "z-index:9998;background:#4A1085;color:#fff;font:600 12px/1 -apple-system,Segoe UI,Tahoma,sans-serif;" +
        "padding:9px 14px;border-radius:999px;box-shadow:0 6px 18px rgba(0,0,0,.22);opacity:0;transition:opacity .2s;" +
        "pointer-events:none;max-width:88vw;text-align:center";
      document.body.appendChild(pill);
    }
    pill.textContent = text;
    pill.style.opacity = "1";
    clearTimeout(pillTimer);
    if (!sticky) pillTimer = setTimeout(function () { pill.style.opacity = "0"; }, 2200);
  }

  function sheet(title, link, code) {
    // ใช้ class เดิมของแอป (.ov/.sheet/.btn-main/.btn-outline) ให้หน้าตาเป็นชุดเดียวกับ sheet อื่น
    var wrap = document.createElement("div");
    wrap.className = "ov";
    wrap.style.zIndex = "9999";
    var card = document.createElement("div");
    card.className = "sheet";
    card.innerHTML =
      '<div class="sheet-handle"></div>' +
      '<div style="font-size:24px;font-weight:900;line-height:1.2;color:#4A1085;margin-bottom:6px;overflow-wrap:anywhere"></div>' +
      '<div style="color:#7B5A99;font-size:13px;margin-bottom:16px">Send the link to your friends, or give them the code to type under “Join code” in the app (needed on iPhone when the app is installed to the home screen)</div>' +
      '<div style="font-size:11px;font-weight:700;color:#7B5A99;letter-spacing:.08em;margin-bottom:6px">TRIP CODE</div>' +
      '<div id="tsq" style="background:#F2E6FA;border-radius:14px;padding:14px;font:800 26px/1 ui-monospace,monospace;letter-spacing:.22em;text-align:center;color:#4A1085;margin-bottom:14px"></div>' +
      '<div style="font-size:11px;font-weight:700;color:#7B5A99;letter-spacing:.08em;margin-bottom:6px">LINK</div>' +
      '<div id="tsl" style="word-break:break-all;background:#fff;border:1.5px solid #E2C8F0;border-radius:14px;padding:12px;font:600 13px/1.45 ui-monospace,monospace;color:#4A1085;margin-bottom:16px"></div>' +
      '<div style="display:flex;gap:8px">' +
      '<button id="tsc" class="btn-main" style="flex:1;width:auto;padding:14px 10px;font-size:14px">Copy link</button>' +
      '<button id="tsk" class="btn-outline" style="flex:1;padding:14px 10px">Copy code</button>' +
      '<button id="tsx" class="btn-outline" style="padding:14px 16px">Close</button>' +
      "</div>";
    card.children[1].textContent = title;
    wrap.appendChild(card);
    document.body.appendChild(wrap);
    card.querySelector("#tsl").textContent = link;
    card.querySelector("#tsq").textContent = code || (link.split("trip=")[1] || "");
    var close = function () { wrap.remove(); };
    wrap.addEventListener("click", function (e) { if (e.target === wrap) close(); });
    card.querySelector("#tsx").onclick = close;

    var copyTo = function (btnId, text, share) {
      card.querySelector("#" + btnId).onclick = function () {
        var btn = card.querySelector("#" + btnId);
        var label = btn.textContent;
        var done = function () {
          btn.textContent = "Copied ✓";
          setTimeout(function () { btn.textContent = label; }, 2000);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text); done(); });
        } else { fallbackCopy(text); done(); }
        if (share && navigator.share) navigator.share({ title: "TripSplit", text: text }).catch(function () {});
      };
    };
    copyTo("tsc", link, true);
    copyTo("tsk", card.querySelector("#tsq").textContent, false);
  }

  function fallbackCopy(text) {
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;opacity:0";
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); } catch (e) {}
    ta.remove();
  }

  // ── ซิงก์ทริปหนึ่งรอบ: ส่งที่เปลี่ยน + รับของใหม่ ─────────────────────────
  function syncTrip(trips, tripId, rec, now) {
    var trip = null;
    for (var i = 0; i < trips.length; i++) if (trips[i].id === tripId) trip = trips[i];
    if (!trip) return Promise.resolve(null);

    var changes = [];
    var seen = {};
    (trip.expenses || []).forEach(function (e) {
      seen[e.id] = 1;
      if (rec.exp[e.id] !== stable(e)) changes.push({ id: e.id, data: e, updated_at: now });
    });
    // อยู่ใน snapshot แต่ไม่อยู่ในเครื่องแล้ว = ผู้ใช้ลบ → ส่ง tombstone
    Object.keys(rec.exp).forEach(function (id) {
      if (!seen[id]) changes.push({ id: id, deleted: true, updated_at: now });
    });

    var meta = metaOf(trip);
    var metaChanged = stable(meta) !== rec.metaHash;
    var body = { since: rec.rev || 0, expenses: changes };
    if (metaChanged) { body.meta = meta; body.meta_updated_at = now; }

    return api("/trips/" + rec.code + "/sync", { method: "POST", body: JSON.stringify(body) }).then(function (res) {
      return { tripId: tripId, res: res, sentTrip: trip, pushed: changes.length + (metaChanged ? 1 : 0) };
    });
  }

  // ข้อมูลจากเครื่องอื่นถือว่าไว้ใจไม่ได้ ถ้ารูปร่างไม่ตรงที่แอปคาดหวังจอจะขาวทั้งทริป
  // (calcBalances เรียก e.splitWith.forEach ตรง ๆ) จึงเติมฟิลด์ที่ขาดให้ครบก่อนใส่ state
  function safeExpense(e, fallbackId) {
    if (!e || typeof e !== "object") return null;
    var id = typeof e.id === "string" ? e.id : (typeof fallbackId === "string" ? fallbackId : null);
    if (!id) return null;
    var out = {};
    for (var k in e) out[k] = e[k];
    out.id = id;
    out.description = e.description == null ? "" : String(e.description);
    out.amount = Number(e.amount) || 0;
    out.splitWith = Array.isArray(e.splitWith)
      ? e.splitWith.filter(function (s) { return typeof s === "string"; })
      : (typeof e.paidBy === "string" ? [e.paidBy] : []);
    out.splitType = e.splitType === "custom" ? "custom" : "equal";
    out.customAmounts = e.customAmounts && typeof e.customAmounts === "object" ? e.customAmounts : {};
    out.createdAt = Number(e.createdAt) || Date.now();
    return out;
  }

  // เอาของที่ server ส่งกลับมาใส่ทริปในเครื่อง
  function applyRemote(trip, rec, res) {
    var byId = {};
    (trip.expenses || []).forEach(function (e) { byId[e.id] = e; });

    (res.expenses || []).forEach(function (se) {
      if (se.deleted) { delete byId[se.id]; return; }
      var safe = safeExpense(se.data, se.id);
      if (safe) byId[se.id] = safe;
    });

    // เรียงตามเวลาสร้างเหมือนที่แอปคาดหวัง
    var list = Object.keys(byId).map(function (k) { return byId[k]; });
    list.sort(function (a, b) { return (a.createdAt || 0) - (b.createdAt || 0); });

    var next = Object.assign({}, trip, { expenses: list });

    // meta ของ server ใหม่กว่า → รับมา แต่ห้ามทับ id ในเครื่อง (หน้าจอต่าง ๆ อ้าง id นี้)
    if (res.meta && res.meta_updated_at && res.meta_updated_at > (rec.metaUpdatedAt || 0)) {
      var m = res.meta;
      for (var k in m) {
        if (k === "id" || k === "expenses" || m[k] === undefined) continue;
        // ห้ามทับ members ด้วยของที่ไม่ใช่ลิสต์ ไม่งั้นหน้าจอพังทั้งทริป
        if (k === "members" && (!Array.isArray(m[k]) || !m[k].length)) continue;
        next[k] = m[k];
      }
      rec.metaUpdatedAt = res.meta_updated_at;
    }
    return next;
  }

  function runSync(reason) {
    if (busy || !app) return Promise.resolve();
    var store = loadSync();
    var ids = Object.keys(store.trips || {});
    if (!ids.length) return Promise.resolve();

    var trips = app.read() || [];
    var linked = ids.filter(function (id) { return trips.some(function (t) { return t.id === id; }); });
    if (!linked.length) return Promise.resolve();

    busy = true;
    var now = nowMs();
    return Promise.all(linked.map(function (id) { return syncTrip(trips, id, store.trips[id], now).catch(function (err) { return { tripId: id, err: err }; }); }))
      .then(function (results) {
        var cur = app.read() || [];
        var changedAny = false;
        var failed = 0, gone = 0;

        results.forEach(function (r) {
          if (!r) return;
          if (r.err) {
            if (r.err.status === 404) { gone++; delete store.trips[r.tripId]; }
            else failed++;
            return;
          }
          var rec = store.trips[r.tripId];
          var metaAt = rec.metaUpdatedAt;
          cur = cur.map(function (t) {
            if (t.id !== r.tripId) return t;
            var merged = applyRemote(t, rec, r.res);
            if (stable(merged) !== stable(t)) changedAny = true;
            // snapshot = "สิ่งที่ส่งไปจริง + ของที่ server ตอบ" ไม่ใช่ merged เพราะ merged รวมรายการที่ผู้ใช้เพิ่งกรอก
            // ระหว่างรอ request อยู่ ถ้าจดมันเป็น "ซิงก์แล้ว" รอบหน้าจะไม่ส่ง และอีกเครื่องไม่มีวันเห็น
            var synced = applyRemote(r.sentTrip, { metaUpdatedAt: metaAt }, r.res);
            store.trips[r.tripId] = snapshot(synced, rec.code, r.res.rev, rec.metaUpdatedAt || r.res.meta_updated_at || 0);
            return merged;
          });
        });

        saveSync(store);
        if (changedAny) app.write(cur);

        if (gone) status("This trip was deleted from the server — only this device still has it", true);
        else if (failed) status("Offline — saved on this device, will sync when you are back online", true);
        else if (reason === "manual") status("Synced ✓");
        else if (changedAny) status("Updated from your friends ✓");
      })
      .catch(function () { status("Sync failed — your data is still on this device", true); })
      .then(function () { busy = false; });
  }

  // ── เปิดจากลิงก์ ?trip=CODE ────────────────────────────────────────────────
  function joinFromUrl() {
    var code = (new URLSearchParams(location.search).get("trip") || "").toUpperCase();
    if (!code) return;
    history.replaceState(null, "", location.pathname); // เอา code ออกจาก URL bar
    joinCode(code);
  }

  // เข้าร่วมทริปด้วย share code — ใช้ทั้งจากลิงก์ ?trip= และจากการพิมพ์รหัสในแอป
  // (จำเป็นเพราะบน iOS แอปที่ add to home screen แยกที่เก็บข้อมูลจาก Safari
  //  เปิดลิงก์ใน Safari แล้วทริปจะไม่โผล่ในแอปที่ติดตั้งไว้)
  function joinCode(code) {
    status("Opening the shared trip…", true);
    return api("/trips/" + code).then(function (res) {
      var work = function () {
        var trips = app.read() || [];
        var store = loadSync();

        // เคยเปิดลิงก์นี้แล้ว → ซิงก์ทับของเดิม ไม่สร้างซ้ำ
        var existing = null;
        Object.keys(store.trips).forEach(function (id) { if (store.trips[id].code === code) existing = id; });
        if (existing && trips.some(function (t) { return t.id === existing; })) {
          store.trips[existing].rev = 0; // ดึงใหม่ทั้งทริป
          saveSync(store);
          return runSync("manual");
        }

        var m = res.meta || {};
        var trip = Object.assign({}, m, {
          id: gid(),
          expenses: (res.expenses || [])
            .filter(function (e) { return !e.deleted && e.data; })
            .map(function (e) { return safeExpense(e.data, e.id); })
            .filter(Boolean),
          createdAt: m.createdAt || Date.now(),
        });

        var next = trips.concat([trip]);
        store.trips[trip.id] = snapshot(trip, code, res.rev, res.meta_updated_at || 0);
        saveSync(store);
        app.write(next);
        status("Joined " + (trip.name || code) + " ✓");
      };
      if (app) work(); else pending = work;
    }, function (err) {
      status(err.status === 404 ? "Trip not found — check the code" : "Couldn't join the trip: " + err.message, true);
    });
  }

  // กล่องกรอกรหัสทริป (DOM ล้วน — iOS PWA บล็อก prompt())
  function codeSheet() {
    var wrap = document.createElement("div");
    wrap.className = "ov";
    // sheet นี้มีช่องกรอก + เปิดคีย์บอร์ดอัตโนมัติ → วางไว้ด้านบนจอ ไม่ให้คีย์บอร์ดบัง (iOS ไม่ดัน fixed element หนี)
    wrap.style.zIndex = "9999";
    wrap.style.alignItems = "flex-start";
    var card = document.createElement("div");
    card.className = "sheet";
    card.style.cssText = "margin:calc(env(safe-area-inset-top,0px) + 48px) auto 0;border-radius:28px;padding-top:24px;padding-bottom:24px;animation:fadeIn 0.2s ease;width:calc(100% - 32px)";
    card.innerHTML =
      '<div style="font-size:24px;font-weight:900;line-height:1.2;color:#4A1085;margin-bottom:4px">Join code</div>' +
      '<div style="color:#7B5A99;font-size:14px;margin-bottom:18px">Ask the person who created the trip for the 6-character code (at the end of the link they shared)</div>' +
      '<input id="tsi" class="inp" inputmode="latin" autocapitalize="characters" maxlength="6" placeholder="ABC123" ' +
      'style="font:800 22px/1 ui-monospace,monospace;letter-spacing:.22em;text-align:center;color:#4A1085;text-transform:uppercase;margin-bottom:16px">' +
      '<div style="display:flex;gap:10px">' +
      '<button id="tsj" class="btn-main" style="flex:1;width:auto">Join</button>' +
      '<button id="tsn" class="btn-outline" style="padding:14px 20px">Close</button>' +
      "</div>";
    wrap.appendChild(card);
    document.body.appendChild(wrap);
    var input = card.querySelector("#tsi");
    input.focus();
    var close = function () { wrap.remove(); };
    wrap.addEventListener("click", function (e) { if (e.target === wrap) close(); });
    card.querySelector("#tsn").onclick = close;
    var go = function () {
      var code = (input.value || "").toUpperCase().replace(/[^0-9A-Z]/g, "");
      if (code.length !== 6) { input.style.borderColor = "#C0352B"; return; }
      close();
      joinCode(code);
    };
    card.querySelector("#tsj").onclick = go;
    input.addEventListener("keydown", function (e) { if (e.key === "Enter") go(); });
  }

  // ── API ที่แอปเรียกใช้ ─────────────────────────────────────────────────────
  window.TSSync = {
    // App() เรียกครั้งเดียวตอน mount
    attach: function (hooks) {
      app = hooks;
      if (pending) { var p = pending; pending = null; p(); }
      clearInterval(pollTimer);
      pollTimer = setInterval(function () {
        if (document.visibilityState === "visible") runSync("poll");
      }, POLL_MS);
      document.addEventListener("visibilitychange", function () {
        if (document.visibilityState === "visible") runSync("poll");
      });
      window.addEventListener("online", function () { runSync("poll"); });
      runSync("poll");
      return function () { clearInterval(pollTimer); app = null; };
    },

    // แอปเรียกทุกครั้งที่ trips เปลี่ยน
    poke: function () {
      clearTimeout(pushTimer);
      pushTimer = setTimeout(function () { runSync("push"); }, PUSH_DEBOUNCE);
    },

    isLinked: function (tripId) { return !!loadSync().trips[tripId]; },

    // ปุ่ม "เข้าร่วมด้วยรหัส" ในหน้าแรก
    joinByCode: function () { codeSheet(); },

    // ปุ่ม "Share live link" ในชีต export
    shareTrip: function (trip) {
      if (!trip) return;
      // กดซ้ำระหว่างรอ = สร้างทริปซ้ำบน server แล้วแอปผูกกับอันหลัง
      // ลิงก์ที่ส่งไปแล้วจะกลายเป็นทริปกำพร้าที่ไม่มีใครซิงก์ถึง
      if (sharing[trip.id]) { status("Creating link…", true); return; }
      var store = loadSync();
      var rec = store.trips[trip.id];
      var show = function (code) {
        sheet("Share trip " + (trip.name || ""), location.origin + location.pathname + "?trip=" + code, code);
      };
      if (rec) { show(rec.code); runSync("manual"); return; }

      status("Creating link…", true);
      sharing[trip.id] = true;
      var now = nowMs();
      api("/trips", {
        method: "POST",
        body: JSON.stringify({
          meta: metaOf(trip),
          expenses: (trip.expenses || []).map(function (e) { return { id: e.id, data: e, updated_at: now }; }),
        }),
      }).then(function (res) {
        delete sharing[trip.id];
        var s = loadSync();
        s.trips[trip.id] = snapshot(trip, res.code, res.rev, res.now);
        saveSync(s);
        status("Link created ✓");
        show(res.code);
      }, function (err) {
        delete sharing[trip.id];
        status("Couldn't create link: " + err.message, true);
      });
    },
  };

  joinFromUrl();
})();
