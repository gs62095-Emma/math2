// 糖果數學樂園 二上 — 雲端 API（Cloudflare Worker + D1）
// 網站放在 GitHub Pages，這裡只負責存檔、排行榜、老師確認兌換。
const GOAL = 350;
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' };
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...CORS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const err = (m, s = 400) => json({ error: m }, s);
const cleanCode = c => String(c || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 12);
const cleanSeat = s => { const t = String(s ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim(); const n = Array.from(t).length; return n >= 1 && n <= 10 && !/[\u0000-\u001f<>&"']/.test(t) ? t : ''; };  // 學生以名字登入（1～10 字）
const ACC_RULES = { hat: a => a.bs >= 3, glasses: a => a.bs >= 7, bow: a => a.cl >= 3 };   // 配件解鎖：連續登入天數／清掉的錯題數
const normAcc = a => { a = a && typeof a === 'object' ? a : {}; return { last: /^\d{4}-\d{2}-\d{2}$/.test(a.last) ? a.last : '', st: a.st | 0, bs: a.bs | 0, cl: a.cl | 0, wear: Array.isArray(a.wear) ? a.wear.filter(k => Object.hasOwn(ACC_RULES, k)) : [] }; };
function accEvent(acc, e, cleared) {
  const maxDay = new Date(Date.now() + 36e5 * 36).toISOString().slice(0, 10);
  if (typeof e.dy === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.dy) && e.dy > acc.last && e.dy <= maxDay) {
    const gap = acc.last ? Math.round((Date.parse(e.dy + 'T00:00:00Z') - Date.parse(acc.last + 'T00:00:00Z')) / 864e5) : 0;
    acc.st = gap === 1 ? acc.st + 1 : 1; acc.bs = Math.max(acc.bs, acc.st); acc.last = e.dy;
  }
  acc.cl += cleared;
  if (Array.isArray(e.wr)) acc.wear = [...new Set(e.wr)].filter(k => Object.hasOwn(ACC_RULES, k) && ACC_RULES[k](acc));
}
const PIGS = ['yellow', 'pink', 'blue', 'purple', 'green'];
async function sha(t) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('candy-math2:' + t)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''); }

const getClass = (db, code) => code ? db.prepare('SELECT * FROM m2_classes WHERE code=?').bind(code).first() : null;
async function teacherOk(db, code, pin) { const c = await getClass(db, code); return c && c.pin_hash === await sha(String(pin || '')) ? c : null; }
async function loadStudent(db, code, seat) {
  let s = await db.prepare('SELECT * FROM m2_students WHERE code=? AND seat=?').bind(code, seat).first();
  if (!s) {
    await db.prepare('INSERT OR IGNORE INTO m2_students (code, seat) VALUES (?, ?)').bind(code, seat).run();
    s = await db.prepare('SELECT * FROM m2_students WHERE code=? AND seat=?').bind(code, seat).first();
  }
  return s;
}
const requestOf = (db, code, seat) => db.prepare("SELECT id FROM m2_redeems WHERE code=? AND seat=? AND status='pending'").bind(code, seat).first();
const loadExtra = async (db, code, seat) => { const r = await db.prepare('SELECT unlock, weak, acc FROM m2_extra WHERE code=? AND seat=?').bind(code, seat).first(); let w = {}, a = {}; try { w = JSON.parse((r && r.weak) || '{}'); } catch {} try { a = JSON.parse((r && r.acc) || '{}'); } catch {} return { unlock: !!(r && r.unlock), weak: w, acc: normAcc(a) }; };
const view = (s, x) => ({ coins: s.coins, earned: s.earned, best: s.best, version: s.version, pig: s.pig || '', stars: JSON.parse(s.stars || '{}'), unlock: !!x.unlock, weak: x.weak || {}, acc: normAcc(x.acc) });

// updated_at 同時用於辨識讀到的版本。只有取得這個版本的批次能寫入帳本。
async function commit(db, row, st, ex, build) {
  const { code, seat } = row;
  const revision = new Date().toISOString() + '/' + crypto.randomUUID();
  const guard = 'EXISTS (SELECT 1 FROM m2_students WHERE code=? AND seat=? AND updated_at=?)';
  const guarded = (sql, ...args) => db.prepare(sql.replace('/*current*/', guard)).bind(...args, code, seat, revision);
  const result = await db.batch([
    db.prepare('UPDATE m2_students SET coins=?, earned=?, best=?, pig=?, stars=?, updated_at=? WHERE code=? AND seat=? AND updated_at IS ?')
      .bind(st.coins, st.earned, st.best, st.pig, JSON.stringify(st.stars), revision, code, seat, row.updated_at),
    guarded('INSERT INTO m2_extra (code, seat, unlock, weak, acc) SELECT ?, ?, ?, ?, ? WHERE /*current*/ ON CONFLICT (code, seat) DO UPDATE SET unlock=excluded.unlock, weak=excluded.weak, acc=excluded.acc',
      code, seat, ex.unlock ? 1 : 0, JSON.stringify(ex.weak), JSON.stringify(normAcc(ex.acc))),
    ...build(guarded)
  ]);
  return result[0].meta.changes === 1;
}

