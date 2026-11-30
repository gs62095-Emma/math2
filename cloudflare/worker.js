// 糖果數學樂園 二上 — 雲端 API（Cloudflare Worker + D1）
// 網站放在 GitHub Pages，這裡只負責存檔、排行榜、老師確認兌換。
const GOAL = 350;
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' };
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...CORS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const err = (m, s = 400) => json({ error: m }, s);
const cleanCode = c => String(c || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 12);
const cleanSeat = s => { const n = parseInt(s, 10); return n >= 1 && n <= 40 ? n : 0; };
const PIGS = ['yellow', 'pink', 'blue', 'purple', 'green'];
async function sha(t) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('candy-math2:' + t)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''); }

const getClass = (db, code) => code ? db.prepare('SELECT * FROM m2_classes WHERE code=?').bind(code).first() : null;
async function teacherOk(db, code, pin) { const c = await getClass(db, code); return c && c.pin_hash === await sha(String(pin || '')) ? c : null; }
async function loadStudent(db, code, seat) {
  let s = await db.prepare('SELECT * FROM m2_students WHERE code=? AND seat=?').bind(code, seat).first();
  if (!s) { await db.prepare('INSERT INTO m2_students (code, seat) VALUES (?, ?)').bind(code, seat).run(); s = await db.prepare('SELECT * FROM m2_students WHERE code=? AND seat=?').bind(code, seat).first(); }
  return s;
}
const pendingOf = async (db, code, seat) => !!(await db.prepare("SELECT id FROM m2_redeems WHERE code=? AND seat=? AND status='pending'").bind(code, seat).first());
const loadExtra = async (db, code, seat) => { const r = await db.prepare('SELECT unlock, weak FROM m2_extra WHERE code=? AND seat=?').bind(code, seat).first(); let w = {}; try { w = JSON.parse((r && r.weak) || '{}'); } catch {} return { unlock: !!(r && r.unlock), weak: w }; };
const saveExtra = (db, code, seat, x) => db.prepare('INSERT OR REPLACE INTO m2_extra (code, seat, unlock, weak) VALUES (?, ?, ?, ?)').bind(code, seat, x.unlock ? 1 : 0, JSON.stringify(x.weak)).run();
const view = (s, x) => ({ coins: s.coins, earned: s.earned, best: s.best, version: s.version, pig: s.pig || '', stars: JSON.parse(s.stars || '{}'), unlock: !!x.unlock, weak: x.weak || {} });

