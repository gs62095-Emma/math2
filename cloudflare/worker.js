// 小長頸鹿數學探險隊 二上 — 雲端 API（Cloudflare Worker + D1）
// 網站放在 GitHub Pages，這裡只負責存檔、排行榜、老師確認兌換。
const GOAL = 350;
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' };
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...CORS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const err = (m, s = 400) => json({ error: m }, s);
const cleanCode = c => String(c || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 12);
const cleanSeat = s => { const t = String(s ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim(); const n = Array.from(t).length; return n >= 1 && n <= 10 && !/[\u0000-\u001f<>&"']/.test(t) ? t : ''; };  // 學生以名字登入（1～10 字）
const ACC_RULES = { hat: a => a.bs >= 3, glasses: a => a.bs >= 7, bow: a => a.cl >= 3 };   // 配件解鎖：連續登入天數／清掉的錯題數
const normAcc = a => { a = a && typeof a === 'object' ? a : {}; return { last: /^\d{4}-\d{2}-\d{2}$/.test(a.last) ? a.last : '', st: a.st | 0, bs: a.bs | 0, cl: a.cl | 0, wear: Array.isArray(a.wear) ? a.wear.filter(k => Object.hasOwn(ACC_RULES, k)) : [], dl: dlNorm(a.dl) }; };
const dlNorm = o => { const r = {}; if (o && typeof o === 'object') for (let k = 1; k <= 30; k++) { const n = o[k] | 0; if (n > 0) r[k] = Math.min(99, n); } return r; };
const dlKinds = a => Object.keys(dlNorm(a)).length;
function accEvent(acc, e, cleared) {
  const maxDay = new Date(Date.now() + 36e5 * 36).toISOString().slice(0, 10);
  if (typeof e.dy === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.dy) && e.dy > acc.last && e.dy <= maxDay) {
    const gap = acc.last ? Math.round((Date.parse(e.dy + 'T00:00:00Z') - Date.parse(acc.last + 'T00:00:00Z')) / 864e5) : 0;
    acc.st = gap === 1 ? acc.st + 1 : 1; acc.bs = Math.max(acc.bs, acc.st); acc.last = e.dy;
  }
  acc.cl += cleared;
  if (Number.isInteger(e.dl) && e.dl >= 1 && e.dl <= 30) { acc.dl = acc.dl || {}; acc.dl[e.dl] = Math.min(99, (acc.dl[e.dl] || 0) + 1); }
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
      if (typeof e.u === 'string' && /^(nanyi|hanlin|kangxuan|g[13][nhk])-(10|[1-9])w?$/.test(e.u)) st.stars[e.u] = Math.max(st.stars[e.u] || 0, Math.min(7, Math.max(0, e.st | 0)));
      const add = Math.min(40, Math.max(0, e.a | 0)); st.coins += add; st.earned += add;
      if (e.sp) st.best = Math.max(st.best, Math.min(200, Math.max(0, e.sp | 0)));
      if (e.rq && st.coins >= GOAL && !pending) requested = true;
    }
    const ok = await commit(db, row, st, ex, guarded => {
      const writes = fresh.map(e => guarded('INSERT INTO m2_events (id, code, seat) SELECT ?, ?, ? WHERE /*current*/', e.i, code, seat));
      writes.push(...hwWrites(db, code, seat, fresh, guarded));
      if (requested) writes.push(guarded("INSERT INTO m2_redeems (code, seat, status) SELECT ?, ?, 'pending' WHERE /*current*/", code, seat));
      return writes;
    });
    if (ok) return fresh.length;
  }
  throw new Error('資料正在更新');
}