async function applyEvents(db, code, seat, events) {
  const valid = new Map();
  for (const e of (Array.isArray(events) ? events : []).slice(0, 60)) {
    if (e && typeof e.i === 'string' && e.i && e.i.length <= 40 && !valid.has(e.i)) valid.set(e.i, e);
  }
  if (!valid.size) return 0;
  const ids = [...valid.keys()];
  for (let retry = 0; retry < 5; retry++) {
    const row = await loadStudent(db, code, seat);
    const existing = await db.prepare(`SELECT id FROM m2_events WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
    const seen = new Set(existing.results.map(e => e.id));
    const fresh = [...valid.values()].filter(e => !seen.has(e.i));
    if (!fresh.length) return 0;
    const st = { ...row, stars: JSON.parse(row.stars || '{}') };
    const ex = await loadExtra(db, code, seat);
    const pending = await requestOf(db, code, seat);
    let requested = false;
    for (const e of fresh) {
      if (PIGS.includes(e.pg) && (!st.pig || (ex.unlock && e.pg !== st.pig))) { if (st.pig) ex.unlock = false; st.pig = e.pg; }
      let cleared = 0;
      if (e.w && typeof e.w === 'object') for (const g of Object.keys(e.w).slice(0, 40)) {
        if (!/^[a-zA-Z0-9]{2,12}:(w[sl])?\d{1,2}$/.test(g)) continue;
        const prev = ex.weak[g] || 0;
        const n = Math.max(0, Math.min(9, prev + Math.max(-9, Math.min(9, e.w[g] | 0))));
        if (n) ex.weak[g] = n; else { delete ex.weak[g]; if (prev) cleared++; }
      }
      accEvent(ex.acc, e, cleared);
      if (typeof e.u === 'string' && /^(nanyi|hanlin|kangxuan)-(10|[1-9])w?$/.test(e.u)) st.stars[e.u] = Math.max(st.stars[e.u] || 0, Math.min(7, Math.max(0, e.st | 0)));
      const add = Math.min(40, Math.max(0, e.a | 0)); st.coins += add; st.earned += add;
      if (e.sp) st.best = Math.max(st.best, Math.min(200, Math.max(0, e.sp | 0)));
      if (e.rq && st.coins >= GOAL && !pending) requested = true;
    }
    const ok = await commit(db, row, st, ex, guarded => {
      const writes = fresh.map(e => guarded('INSERT INTO m2_events (id, code, seat) SELECT ?, ?, ? WHERE /*current*/', e.i, code, seat));
      if (requested) writes.push(guarded("INSERT INTO m2_redeems (code, seat, status) SELECT ?, ?, 'pending' WHERE /*current*/", code, seat));
      return writes;
    });
    if (ok) return fresh.length;
  }
  throw new Error('資料正在更新');
}

async function applyBatches(db, code, seat, events) {
  let applied = 0;
  const all = Array.isArray(events) ? events.slice(0, 200) : [];
  for (let k = 0; k < all.length; k += 60) applied += await applyEvents(db, code, seat, all.slice(k, k + 60));
  return applied;
}

async function decide(db, code, id, approve) {
  for (let retry = 0; retry < 5; retry++) {
    const r = await db.prepare("SELECT * FROM m2_redeems WHERE id=? AND code=? AND status='pending'").bind(id, code).first();
    if (!r) return err('找不到這筆申請');
    const row = await loadStudent(db, code, r.seat);
    // 若另一請求已處理兌換，此時讀到的學生版本已更新。
    const pending = await requestOf(db, code, r.seat);
    if (pending?.id !== r.id) return err('找不到這筆申請');
    if (approve && row.coins < GOAL) return err('這位小朋友金幣不夠');
    const st = { ...row, coins: row.coins - (approve ? GOAL : 0), stars: JSON.parse(row.stars || '{}') };
    const ex = await loadExtra(db, code, r.seat);
    if (approve) ex.unlock = true;
    const ok = await commit(db, row, st, ex, guarded => [
      guarded("UPDATE m2_redeems SET status=?, decided_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending' AND /*current*/", approve ? 'approved' : 'rejected', id)
    ]);
    if (ok) return json({ ok: true });
  }
  return err('資料正在更新，請再試一次', 409);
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
    if (!b || typeof b !== 'object') return err('資料格式不對');
    const code = cleanCode(b.code), seat = cleanSeat(b.seat);
    try {
      switch (route) {
        case 'sync': {            // 登入＋上傳離線期間的成績，回傳雲端最新資料
          if (!(await getClass(db, code))) return err('找不到這個班級代碼，請問老師');
          if (!seat) return err('請輸入你的名字（1～10 個字）');
          await applyBatches(db, code, seat, b.events);
          await loadStudent(db, code, seat);
          const [student, extra, pending] = await db.batch([
            db.prepare('SELECT * FROM m2_students WHERE code=? AND seat=?').bind(code, seat),
            db.prepare('SELECT unlock, weak, acc FROM m2_extra WHERE code=? AND seat=?').bind(code, seat),
            db.prepare("SELECT id FROM m2_redeems WHERE code=? AND seat=? AND status='pending'").bind(code, seat)
          ]);
          const ex = extra.results[0];
          return json({ student: view(student.results[0], { unlock: ex?.unlock, weak: JSON.parse(ex?.weak || '{}'), acc: JSON.parse(ex?.acc || '{}') }), pending: pending.results.length > 0 });
        }
        case 'import': {          // 老師貼上學生的成績碼
          if (!(await teacherOk(db, code, b.pin))) return err('班級代碼或老師密碼不對', 403);
          if (!seat) return err('成績碼裡的名字不對');
          return json({ ok: true, applied: await applyBatches(db, code, seat, b.events) });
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
          return await decide(db, code, parseInt(b.id, 10) || 0, b.approve === true);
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