// 套用學生端送來的事件；每個事件有唯一 id，重複送也只算一次
async function applyEvents(db, code, seat, events) {
  const row = await loadStudent(db, code, seat);
  const st = { coins: row.coins, earned: row.earned, best: row.best, pig: row.pig || '', stars: JSON.parse(row.stars || '{}') };
  const ex = await loadExtra(db, code, seat);
  let applied = 0;
  for (const e of (Array.isArray(events) ? events : []).slice(0, 200)) {
    if (!e || typeof e.i !== 'string' || !e.i || e.i.length > 40) continue;
    const ins = await db.prepare('INSERT OR IGNORE INTO m2_events (id, code, seat) VALUES (?, ?, ?)').bind(e.i, code, seat).run();
    if (!(ins.meta && ins.meta.changes)) continue;
    applied++;
    if (PIGS.includes(e.pg) && (!st.pig || (ex.unlock && e.pg !== st.pig))) { if (st.pig) ex.unlock = false; st.pig = e.pg; }
    if (e.w && typeof e.w === 'object') for (const g of Object.keys(e.w).slice(0, 40)) { if (!/^[a-zA-Z0-9]{2,12}:(w[sl])?\d{1,2}$/.test(g)) continue; const n = Math.max(0, Math.min(9, (ex.weak[g] || 0) + Math.max(-9, Math.min(9, e.w[g] | 0)))); if (n) ex.weak[g] = n; else delete ex.weak[g]; }
    if (typeof e.u === 'string' && /^(nanyi|hanlin|kangxuan)-(10|[1-9])w?$/.test(e.u)) st.stars[e.u] = Math.max(st.stars[e.u] || 0, Math.min(7, Math.max(0, e.st | 0)));
    const add = Math.min(40, Math.max(0, e.a | 0)); st.coins += add; st.earned += add;      // 一次最多：寶箱 10 ＋ 卡丁車 30
    if (e.sp) st.best = Math.max(st.best, Math.min(200, Math.max(0, e.sp | 0)));
    if (e.rq && st.coins >= GOAL && !(await pendingOf(db, code, seat))) await db.prepare("INSERT INTO m2_redeems (code, seat, status) VALUES (?, ?, 'pending')").bind(code, seat).run();
    if (e.ap && st.coins >= GOAL) { st.coins -= GOAL; ex.unlock = true; await db.prepare("UPDATE m2_redeems SET status='approved', decided_at=CURRENT_TIMESTAMP WHERE code=? AND seat=? AND status='pending'").bind(code, seat).run(); }
    if (e.rj) await db.prepare("UPDATE m2_redeems SET status='rejected', decided_at=CURRENT_TIMESTAMP WHERE code=? AND seat=? AND status='pending'").bind(code, seat).run();
  }
  await db.prepare('UPDATE m2_students SET coins=?, earned=?, best=?, pig=?, stars=?, updated_at=CURRENT_TIMESTAMP WHERE code=? AND seat=?').bind(st.coins, st.earned, st.best, st.pig, JSON.stringify(st.stars), code, seat).run();
  await saveExtra(db, code, seat, ex);
  return applied;
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return new Response('candy-math2 api ok', { headers: CORS });
    const db = env.DB, route = url.pathname.slice(5);
    if (route === 'ping') return json({ ok: true });
    if (req.method !== 'POST') return err('只接受 POST', 405);
    let b; try { b = await req.json(); } catch { return err('資料格式不對'); }
    const code = cleanCode(b.code), seat = cleanSeat(b.seat);
    try {
      switch (route) {
        case 'sync': {            // 登入＋上傳離線期間的成績，回傳雲端最新資料
          if (!(await getClass(db, code))) return err('找不到這個班級代碼，請問老師');
          if (!seat) return err('座號要在 1～40');
          await applyEvents(db, code, seat, b.events);
          return json({ student: view(await loadStudent(db, code, seat), await loadExtra(db, code, seat)), pending: await pendingOf(db, code, seat) });
        }
        case 'import': {          // 老師貼上學生的成績碼
          if (!(await teacherOk(db, code, b.pin))) return err('班級代碼或老師密碼不對', 403);
          if (!seat) return err('成績碼裡的座號不對');
          return json({ ok: true, applied: await applyEvents(db, code, seat, b.events) });
        }
        case 'rank': {
          const r = await db.prepare('SELECT seat, best, earned FROM m2_students WHERE code=?').bind(code).all();
          return json({ list: r.results });
        }
        case 'teacher': {
          const c = await teacherOk(db, code, b.pin); if (!c) return err('班級代碼或老師密碼不對', 403);
          const st = await db.prepare('SELECT seat, coins, earned, best, stars FROM m2_students WHERE code=? ORDER BY seat').bind(code).all();
          const rd = await db.prepare("SELECT id, seat, at FROM m2_redeems WHERE code=? AND status='pending' ORDER BY id").bind(code).all();
          return json({ name: c.name, students: st.results.map(s => ({ seat: s.seat, coins: s.coins, earned: s.earned, best: s.best, stars: Object.values(JSON.parse(s.stars || '{}')).reduce((a, x) => a + x, 0) })), redeems: rd.results });
        }
        case 'decide': {
          const c = await teacherOk(db, code, b.pin); if (!c) return err('班級代碼或老師密碼不對', 403);
          const r = await db.prepare("SELECT * FROM m2_redeems WHERE id=? AND code=? AND status='pending'").bind(parseInt(b.id, 10) || 0, code).first();
          if (!r) return err('找不到這筆申請');
          if (b.approve) {
            const s = await db.prepare('SELECT coins FROM m2_students WHERE code=? AND seat=?').bind(code, r.seat).first();
            if (!s || s.coins < GOAL) return err('這位小朋友金幣不夠');
            await db.batch([
              db.prepare('UPDATE m2_students SET coins=coins-? WHERE code=? AND seat=?').bind(GOAL, code, r.seat),
              db.prepare("UPDATE m2_redeems SET status='approved', decided_at=CURRENT_TIMESTAMP WHERE id=?").bind(r.id)
            ]);
            const ex = await loadExtra(db, code, r.seat); ex.unlock = true; await saveExtra(db, code, r.seat, ex);
          } else await db.prepare("UPDATE m2_redeems SET status='rejected', decided_at=CURRENT_TIMESTAMP WHERE id=?").bind(r.id).run();
          return json({ ok: true });
        }
        case 'create': {
          if (!env.ADMIN_KEY || b.adminKey !== env.ADMIN_KEY) return err('管理碼不對', 403);
          if (!code || !String(b.pin || '').trim()) return err('代碼和密碼都要填');
          if (await getClass(db, code)) return err('這個代碼已經有了');
          await db.prepare('INSERT INTO m2_classes (code, name, pin_hash) VALUES (?, ?, ?)').bind(code, String(b.name || code).slice(0, 20), await sha(String(b.pin).trim())).run();
          return json({ ok: true });
        }
      }
      return err('找不到這個功能', 404);
    } catch (e) { return err('伺服器忙碌，請再試一次', 500); }
  }
};