// ---- 老師作業 ----
const txt = (s, n) => String(s ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
function cleanItems(arr) {
  if (!Array.isArray(arr) || !arr.length || arr.length > 60) return null;
  const out = [];
  for (const it of arr) {
    if (it && typeof it.b === 'string' && /^[nhkA-F]\d{1,2}-\d{2}$/.test(it.b) && /^[a-zA-Z0-9]{2,12}:(w[sl])?\d{1,2}$/.test(String(it.g)) && Number.isInteger(it.s) && it.s >= 0 && it.s < 4294967296) out.push({ b: it.b, g: it.g, s: it.s });
    else if (it && it.c && typeof it.c === 'object') {
      const c = it.c, k = c.k;
      if (!['choice', 'input', 'wp'].includes(k)) return null;
      const q = txt(c.q, 300); if (!q) return null;
      const o = { k, q, h: txt(c.h, 120) };
      if (k === 'choice') { const ch = Array.isArray(c.c) ? c.c.map(x => txt(x, 30)).filter(Boolean).slice(0, 4) : []; if (ch.length < 2 || !ch.includes(txt(c.a, 30))) return null; o.c = ch; o.a = txt(c.a, 30); }
      else { const n = Number(c.a); if (!Number.isInteger(n) || n < 0 || n > 9999) return null; o.a = n; o.u = txt(c.u, 6); }
      out.push({ c: o });
    } else return null;
  }
  return out;
}
const cleanDue = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) ? String(d) : '';
const cleanMins = n => Math.max(0, Math.min(180, parseInt(n, 10) || 0));
const cleanTarget = t => Array.isArray(t) ? [...new Set(t.map(cleanSeat).filter(Boolean))].slice(0, 60) : [];
const hwRow = r => ({ id: r.id, title: r.title, descr: r.descr, coins: !!r.coins, due: r.due || '', mins: r.mins | 0, shuf: !!r.shuf, target: JSON.parse(r.target || '[]'), items: JSON.parse(r.items || '[]'), created: r.created });
function hwWrites(db, code, seat, fresh, guarded) {
  const out = [];
  for (const e of fresh) {
    const id = parseInt(e.hw, 10);
    if (!id || !Array.isArray(e.hr) || !e.hr.length || e.hr.length > 60) continue;
    const hr = e.hr.map(x => Array.isArray(x) ? [x[0] ? 1 : 0, Math.max(1, Math.min(3, x[1] | 0 || 1))] : null);
    if (hr.includes(null)) continue;
    const score = hr.reduce((a, x) => a + x[0], 0);
    out.push(guarded("INSERT INTO m2_hwres (code, hw, seat, res, score, total) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM m2_hw WHERE id=? AND code=? AND (due='' OR due >= date('now','+8 hours'))) AND /*current*/ ON CONFLICT (code, hw, seat) DO NOTHING",
      code, id, seat, JSON.stringify(hr), score, hr.length, id, code));
  }
  return out;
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
        case 'hwmine': {          // 學生：取得自己的老師作業＋自己的成績
          if (!(await getClass(db, code))) return err('找不到這個班級代碼，請問老師');
          if (!seat) return err('請輸入你的名字（1～10 個字）');
          const hs = await db.prepare('SELECT * FROM m2_hw WHERE code=? ORDER BY id DESC LIMIT 60').bind(code).all();
          const rs = await db.prepare('SELECT hw, res, score, total FROM m2_hwres WHERE code=? AND seat=?').bind(code, seat).all();
          const mine = new Map(rs.results.map(r => [r.hw, { r: JSON.parse(r.res), score: r.score, total: r.total }]));
          return json({ list: hs.results.map(hwRow).filter(h => !h.target.length || h.target.includes(seat)).map(h => ({ ...h, res: mine.get(h.id) || null })) });
        }
        case 'hwlist': {
          if (!(await teacherOk(db, code, b.pin))) return err('班級代碼或老師密碼不對', 403);
          const hs = await db.prepare('SELECT * FROM m2_hw WHERE code=? ORDER BY id DESC LIMIT 100').bind(code).all();
          const cn = await db.prepare('SELECT hw, COUNT(*) n FROM m2_hwres WHERE code=? GROUP BY hw').bind(code).all();
          const m = new Map(cn.results.map(r => [r.hw, r.n]));
          return json({ list: hs.results.map(hwRow).map(h => ({ ...h, done: m.get(h.id) || 0 })) });
        }
        case 'hwsave': {
          if (!(await teacherOk(db, code, b.pin))) return err('班級代碼或老師密碼不對', 403);
          const h = b.hw || {}, title = txt(h.title, 40); if (!title) return err('作業要有名稱');
          const target = cleanTarget(h.target), id = parseInt(h.id, 10) || 0;
          if (id) {
            const old = await db.prepare('SELECT * FROM m2_hw WHERE id=? AND code=?').bind(id, code).first(); if (!old) return err('找不到這份作業');
            const n = await db.prepare('SELECT COUNT(*) n FROM m2_hwres WHERE hw=? AND code=?').bind(id, code).first();
            let items = old.items;
            if (!n.n) { const it = cleanItems(h.items); if (!it) return err('題目內容不正確'); items = JSON.stringify(it); }
            await db.prepare('UPDATE m2_hw SET title=?, descr=?, coins=?, due=?, mins=?, shuf=?, target=?, items=? WHERE id=? AND code=?').bind(title, txt(h.descr, 200), h.coins ? 1 : 0, cleanDue(h.due), cleanMins(h.mins), h.shuf ? 1 : 0, JSON.stringify(target), items, id, code).run();
            return json({ ok: true, id });
          }
          const it = cleanItems(h.items); if (!it) return err('請先加入題目（最多 60 題）');
          const r = await db.prepare('INSERT INTO m2_hw (code, title, descr, coins, due, mins, shuf, target, items) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(code, title, txt(h.descr, 200), h.coins ? 1 : 0, cleanDue(h.due), cleanMins(h.mins), h.shuf ? 1 : 0, JSON.stringify(target), JSON.stringify(it)).run();
          const row = await db.prepare('SELECT id FROM m2_hw WHERE code=? ORDER BY id DESC LIMIT 1').bind(code).first();
          return json({ ok: true, id: row.id });
        }
        case 'hwdel': {
          if (!(await teacherOk(db, code, b.pin))) return err('班級代碼或老師密碼不對', 403);
          const id = parseInt(b.id, 10) || 0;
          await db.batch([db.prepare('DELETE FROM m2_hwres WHERE hw=? AND code=?').bind(id, code), db.prepare('DELETE FROM m2_hw WHERE id=? AND code=?').bind(id, code)]);
          return json({ ok: true });
        }
        case 'hwreport': {
          if (!(await teacherOk(db, code, b.pin))) return err('班級代碼或老師密碼不對', 403);
          const id = parseInt(b.id, 10) || 0;
          const h = await db.prepare('SELECT * FROM m2_hw WHERE id=? AND code=?').bind(id, code).first(); if (!h) return err('找不到這份作業');
          const rs = await db.prepare('SELECT seat, res, score, total, at FROM m2_hwres WHERE hw=? AND code=?').bind(id, code).all();
          const st = await db.prepare('SELECT seat FROM m2_students WHERE code=?').bind(code).all();
          return json({ hw: hwRow(h), results: rs.results.map(r => ({ seat: r.seat, r: JSON.parse(r.res), score: r.score, total: r.total, at: r.at })), students: st.results.map(s => s.seat) });
        }
        case 'rank': {
          const r = await db.prepare('SELECT s.seat, s.best, s.earned, x.acc FROM m2_students s LEFT JOIN m2_extra x ON x.code=s.code AND x.seat=s.seat WHERE s.code=?').bind(code).all();
          const dk = a => { try { return dlKinds(JSON.parse(a || '{}').dl); } catch (e) { return 0; } };
          return json({ list: r.results.map(x => ({ seat: x.seat, best: x.best, earned: x.earned, dolls: dk(x.acc) })) });
        }
        case 'teacher': {
          const c = await teacherOk(db, code, b.pin); if (!c) return err('班級代碼或老師密碼不對', 403);
          const st = await db.prepare('SELECT s.seat, s.coins, s.earned, s.best, s.stars, x.acc FROM m2_students s LEFT JOIN m2_extra x ON x.code=s.code AND x.seat=s.seat WHERE s.code=? ORDER BY s.seat').bind(code).all();
          const rd = await db.prepare("SELECT id, seat, at FROM m2_redeems WHERE code=? AND status='pending' ORDER BY id").bind(code).all();
          return json({ name: c.name, students: st.results.map(s => ({ seat: s.seat, coins: s.coins, earned: s.earned, best: s.best, dolls: (() => { try { return dlKinds(JSON.parse(s.acc || '{}').dl); } catch (e) { return 0; } })(), stars: Object.values(JSON.parse(s.stars || '{}')).reduce((a, x) => a + x, 0) })), redeems: rd.results });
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
