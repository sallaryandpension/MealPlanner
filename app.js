import { loadState, saveState } from './db.js';
import * as R from './rules.js';

// Shown at the bottom of Settings, to check that the phone loaded the latest version. Bump on every release.
const APP_VERSION = '2026-12-08 (12)';
// The reminder server (Cloudflare Worker). For local testing: localStorage['mealplan.server'] = 'http://localhost:8787'
const SERVER = (localStorage.getItem('mealplan.server') || 'https://meal-plan-reminders.sallaryandpension.workers.dev').replace(/\/+$/, '');
const main = document.getElementById('main');
const dlg = document.getElementById('dlg');
const tabs = document.getElementById('tabs');
const TITLES = { week: 'תכנון ארוחות', prep: 'לו״ז הכנות', shop: 'רשימת קניות', settings: 'הגדרות' };
const DEFAULT_SETTINGS = {
  breakfastTime: '08:00', lunchTime: '13:00', dinnerTime: '19:00', quietStart: '23:00', quietEnd: '07:00',
  planningDay: 6, planningTime: '20:00', planningMessage: R.DEFAULT_PLAN_MESSAGE,
};
const DEFAULT_PUSH = { deviceKey: '', vapidKey: '', enabled: false, lastSync: 0, lastError: '', pending: null };
const DOC_KEYS = ['types', 'meals', 'settings', 'taskStatus', 'shopping', 'phrases'];
let state, view = 'week', weekOffset = 0, saveTimer, syncTimer, loginMode = 'login';

// ---------- helpers ----------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = cat => (R.ACTIONS[cat] || R.ACTIONS.none).icon;
const typeById = id => state.types.find(t => t.id === id);
const curWeek = () => R.addDays(R.weekStart(new Date()), weekOffset * 7);
const me = () => state.auth?.user?.id;
const other = () => R.otherUser(me());

function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveState(state).catch(e => toast('שגיאה בשמירה: ' + e.message)), 150);
}
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 2600);
}
function freshState() {
  return {
    version: 3, typesVersion: R.TYPES_VERSION, settings: { ...DEFAULT_SETTINGS }, types: structuredClone(R.DEFAULT_TYPES),
    meals: [], taskStatus: {}, shopping: {}, phrases: {}, push: { ...DEFAULT_PUSH }, auth: null, docVersion: 0, outbox: [],
  };
}
// Version 1 had recipes; each old meal becomes one item whose note is the old meal name.
function oldMealToItems(m) {
  const n = m.name || '';
  const typeId = /דג|סלמון|אמנון|בקלה|לברק|דניס|מושט/.test(n) ? 't-fish'
    : /עוף|שניצל|חזה|כרעי|פרגיות|כנפיים|שוקיים/.test(n) ? 't-chicken'
    : /בשר|טחון|קציצות|בולונז|המבורגר|סטייק|צלי|אסאדו/.test(n) ? 't-beef' : '';
  const frozen = !Object.values(m.frozen || {}).includes(false);
  return [{ id: R.uid(), typeId, note: n, frozen }];
}
function fixMeals(meals) {
  return (Array.isArray(meals) ? meals : []).map(m => {
    const meal = Array.isArray(m.items) ? m : { id: m.id, date: m.date, time: m.time, items: oldMealToItems(m) };
    if (!R.SLOTS[meal.slot]) meal.slot = R.slotFromTime(meal.time);  // meals saved with a clock time
    return meal;
  });
}
function migrate(s) {
  const v1 = !s.version || s.version < 2;
  const types = Array.isArray(s.types) && s.types.length
    ? R.upgradeTypes(s.types, s.settings?.typesVersion || s.typesVersion || 1) : structuredClone(R.DEFAULT_TYPES);
  return {
    version: 3,
    typesVersion: R.TYPES_VERSION,
    settings: { ...DEFAULT_SETTINGS, ...(s.settings || {}) },
    types,
    meals: fixMeals(s.meals),
    taskStatus: v1 ? {} : s.taskStatus || {},
    shopping: s.shopping || {},
    phrases: s.phrases || {},
    push: { ...DEFAULT_PUSH, ...(s.push || {}) },
    auth: s.auth || null,
    docVersion: s.docVersion || 0,
    outbox: Array.isArray(s.outbox) ? s.outbox : [],
  };
}
const docFromState = () => Object.fromEntries(DOC_KEYS.map(k => [k, structuredClone(state[k])]));

// ---------- server ----------
async function api(path, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (state.auth?.token) headers.Authorization = 'Bearer ' + state.auth.token;
  const res = await fetch(SERVER + path, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && state.auth && !path.startsWith('/auth/')) { signedOut(); throw new Error('צריך להתחבר מחדש'); }
  if (!res.ok) throw new Error(data.error || `שגיאת שרת ${res.status}`);
  return data;
}
function signedOut() {
  state.auth = null;
  state.push.enabled = false;
  persist();
  render();
}

// ---------- shared plan: every change is an operation sent to the server ----------
// The change is applied here at once (works offline), queued, and sent; the server's merged plan comes back.
function commit(op) {
  R.applyOp(state, op, me());
  state.outbox.push(op);
  persist();
  scheduleSync(400);
}
function applyServerDoc(doc, version) {
  const d = R.normalizeDoc(doc);
  for (const k of DOC_KEYS) state[k] = d[k];
  state.settings = { ...DEFAULT_SETTINGS, ...state.settings };
  state.meals = fixMeals(state.meals);
  state.docVersion = version;
  for (const op of state.outbox) { try { R.applyOp(state, op, me()); } catch { /* dropped by the server anyway */ } }
  // The shared plan gets new default types once; the version is kept in the shared settings.
  const v = state.settings.typesVersion || 2;
  if (v < R.TYPES_VERSION) {
    commit({ t: 'types.set', types: R.upgradeTypes(state.types, v) });
    commit({ t: 'settings.set', settings: { typesVersion: R.TYPES_VERSION } });
  }
}
let syncing = false, syncAgain = false;
function scheduleSync(ms = 1500) {
  if (!state.auth) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, ms);
}
async function syncNow() {
  if (!state.auth) return;
  if (syncing) { syncAgain = true; return; }
  syncing = true;
  const before = state.docVersion;
  try {
    const sending = state.outbox.slice();
    const r = sending.length ? await api('/state/ops', { ops: sending }) : await api('/state/get', {});
    state.outbox = state.outbox.slice(sending.length);
    applyServerDoc(r.doc, r.version);
    persist();
    if (state.docVersion !== before || sending.length) softRender();
    if (state.push.enabled) await pushSync();
  } catch (e) {
    if (state.auth) console.warn('sync:', e.message);
  } finally {
    syncing = false;
    if (syncAgain) { syncAgain = false; scheduleSync(200); }
  }
}
// Re-draw unless the user is typing in the page, or a dialog is open.
function softRender() {
  const a = document.activeElement;
  if (dlg.open || (a && main.contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName))) return;
  render();
}

// ---------- tasks ----------
function decorate(t, meal) {
  const st = state.taskStatus[t.id];
  const now = new Date();
  let fireAt = t.fireAt, status;
  if (st?.status === 'done') status = 'done';
  else {
    if (st?.status === 'snoozed') fireAt = new Date(st.until);
    if (t.mealAt < now) status = 'missed';
    else if (fireAt <= now) status = 'due';
    else status = st?.status === 'snoozed' ? 'snoozed' : 'pending';
  }
  return { ...t, fireAt, status, meal };
}
const tasksForMeal = m => R.computeMealTasks(m, state.types, state.settings).map(t => decorate(t, m));
const allTasks = () => state.meals.flatMap(tasksForMeal);
function mealsInWeek(ws) {
  const a = R.ymd(ws), b = R.ymd(R.addDays(ws, 7));
  return state.meals.filter(m => m.date >= a && m.date < b)
    .sort((x, y) => x.date.localeCompare(y.date) || R.SLOT_ORDER.indexOf(x.slot) - R.SLOT_ORDER.indexOf(y.slot));
}
const when = d => `${R.DAYS_SHORT[d.getDay()]} ${R.fmtHM(d)}`;

// ---------- shared pieces ----------
function weekNav(ws) {
  const labels = { '-1': 'שבוע שעבר', 0: 'השבוע', 1: 'שבוע הבא' };
  return `<div class="weeknav">
    <button class="icon-btn" data-act="week-prev" aria-label="שבוע קודם">→</button>
    <button class="wn-label" data-act="week-today"><strong>${labels[weekOffset] || 'שבוע'}</strong>
      <span>${R.fmtDM(ws)}–${R.fmtDM(R.addDays(ws, 6))}</span></button>
    <button class="icon-btn" data-act="week-next" aria-label="שבוע הבא">←</button>
  </div>`;
}
function taskRow(t) {
  const id = esc(t.id);
  const btns = t.status === 'done'
    ? `<button class="btn small ghost" data-act="task-undo" data-id="${id}">ביטול</button>`
    : t.status === 'missed' ? ''
    : `<button class="btn small primary" data-act="task-done" data-id="${id}">בוצע</button>
       <button class="btn small ghost" data-act="task-snooze" data-id="${id}">נודניק</button>`;
  const notes = [
    t.status === 'due' ? '<b class="due-txt">עכשיו!</b>' : '',
    t.status === 'snoozed' ? 'נדחה' : '',
    t.status === 'missed' ? 'לא בוצע' : '',
    t.adjusted ? 'הוקדם בגלל שעות שקט' : '',
    t.custom ? (t.tooShort ? `⚠️ שעה שנבחרה ידנית – רק ${R.leadText(t.leadHours)} לפני` : 'שעה שנבחרה ידנית') : '',
  ].filter(Boolean).join(' · ');
  return `<div class="task ${t.status}" data-task-id="${id}">
    <div class="t-when">${when(t.fireAt)}</div>
    <div class="t-body">
      <div class="t-title">${icon(t.cat)} ${esc(t.title)}</div>
      <div class="t-sub">לארוחת ${R.slotLabel(t.meal)} של ${R.DAYS[t.mealAt.getDay()]}${notes ? ' · ' + notes : ''}</div>
    </div>
    <div class="t-act">${btns}</div>
  </div>`;
}

// ---------- login ----------
let usersInfo = null;
function viewLogin() {
  if (loginMode === 'reset') {
    return `<section class="card form login">
      <h2>שכחתי סיסמה 🔑</h2>
      <p class="muted">מקלידים את האימייל שנרשמת איתו ובוחרים סיסמה חדשה.</p>
      <form id="loginForm">
        <label>אימייל<input type="email" name="email" autocomplete="username" dir="ltr" required></label>
        <label>סיסמה חדשה (6 תווים לפחות)<input type="password" name="password" autocomplete="new-password" dir="ltr" minlength="6" required></label>
        <button class="btn primary wide">שמירת הסיסמה וכניסה</button>
        <p class="err" id="loginErr"></p>
      </form>
      <button class="link-btn" data-act="login-back">→ חזרה לכניסה</button>
    </section>`;
  }
  const reg = loginMode === 'register';
  const users = usersInfo?.users || Object.entries(R.USERS).map(([id, name]) => ({ id, name, registered: false }));
  const free = users.filter(u => !u.registered);
  return `<section class="card form login">
    <h2>שלום! 👋</h2>
    <p class="muted">מתחברים פעם אחת, ונשארים מחוברים עד שבוחרים לצאת. הדר ואור רואים את אותו תכנון ארוחות.</p>
    <div class="segs" role="radiogroup">
      <label class="seg"><input type="radio" name="mode" value="login"${reg ? '' : ' checked'} data-act="login-mode"><span>כניסה</span></label>
      <label class="seg"><input type="radio" name="mode" value="register"${reg ? ' checked' : ''} data-act="login-mode"><span>הרשמה ראשונה</span></label>
    </div>
    <form id="loginForm">
      ${reg ? `<p class="lbl">מי את/ה?</p><div class="segs">${users.map(u => `<label class="seg"><input type="radio" name="userId" value="${u.id}"${u.registered ? ' disabled' : ''}${free[0]?.id === u.id ? ' checked' : ''}><span>${u.name}${u.registered ? ' ✔' : ''}</span></label>`).join('')}</div>
        ${!free.length ? '<p class="muted">שני המשתמשים כבר נרשמו – בוחרים "כניסה".</p>' : ''}` : ''}
      <label>אימייל<input type="email" name="email" autocomplete="username" dir="ltr" required></label>
      <label>סיסמה${reg ? ' (6 תווים לפחות)' : ''}<input type="password" name="password" autocomplete="${reg ? 'new-password' : 'current-password'}" dir="ltr" minlength="${reg ? 6 : 1}" required></label>
      <button class="btn primary wide"${reg && !free.length ? ' disabled' : ''}>${reg ? 'הרשמה' : 'כניסה'}</button>
      <p class="err" id="loginErr"></p>
    </form>
    ${reg ? '' : '<button class="link-btn" data-act="login-forgot">שכחתי סיסמה</button>'}
  </section>`;
}
async function loadUsersInfo() {
  try { usersInfo = await api('/auth/users'); } catch { usersInfo = null; }
  if (!state.auth) render();
}
async function submitLogin(f) {
  const err = document.getElementById('loginErr');
  const btn = f.querySelector('button');
  err.textContent = '';
  btn.disabled = true;
  try {
    const body = { email: f.elements.email.value, password: f.elements.password.value };
    if (loginMode === 'register') body.userId = f.querySelector('input[name=userId]:checked')?.value;
    const r = await api({ register: '/auth/register', reset: '/auth/reset' }[loginMode] || '/auth/login', body);
    const wasReset = loginMode === 'reset';
    loginMode = 'login';
    state.auth = { token: r.token, user: r.user };
    // The first phone to log in uploads the plan it already has; otherwise the shared plan replaces this phone's.
    const s = await api('/state/get', {});
    if (s.version === 0) {
      const local = docFromState();
      delete local.phrases;
      const r2 = await api('/state/ops', { ops: [{ t: 'init', doc: local }] });
      state.outbox = [];
      applyServerDoc(r2.doc, r2.version);
    } else {
      state.outbox = [];
      applyServerDoc(s.doc, s.version);
    }
    persist();
    view = 'week';
    render();
    toast(wasReset ? `הסיסמה עודכנה ✔ ברוך/ה הבא/ה, ${r.user.name}!` : `ברוך/ה הבא/ה, ${r.user.name}!`);
    if (state.push.enabled) pushSync();
  } catch (e) {
    err.textContent = e.message;
    btn.disabled = false;
  }
}

// ---------- views ----------
function viewWeek() {
  const ws = curWeek(), now = new Date(), today = R.ymd(now);
  const meals = mealsInWeek(ws);
  let html = weekNav(ws);
  if (weekOffset === 0 && now.getDay() === Number(state.settings.planningDay)
    && !R.weekIsPlanned(state, R.ymd(R.addDays(ws, 7)))) {
    html += `<div class="banner">🗓️ ${esc(state.settings.planningMessage || R.DEFAULT_PLAN_MESSAGE)} <button class="btn small primary" data-act="week-next">לתכנון</button></div>`;
  }
  if (weekOffset === 0) {
    const next = allTasks().filter(t => ['due', 'pending', 'snoozed'].includes(t.status))
      .sort((a, b) => a.fireAt - b.fireAt).slice(0, 3);
    if (next.length) html += `<section class="card next"><h2>ההכנות הבאות</h2>${next.map(taskRow).join('')}</section>`;
  }
  for (let i = 0; i < 7; i++) {
    const d = R.addDays(ws, i), key = R.ymd(d);
    const dayMeals = meals.filter(m => m.date === key);
    html += `<section class="day${key === today ? ' today' : ''}${key < today ? ' past' : ''}">
      <div class="day-h"><h3>${R.DAYS[i]} <span class="muted">${R.fmtDM(d)}</span></h3>
        <button class="add" data-act="add-meal" data-date="${key}">+ ארוחה</button></div>
      ${dayMeals.map(mealCard).join('')}
    </section>`;
  }
  return html;
}
function mealCard(m) {
  const items = (m.items || []).map(i => {
    const t = typeById(i.typeId);
    const option = R.prepOption(i, t);
    const frozen = t?.action === 'thaw' && option ? ` <span class="badge">קפוא${option.label ? ' · ' + esc(option.label) : ''}</span>` : '';
    const name = t?.id === 't-none' && i.note ? '' : t?.name || '';   // a no-thaw meal is known by its note
    return `<span class="m-item">${t?.icon || '🍽️'} <b>${esc(name)}</b>${i.note ? `${name ? ' – ' : ''}${esc(i.note)}` : ''}${frozen}</span>`;
  }).join('');
  const chips = tasksForMeal(m).map(t => `<span class="chip ${t.status}">${icon(t.cat)} ${when(t.fireAt)}</span>`).join('');
  return `<button class="meal" data-act="edit-meal" data-id="${m.id}">
    <span class="m-time">${R.slotLabel(m)}</span>
    <span class="m-body">${items}${chips ? `<span class="chips">${chips}</span>` : ''}</span>
  </button>`;
}

function viewPrep() {
  const ws = curWeek(), we = R.addDays(ws, 7);
  const inWeek = d => d >= ws && d < we;
  const tasks = allTasks().filter(t => inWeek(t.fireAt) || inWeek(t.mealAt)).sort((a, b) => a.fireAt - b.fireAt);
  let html = weekNav(ws);
  if (!tasks.length) return html + `<p class="empty">אין הכנות לשבוע הזה.<br>מוסיפים ארוחות במסך "השבוע".</p>`;
  let lastDay = '';
  for (const t of tasks) {
    const day = R.ymd(t.fireAt);
    if (day !== lastDay) {
      html += `<h3 class="grp">${R.DAYS[t.fireAt.getDay()]} <span class="muted">${R.fmtDM(t.fireAt)}</span></h3>`;
      lastDay = day;
    }
    html += taskRow(t);
  }
  return html;
}

// Shopping list: everything planned this week that is not already in the freezer, plus items added by hand.
const shopWeek = () => structuredClone(state.shopping[R.ymd(curWeek())] || { checked: {}, extra: [] });
const saveShopWeek = value => commit({ t: 'shop.set', week: R.ymd(curWeek()), value });
function shopData(ws) {
  const key = R.ymd(ws);
  const sh = state.shopping[key] || { checked: {}, extra: [] };
  const items = [];
  for (const m of mealsInWeek(ws)) {
    for (const i of m.items || []) {
      const t = typeById(i.typeId);
      if (t?.action === 'thaw' && i.frozen !== false) continue; // already in the freezer
      if (t?.id === 't-none' && !i.note) continue;              // nothing to buy by name
      items.push({ key: `m:${m.id}:${i.id}`, name: R.itemLabel(i, t), sub: R.DAYS[R.parseYmd(m.date).getDay()], aisle: R.guessAisle(t && t.id !== 't-none' ? t.name : i.note) });
    }
  }
  for (const x of sh.extra || []) items.push({ key: 'x:' + x.id, name: x.name, aisle: R.guessAisle(x.name), extra: x.id });
  items.forEach(i => (i.checked = !!sh.checked?.[i.key]));
  return { key, items };
}
function viewShop() {
  const ws = curWeek();
  const { items } = shopData(ws);
  let html = weekNav(ws) + `<form id="shopAdd" class="inline-form">
    <input name="item" placeholder="להוסיף פריט לרשימה…" autocomplete="off">
    <button class="btn primary">הוספה</button></form>`;
  if (!items.length) {
    html += `<p class="empty">הרשימה ריקה.<br>מה שמתוכנן לשבוע ולא מסומן "קפוא" נכנס לכאן אוטומטית, ואפשר להוסיף פריטים ידנית.</p>`;
  } else {
    for (const aisle of R.AISLES) {
      const list = items.filter(i => i.aisle === aisle).sort((a, b) => a.checked - b.checked || a.name.localeCompare(b.name, 'he'));
      if (!list.length) continue;
      html += `<section class="card shop"><h3>${aisle}</h3>${list.map(i => `
        <div class="shop-row${i.checked ? ' checked' : ''}">
          <label class="check"><input type="checkbox" data-shop-key="${esc(i.key)}"${i.checked ? ' checked' : ''}>
            <span class="s-name">${esc(i.name)}</span>${i.sub ? ` <span class="s-qty">${esc(i.sub)}</span>` : ''}</label>
          ${i.extra ? `<button class="icon-btn small" data-act="shop-del-extra" data-id="${i.extra}" aria-label="הסרה">✕</button>` : ''}
        </div>`).join('')}</section>`;
    }
    html += `<div class="actions"><button class="btn primary" data-act="shop-share">שיתוף (וואטסאפ)</button>
      <button class="btn ghost" data-act="shop-clear">ניקוי מה שסומן</button></div>`;
  }
  html += `<p class="muted note">מה שמסומן "קפוא" לא נכנס לרשימה – הוא כבר במקפיא.</p>`;
  return html;
}

const optRow = (o = {}) => `<div class="opt-row" data-opt-id="${esc(o.id || R.uid())}">
    <input class="op-label" value="${esc(o.label)}" placeholder="למשל: עבה" aria-label="שם הזמן" maxlength="30">
    <label class="ty-hours"><input type="number" class="op-h" min="0" step="0.5" inputmode="decimal" value="${o.hours ?? 12}"> ש׳ לפני</label>
    <button type="button" class="icon-btn small" data-act="del-opt" aria-label="הסרת הזמן">✕</button>
  </div>`;
function typeRow(t = {}) {
  const actOpts = Object.entries(R.ACTIONS).map(([k, a]) => `<option value="${k}"${k === (t.action || 'thaw') ? ' selected' : ''}>${a.label}</option>`).join('');
  return `<div class="type-row" data-type-id="${esc(t.id || R.uid())}">
    <input class="ty-icon" value="${esc(t.icon || '🍽️')}" aria-label="סמל" maxlength="4">
    <input class="ty-name" value="${esc(t.name)}" placeholder="למשל: הודו" aria-label="שם">
    <button type="button" class="icon-btn small" data-act="del-row" aria-label="הסרה">✕</button>
    <select class="ty-action" aria-label="הכנה">${actOpts}</select>
    <div class="ty-opts"${t.action === 'none' ? ' hidden' : ''}>
      <div class="opt-list">${R.typeOptions({ hours: 24, ...t }).map(optRow).join('')}</div>
      <button type="button" class="link-btn" data-act="add-opt">+ זמן נוסף</button>
    </div>
  </div>`;
}
const phraseRow = (p = {}) => `<div class="phrase-row" data-phrase-id="${esc(p.id || R.uid())}">
    <input class="ph-text" value="${esc(p.text)}" placeholder="למשל: את הכי טובה 💛" maxlength="200">
    <button type="button" class="icon-btn small" data-act="del-row" aria-label="הסרה">✕</button>
  </div>`;
function viewSettings() {
  const s = state.settings;
  const otherName = R.USERS[other()];
  const dayOpts = R.DAYS.map((d, i) => `<option value="${i}"${Number(s.planningDay) === i ? ' selected' : ''}>${d}</option>`).join('');
  return `<section class="card form">
      <h2>החשבון שלי</h2>
      <p>מחובר/ת כ<b>${esc(state.auth.user.name)}</b></p>
      <button class="btn ghost danger" data-act="logout">יציאה</button>
    </section>
    <section class="card form">
      <h2>משפטים ל${otherName} 💌</h2>
      <p class="muted">כל התראה ש${otherName} מקבל/ת תכלול משפט אקראי מהרשימה הזו. ${otherName} לא רואה אותם באפליקציה – רק בהתראות.</p>
      <div id="phrases">${(state.phrases[other()] || []).map(phraseRow).join('')}</div>
      <button class="btn small" data-act="add-phrase">+ משפט</button>
    </section>
    <section class="card form">
      <h2>תכנון שבועי</h2>
      <div class="row2"><label>יום<select data-setting="planningDay">${dayOpts}</select></label>
      <label>בשעה<input type="time" data-setting="planningTime" value="${s.planningTime}"></label></div>
      <label>ההודעה<input data-setting="planningMessage" value="${esc(s.planningMessage)}" maxlength="120"></label>
      <p class="muted">נשלחת לשניכם. אם בשבוע הבא יש יום בלי ארוחה, היא נשלחת שוב אחרי 10, 20 ו-30 דקות.</p>
    </section>
    <section class="card form">
      <h2>סוגי מנות</h2>
      <p class="muted">מה אפשר לבחור בכל ארוחה, ומתי להזכיר. לכל סוג אפשר להגדיר כמה זמנים, למשל עוף עבה ועוף דק. הראשון הוא ברירת המחדל.</p>
      <div id="types">${state.types.map(typeRow).join('')}</div>
      <button class="btn small" data-act="add-type">+ סוג</button>
    </section>
    <section class="card form">
      <h2>זמנים</h2>
      <p class="muted">באיזו שעה בערך כל ארוחה – לפי זה מחושבות התזכורות.</p>
      <div class="row3 slots3"><label>בוקר<input type="time" data-setting="breakfastTime" value="${s.breakfastTime}"></label>
      <label>צהריים<input type="time" data-setting="lunchTime" value="${s.lunchTime}"></label>
      <label>ערב<input type="time" data-setting="dinnerTime" value="${s.dinnerTime}"></label></div>
      <div class="row2"><label>שעות שקט מ־<input type="time" data-setting="quietStart" value="${s.quietStart}"></label>
      <label>עד<input type="time" data-setting="quietEnd" value="${s.quietEnd}"></label></div>
      <p class="muted">תזכורת שנופלת בשעות השקט מוקדמת לחצי שעה לפני תחילתן, אף פעם לא נדחית.</p>
    </section>
    ${pushCard()}
    <section class="card form">
      <h2>גיבוי</h2>
      <p class="muted">התכנון שמור בשרת ומשותף לשניכם. אפשר גם לשמור עותק לקובץ.</p>
      <div class="actions"><button class="btn primary" data-act="export">שמירת גיבוי</button>
        <button class="btn" data-act="import">שחזור מגיבוי</button></div>
      <input type="file" id="importFile" accept="application/json,.json" hidden>
    </section>
    <section class="card form">
      <h2>בטיחות מזון</h2>
      <p class="muted">הזמנים מבוססים על הפשרה במקרר, לא על השיש. נתח גדול (צלי, עוף שלם) צריך יותר זמן. מומלץ לבדוק מול הנחיות משרד הבריאות.</p>
    </section>
    <p class="muted version">גרסה ${APP_VERSION}</p>`;
}
function saveTypes() {
  const types = [...document.querySelectorAll('#types .type-row')].map(r => {
    const action = r.querySelector('.ty-action').value;
    r.querySelector('.ty-opts').hidden = action === 'none';
    const options = [...r.querySelectorAll('.opt-row')].map(o => ({
      id: o.dataset.optId, label: o.querySelector('.op-label').value.trim(),
      hours: Math.max(0, Number(o.querySelector('.op-h').value) || 0),
    }));
    return {
      id: r.dataset.typeId,
      icon: r.querySelector('.ty-icon').value.trim() || '🍽️',
      name: r.querySelector('.ty-name').value.trim(),
      action, hours: options[0].hours, options,
    };
  }).filter(t => t.name);
  commit({ t: 'types.set', types });
  toast('נשמר');
}
function savePhrases() {
  const list = [...document.querySelectorAll('#phrases .phrase-row')]
    .map(r => ({ id: r.dataset.phraseId, text: r.querySelector('.ph-text').value.trim() })).filter(p => p.text);
  commit({ t: 'phrases.set', to: other(), list });
  toast('נשמר');
}

const VIEWS = { week: viewWeek, prep: viewPrep, shop: viewShop, settings: viewSettings };
// ---------- messages to the other person ----------
const QUICK_MESSAGES = ['להוציא את העוף מהמקפיא? 🍗', 'מה אוכלים היום?', 'אני בדרך הביתה 🚗', 'האוכל מוכן! 🍽️', 'צריך משהו מהסופר? 🛒', 'תודה על הארוחה ❤️'];
function openMessage() {
  const to = R.USERS[other()];
  dlg.innerHTML = `<form class="sheet" id="msgForm">
    <header class="sheet-h"><h2>💬 התראה ל${to}</h2>
      <button type="button" class="icon-btn" data-act="close" aria-label="סגירה">✕</button></header>
    <p class="muted">ההודעה תקפוץ ל${to} בטלפון מיד.</p>
    <div class="type-chips">${QUICK_MESSAGES.map(q => `<button type="button" class="type-chip" data-act="msg-quick" data-text="${esc(q)}">${esc(q)}</button>`).join('')}</div>
    <label>ההודעה<textarea name="text" rows="3" maxlength="300" placeholder="כותבים כאן…"></textarea></label>
    <footer class="sheet-f"><button type="submit" class="btn primary">שליחה ל${to} 💬</button></footer>
  </form>`;
  const f = document.getElementById('msgForm');
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const text = f.elements.text.value.trim();
    if (!text) { toast('כותבים הודעה או בוחרים אחת מהמוכנות'); return; }
    const btn = f.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      const r = await api('/push/message', { text });
      dlg.close();
      toast(r.ok ? `נשלח ל${r.to} ✔` : `ל${r.to} עוד לא הופעלו התראות בטלפון – ההודעה לא הגיעה`);
    } catch (err) {
      toast('השליחה נכשלה: ' + err.message);
      btn.disabled = false;
    }
  });
  dlg.showModal();
}

function render() {
  const loggedIn = !!state.auth;
  tabs.hidden = !loggedIn;
  document.getElementById('msgBtn').hidden = !loggedIn;
  if (loggedIn) document.getElementById('msgTo').textContent = R.USERS[other()];
  main.innerHTML = loggedIn ? VIEWS[view]() : viewLogin();
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.view === view));
  document.getElementById('title').textContent = loggedIn ? TITLES[view] : 'תכנון ארוחות';
}

// ---------- phone reminders (Web Push through the reminder server) ----------
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const b64uToBytes = s => {
  const t = s.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(t + '==='.slice((t.length + 3) % 4)), c => c.charCodeAt(0));
};
const randomKey = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function pushCard() {
  const p = state.push;
  const iosHint = isIOS && !isStandalone()
    ? '<p class="warn-box">באייפון ההתראות עובדות רק כשפותחים את האפליקציה מהאייקון במסך הבית (שיתוף ← הוספה למסך הבית).</p>' : '';
  const buttons = p.enabled
    ? `<button class="btn primary" data-act="push-test">בדיקת התראות</button>
       <button class="btn primary" data-act="push-delay">התראה בעוד 5 שניות</button>
       <button class="btn" data-act="push-sync">סנכרון עכשיו</button>
       <button class="btn ghost danger" data-act="push-off">כיבוי</button>`
    : '<button class="btn primary" data-act="push-on">הפעלת תזכורות</button>';
  return `<section class="card form">
    <h2>תזכורות בטלפון</h2>${iosHint}
    <p class="muted" id="pushStatus">${pushStatusText()}</p>
    <div class="actions">${buttons}</div>
    <ol class="steps" id="pushTest" hidden></ol>
  </section>`;
}
function pushStatusText() {
  const p = state.push;
  let s;
  if (!p.enabled) s = 'לוחצים "הפעלת תזכורות" ומאשרים התראות. כל טלפון מפעיל בנפרד.';
  else {
    s = '✔ התזכורות פעילות בטלפון הזה.';
    if (p.lastSync) s += ` סנכרון אחרון: ${R.fmtDM(new Date(p.lastSync))} ${R.fmtHM(new Date(p.lastSync))}.`;
    if (p.pending != null) s += p.pending === 1 ? ' תזכורת אחת ממתינה.' : ` ${p.pending} תזכורות ממתינות.`;
  }
  if (p.lastError) s += `<br><span class="err">⚠️ ${esc(p.lastError)}</span>`;
  return s;
}
function showPushStatus() {
  const el = document.getElementById('pushStatus');
  if (el) el.innerHTML = pushStatusText();
}

// Must start from a tap: iPhone only shows the permission prompt in response to one.
async function enablePush() {
  if (!pushSupported()) {
    toast(isIOS && !isStandalone() ? 'באייפון: פותחים את האפליקציה מהאייקון במסך הבית' : 'הדפדפן הזה לא תומך בהתראות');
    return;
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') { toast('ההתראות לא אושרו. אפשר לאשר בהגדרות הטלפון'); return; }
  try {
    const reg = await navigator.serviceWorker.ready;
    const publicKey = (await api('/vapid-public-key')).publicKey;
    let sub = await reg.pushManager.getSubscription();
    if (sub && state.push.vapidKey && state.push.vapidKey !== publicKey) { await sub.unsubscribe(); sub = null; }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(publicKey) });
    Object.assign(state.push, { vapidKey: publicKey, deviceKey: state.push.deviceKey || randomKey(), enabled: true, lastError: '' });
    persist();
    await pushSync();
    render();
    toast(state.push.lastError ? 'הופעל, אבל הסנכרון נכשל' : 'התזכורות הופעלו ✔');
  } catch (e) {
    state.push.lastError = e.message;
    persist();
    render();
    toast('ההפעלה נכשלה: ' + e.message);
  }
}

// Reminders both phones get: open prep tasks in the next 14 days, plus the weekly planning message
// (and its repeats after 10, 20 and 30 minutes, which the server skips once next week has a meal every day).
function buildReminders() {
  const now = Date.now(), horizon = now + 14 * 86400e3;
  const list = allTasks()
    .filter(t => t.status !== 'done' && t.status !== 'missed' && t.fireAt.getTime() < horizon && t.fireAt.getTime() > now - 12 * 3600e3)
    .map(t => ({
      id: t.id,
      fireAt: t.fireAt.getTime(),
      title: `${icon(t.cat)} ${t.title}`,
      body: `לארוחת ${R.slotLabel(t.meal)} של ${R.DAYS[t.mealAt.getDay()]}`,
      url: './?task=' + encodeURIComponent(t.id),
    }));
  return [...list, ...planningReminders()].sort((a, b) => a.fireAt - b.fireAt).slice(0, 300);
}
function planningReminders() {
  const s = state.settings, now = Date.now(), out = [];
  const msg = s.planningMessage || R.DEFAULT_PLAN_MESSAGE;
  for (let i = -1; i < 22; i++) {
    const d = R.addDays(new Date(), i);
    if (d.getDay() !== Number(s.planningDay)) continue;
    const at = R.toDate(R.ymd(d), s.planningTime || '20:00').getTime();
    const sunday = R.ymd(R.addDays(R.weekStart(new Date(at)), 7));   // the week that starts after the planning day
    for (const k of [0, 10, 20, 30]) {
      const fireAt = at + k * 60e3;
      if (fireAt < now - 3600e3) continue;
      out.push({
        id: `plan|${R.ymd(d)}|${k}`, fireAt, title: `🗓️ ${msg}`,
        body: k ? 'בשבוע הבא עדיין יש יום בלי ארוחה' : 'נכנסים ובוחרים מה אוכלים בכל יום',
        url: './?view=week&week=next', weekCheck: k ? sunday : undefined,
      });
    }
  }
  return out;
}

// The phone's push address expired (Apple/Google answered 404/410): drop it and register again.
async function renewSubscription() {
  const reg = await navigator.serviceWorker.ready;
  const old = await reg.pushManager.getSubscription();
  await old?.unsubscribe().catch(() => {});
  const key = state.push.vapidKey || (await api('/vapid-public-key')).publicKey;
  try {
    return await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(key) });
  } catch {
    state.push.enabled = false;
    throw new Error('הרישום להתראות פג ולא הצלחתי לחדש אותו לבד. לוחצים שוב "הפעלת תזכורות".');
  }
}
// Registers this phone and sends the reminders. Handles an expired push address and an out-of-date plan.
async function syncWith(sub) {
  const send = s => api('/push/sync', { deviceKey: state.push.deviceKey, subscription: s.toJSON(), version: state.docVersion, reminders: buildReminders() });
  let res = await send(sub);
  if (res.resubscribe) { sub = await renewSubscription(); res = await send(sub); }
  if (res.stale) {   // the other phone changed the plan meanwhile: fetch it, then send again
    const s = await api('/state/get', {});
    applyServerDoc(s.doc, s.version);
    softRender();
    res = await send(sub);
  }
  if (res.resubscribe) throw new Error('גם אחרי רישום מחדש השרת לא מקבל את הטלפון');
  Object.assign(state.push, { lastSync: Date.now(), lastError: res.lastError || '', pending: res.pending });
  return { res, sub };
}
async function pushSync() {
  if (!state.push.enabled || !state.auth || !pushSupported()) return;
  try {
    const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
    if (!sub) { state.push.enabled = false; throw new Error('ההרשמה להתראות בוטלה בטלפון. צריך להפעיל מחדש.'); }
    await syncWith(sub);
  } catch (e) {
    state.push.lastError = navigator.onLine === false ? 'אין אינטרנט – יסונכרן כשהחיבור יחזור' : e.message;
  }
  persist();
  showPushStatus();
}

// Step-by-step check, so a failure says exactly where it stopped.
async function runPushTest() {
  const box = document.getElementById('pushTest');
  const steps = [];
  const draw = () => {
    box.hidden = false;
    box.innerHTML = steps.map(s => `<li class="${s.ok === true ? 'ok' : s.ok === false ? 'bad' : 'run'}">
      <span class="st-mark">${s.ok === true ? '✔' : s.ok === false ? '✖' : '…'}</span>
      <span>${esc(s.text)}${s.hint ? `<span class="st-hint">${esc(s.hint)}</span>` : ''}</span></li>`).join('');
  };
  const step = text => { const s = { text }; steps.push(s); draw(); return s; };
  const pass = (s, text) => { s.ok = true; if (text) s.text = text; draw(); };
  const fail = (s, hint) => { s.ok = false; s.hint = hint; draw(); persist(); showPushStatus(); };
  const service = sub => (/apple/.test(sub?.endpoint) ? 'Apple' : /google/.test(sub?.endpoint) ? 'Google' : 'ההתראות');

  let s = step('1. הרשאה להצגת התראות');
  if (!pushSupported()) return fail(s, isIOS && !isStandalone() ? 'באייפון צריך לפתוח את האפליקציה מהאייקון במסך הבית.' : 'הדפדפן הזה לא תומך בהתראות.');
  if (Notification.permission !== 'granted') {
    return fail(s, Notification.permission === 'denied'
      ? (isIOS ? 'ההתראות חסומות. הגדרות האייפון ← התראות ← ארוחות ← לאפשר.' : 'ההתראות חסומות. הגדרות האתר בדפדפן ← התראות ← לאפשר.')
      : 'לוחצים "הפעלת תזכורות" ומאשרים.');
  }
  pass(s, '1. יש הרשאה להצגת התראות');

  s = step('2. רישום הטלפון לקבלת התראות');
  let sub;
  try {
    sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
    if (!sub) sub = await renewSubscription();
    pass(s, `2. הטלפון רשום לקבלת התראות (${service(sub)})`);
  } catch (e) { return fail(s, e.message); }

  s = step('3. חיבור לשרת התזכורות');
  try {
    ({ sub } = await syncWith(sub));
    pass(s, `3. השרת מחובר – ${state.push.pending ?? 0} תזכורות ממתינות`);
  } catch (e) { return fail(s, e.message); }

  s = step(`4. שליחת התראה דרך ${service(sub)}`);
  try {
    let r = await api('/push/test', { deviceKey: state.push.deviceKey });
    if (r.gone) {
      ({ sub } = await syncWith(await renewSubscription()));
      r = await api('/push/test', { deviceKey: state.push.deviceKey });
    }
    if (r.ok) pass(s, `4. ${service(sub)} קיבלו את ההתראה – היא אמורה להופיע עכשיו`);
    else fail(s, `${service(sub)} החזירו שגיאה ${r.status || ''} ${r.detail || ''}`.trim());
  } catch (e) { fail(s, e.message); }
  persist();
  showPushStatus();
}

// ---------- meal dialog ----------
// Which prep time applies to this item: one of the type's times, or (for thawing) none at all.
function prepSelect(i, t) {
  if (!t || !R.ACTIONS[t.action]?.verb) return '';
  const options = R.typeOptions(t), chosen = R.prepOption(i, t);
  if (t.action !== 'thaw' && options.length < 2) return '';
  const a = R.ACTIONS[t.action];
  return `<select class="ir-prep" aria-label="זמן ${a.label}">
    ${options.map(o => `<option value="${esc(o.id)}"${o === chosen ? ' selected' : ''}>${a.icon} ${a.label}${o.label ? ' – ' + esc(o.label) : ''}: ${R.leadText(o.hours)}</option>`).join('')}
    ${t.action === 'thaw' ? `<option value="none"${chosen ? '' : ' selected'}>ללא הפשרה</option>` : ''}
  </select>`;
}
function itemRow(i) {
  const t = typeById(i.typeId);
  return `<div class="item-row" data-item-id="${esc(i.id)}" data-type-id="${esc(i.typeId)}">
    <span class="ir-name">${t?.icon || '🍽️'} ${esc(t?.name || 'אחר')}</span>
    <input class="ir-note" value="${esc(i.note)}" placeholder="${t?.id === 't-none' ? 'מה אוכלים? למשל: פסטה' : 'הערה, למשל: המבורגר'}">
    <button type="button" class="icon-btn small" data-act="del-row" aria-label="הסרה">✕</button>
    ${prepSelect(i, t)}
    <input type="hidden" class="ir-remind" value="${esc(i.remindAt || '')}">
  </div>`;
}
// The first meal of a day defaults to noon, any further one to evening.
const defaultSlot = (date, exceptId) => (state.meals.some(x => x.date === date && x.id !== exceptId) ? 'dinner' : 'lunch');
const slotButtons = sel => R.SLOT_ORDER.map(k => `<label class="seg"><input type="radio" name="slot" value="${k}"${k === sel ? ' checked' : ''}><span>${R.SLOTS[k].label}</span></label>`).join('');
function openMeal(id, date) {
  const m = id ? structuredClone(state.meals.find(x => x.id === id))
    : { id: null, date, slot: defaultSlot(date), items: [] };
  if (!m) return;
  const chips = state.types.map(t =>
    `<button type="button" class="type-chip" data-act="add-item" data-type="${esc(t.id)}">${t.icon} ${esc(t.name)} +</button>`).join('');
  dlg.innerHTML = `<form class="sheet" id="mealForm">
    <header class="sheet-h"><h2>${id ? 'עריכת ארוחה' : 'ארוחה חדשה'}</h2>
      <button type="button" class="icon-btn" data-act="close" aria-label="סגירה">✕</button></header>
    <label>תאריך<input type="date" name="date" value="${m.date}" required></label>
    <div class="segs" role="radiogroup" aria-label="ארוחה">${slotButtons(m.slot)}</div>
    <h3>מה מבשלים?</h3>
    <div class="type-chips">${chips}</div>
    <div id="items">${(m.items || []).map(itemRow).join('')}</div>
    <p class="muted items-empty"${m.items?.length ? ' hidden' : ''}>לוחצים על סוג כדי להוסיף אותו. אפשר כמה.</p>
    <div class="preview" id="pv"></div>
    <footer class="sheet-f">
      ${id ? '<button type="button" class="btn danger ghost" data-act="meal-delete">מחיקה</button>' : ''}
      <button type="submit" class="btn primary">שמירה</button>
    </footer>
  </form>`;
  dlg.dataset.mealId = id || '';
  const f = document.getElementById('mealForm');
  let slotTouched = !!id;
  updatePreview(f);
  f.addEventListener('input', e => { if (!e.target.classList.contains('pv-time')) updatePreview(f); });
  f.addEventListener('change', e => {
    if (e.target.classList.contains('pv-time')) { if (e.target.value) setItemRemind(f, e.target.dataset.itemId, e.target.value); return; }
    if (e.target.classList.contains('ir-prep')) e.target.closest('.item-row').querySelector('.ir-remind').value = '';   // new prep time -> its recommended reminder
    if (e.target.name === 'slot') slotTouched = true;
    if (e.target.name === 'date' && !slotTouched && e.target.value) {
      f.querySelector(`input[name=slot][value=${defaultSlot(e.target.value)}]`).checked = true;
    }
    updatePreview(f);
  });
  f.addEventListener('submit', e => { e.preventDefault(); saveMeal(f); });
  dlg.showModal();
}
function readMeal(f) {
  return {
    id: dlg.dataset.mealId || 'preview',
    date: f.elements.date.value,
    slot: f.querySelector('input[name=slot]:checked')?.value || 'dinner',
    items: [...f.querySelectorAll('.item-row')].map(r => {
      const prep = r.querySelector('.ir-prep')?.value;
      const thaw = typeById(r.dataset.typeId)?.action === 'thaw';
      const item = { id: r.dataset.itemId, typeId: r.dataset.typeId, note: r.querySelector('.ir-note').value.trim(), frozen: thaw && prep !== 'none' };
      if (prep && prep !== 'none') item.optionId = prep;
      const remindAt = r.querySelector('.ir-remind').value;
      if (remindAt) item.remindAt = remindAt;
      return item;
    }),
  };
}
// Warning for a reminder time that leaves too little time (or is after the meal). '' when fine.
function timeWarning(t, now = new Date()) {
  const type = t.cat === 'thaw' ? 'הפשרה במקרר' : 'ההכנה';
  if (t.leadHours <= 0) return 'התזכורת יוצאת אחרי זמן הארוחה.';
  if (t.tooShort) return `זה רק ${R.leadText(t.leadHours)} לפני הארוחה, ול${type} מומלץ ${R.leadText(t.hours)}. ייתכן שלא יספיק.`;
  if (t.fireAt < now && t.mealAt > now) return t.cat === 'thaw' ? 'הזמן הזה כבר עבר – ייתכן שאין מספיק זמן להפשרה בטוחה במקרר.' : 'הזמן להכנה הזו כבר עבר.';
  return '';
}
function updatePreview(f) {
  const pv = f.querySelector('#pv');
  const m = readMeal(f);
  f.querySelector('.items-empty').hidden = m.items.length > 0;
  if (!m.date || !m.items.length) { pv.hidden = true; return; }
  pv.hidden = false;
  const tasks = R.computeMealTasks(m, state.types, state.settings);
  pv.innerHTML = tasks.length ? `<h3>תזכורות שייווצרו</h3><p class="muted pv-hint">אפשר לשנות את השעה של כל תזכורת.</p>` + tasks.map(t => {
    const warn = timeWarning(t);
    return `<div class="pv-row${warn ? ' warn' : ''}">
      <div>${icon(t.cat)} ${esc(t.title)}</div>
      <div class="pv-time-row">
        <input type="datetime-local" class="pv-time" data-item-id="${esc(t.itemId)}" value="${R.toLocalInput(t.fireAt)}" aria-label="שעת התזכורת">
        ${t.custom ? `<button type="button" class="btn small ghost" data-act="pv-reset" data-item-id="${esc(t.itemId)}">↺ מומלץ: ${when(t.recommendedAt)}</button>` : ''}
      </div>
      <div class="muted pv-note">${t.custom ? `שעה שבחרת · ${R.leadText(t.leadHours)} לפני הארוחה` : `מומלץ · ${R.leadText(t.leadHours)} לפני הארוחה${t.adjusted ? ' (הוקדם בגלל שעות שקט)' : ''}`}</div>
      ${warn ? `<div class="warn-txt">⚠️ ${warn}</div>` : ''}</div>`;
  }).join('') : `<p class="muted">אין צורך בהכנה מראש.</p>`;
}
// A time picked in the preview is kept on the item (hidden field), then the preview is redrawn with warnings.
function setItemRemind(f, itemId, value) {
  const row = [...f.querySelectorAll('.item-row')].find(r => r.dataset.itemId === itemId);
  if (row) row.querySelector('.ir-remind').value = value;
  updatePreview(f);
}
function saveMeal(f) {
  const m = readMeal(f);
  if (!m.items.length) { toast('בוחרים לפחות סוג אחד (בשר, עוף, דגים…)'); return; }
  // A time the user picked that leaves too little time: warn, and let them keep it anyway.
  const risky = R.computeMealTasks(m, state.types, state.settings).filter(t => t.custom && (t.tooShort || t.leadHours <= 0));
  if (risky.length && !confirm(risky.map(t => `• ${t.title}: ${timeWarning(t)}`).join('\n') + '\n\nלשמור בכל זאת?')) return;
  let clearTasks = false;
  if (dlg.dataset.mealId) {
    const old = state.meals.find(x => x.id === m.id);
    clearTasks = !!old && (old.date !== m.date || old.slot !== m.slot);
  } else {
    m.id = R.uid();
  }
  commit({ t: 'meal.put', meal: m, clearTasks });
  dlg.close();
  render();
  toast('הארוחה נשמרה');
}

// ---------- backup ----------
async function exportBackup() {
  const name = `meal-plan-backup-${R.ymd(new Date())}.json`;
  const data = docFromState();
  delete data.phrases;
  const file = new File([JSON.stringify(data, null, 1)], name, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'גיבוי תכנון ארוחות' }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
async function importBackup(file) {
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data.meals)) throw new Error('הקובץ לא נראה כמו גיבוי של האפליקציה');
    if (!confirm(`לשחזר ${data.meals.length} ארוחות? התכנון המשותף של שניכם יוחלף.`)) return;
    commit({ t: 'doc.replace', doc: { ...migrate(data), phrases: undefined } });
    render();
    toast('הגיבוי שוחזר');
  } catch (e) {
    toast('שחזור נכשל: ' + e.message);
  }
}

// ---------- actions ----------
const ACTIONS = {
  'login-mode': b => { loginMode = b.value; render(); },
  'login-forgot': () => { loginMode = 'reset'; render(); },
  'msg-open': () => openMessage(),
  'msg-quick': b => { const t = document.querySelector('#msgForm textarea'); t.value = b.dataset.text; t.focus(); },
  'login-back': () => { loginMode = 'login'; render(); },
  'logout': async () => {
    if (!confirm('לצאת מהחשבון בטלפון הזה?')) return;
    try {
      if (state.push.enabled) await api('/push/unsubscribe', { deviceKey: state.push.deviceKey });
      await api('/auth/logout', {});
    } catch { /* signed out locally anyway */ }
    loginMode = 'login';
    signedOut();
    loadUsersInfo();
  },
  'week-prev': () => { weekOffset--; render(); },
  'week-next': () => { weekOffset++; render(); },
  'week-today': () => { weekOffset = 0; render(); },
  'add-meal': b => openMeal(null, b.dataset.date),
  'edit-meal': b => openMeal(b.dataset.id),
  'close': () => dlg.close(),
  'pv-reset': b => setItemRemind(document.getElementById('mealForm'), b.dataset.itemId, ''),
  'add-item': b => {
    document.getElementById('items').insertAdjacentHTML('beforeend', itemRow({ id: R.uid(), typeId: b.dataset.type, note: '', frozen: true }));
    document.querySelector('#items .item-row:last-child .ir-note').focus();
    updatePreview(document.getElementById('mealForm'));
  },
  'meal-delete': () => {
    if (!confirm('למחוק את הארוחה?')) return;
    commit({ t: 'meal.del', id: dlg.dataset.mealId });
    dlg.close(); render();
  },
  'task-done': b => { commit({ t: 'task.set', id: b.dataset.id, value: { status: 'done', at: Date.now(), by: me() } }); render(); toast('סומן כבוצע ✔'); },
  'task-snooze': b => {
    const t = allTasks().find(x => x.id === b.dataset.id);
    if (!t) return;
    const until = Math.max(Date.now(), t.fireAt.getTime()) + 3600e3;
    commit({ t: 'task.set', id: t.id, value: { status: 'snoozed', until } });
    render(); toast(`נדחה ל-${R.fmtHM(new Date(until))}`);
  },
  'task-undo': b => { commit({ t: 'task.set', id: b.dataset.id, value: null }); render(); },
  'shop-share': async () => {
    const { items } = shopData(curWeek());
    const lines = [`🛒 רשימת קניות – שבוע ${R.fmtDM(curWeek())}`];
    for (const aisle of R.AISLES) {
      const list = items.filter(i => i.aisle === aisle && !i.checked);
      if (list.length) lines.push('', `*${aisle}*`, ...list.map(i => `• ${i.name}`));
    }
    const text = lines.join('\n');
    if (navigator.share) { try { await navigator.share({ text }); } catch { /* cancelled */ } }
    else window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank');
  },
  'shop-clear': () => {
    const sh = shopWeek();
    const checkedExtra = new Set(Object.keys(sh.checked).filter(k => k.startsWith('x:')).map(k => k.slice(2)));
    sh.extra = (sh.extra || []).filter(x => !checkedExtra.has(x.id));
    sh.checked = {};
    saveShopWeek(sh); render();
  },
  'shop-del-extra': b => {
    const sh = shopWeek();
    sh.extra = (sh.extra || []).filter(x => x.id !== b.dataset.id);
    delete sh.checked['x:' + b.dataset.id];
    saveShopWeek(sh); render();
  },
  'add-type': () => {
    document.getElementById('types').insertAdjacentHTML('beforeend', typeRow({}));
    document.querySelector('#types .type-row:last-child .ty-name').focus();
  },
  'add-opt': b => {
    const list = b.closest('.ty-opts').querySelector('.opt-list');
    list.insertAdjacentHTML('beforeend', optRow());
    list.querySelector('.opt-row:last-child .op-label').focus();
  },
  'del-opt': b => {
    if (b.closest('.opt-list').children.length < 2) { toast('צריך להישאר לפחות זמן אחד. אפשר לבחור "בלי הכנה"'); return; }
    b.closest('.opt-row').remove();
    saveTypes();
  },
  'add-phrase': () => {
    document.getElementById('phrases').insertAdjacentHTML('beforeend', phraseRow({}));
    document.querySelector('#phrases .phrase-row:last-child .ph-text').focus();
  },
  'del-row': b => {
    const row = b.closest('.item-row, .type-row, .phrase-row');
    const where = row.closest('#types') ? 'types' : row.closest('#phrases') ? 'phrases' : 'meal';
    if (where === 'types' && state.meals.some(m => m.items?.some(i => i.typeId === row.dataset.typeId))
      && !confirm('הסוג הזה משמש בארוחות שכבר תוכננו. להסיר אותו?')) return;
    row.remove();
    if (where === 'types') saveTypes();
    if (where === 'phrases') savePhrases();
    const f = document.getElementById('mealForm');
    if (f && dlg.open) updatePreview(f);
  },
  'push-on': () => enablePush(),
  'push-test': () => runPushTest(),
  // The server sends it 5 seconds later, so there is time to close the app or lock the screen.
  'push-delay': async () => {
    try {
      let r = await api('/push/test', { deviceKey: state.push.deviceKey, delay: 5 });
      if (r.gone) {
        await syncWith(await renewSubscription());
        r = await api('/push/test', { deviceKey: state.push.deviceKey, delay: 5 });
      }
      toast(r.ok ? 'ההתראה תגיע בעוד 5 שניות – אפשר לסגור את האפליקציה או לנעול מסך' : 'השליחה נכשלה – כדאי להריץ "בדיקת התראות"');
    } catch (e) { toast('השליחה נכשלה: ' + e.message); }
  },
  'push-sync': async () => { await syncNow(); await pushSync(); toast(state.push.lastError ? 'הסנכרון נכשל' : 'סונכרן ✔'); },
  'push-off': async () => {
    if (!confirm('לכבות את התזכורות בטלפון הזה?')) return;
    try {
      const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      await sub?.unsubscribe();
      await api('/push/unsubscribe', { deviceKey: state.push.deviceKey });
    } catch { /* the server forgets unused devices anyway */ }
    Object.assign(state.push, { enabled: false, pending: null, lastError: '' });
    persist();
    render();
  },
  'export': exportBackup,
  'import': () => document.getElementById('importFile').click(),
};

document.addEventListener('click', e => {
  const b = e.target.closest('[data-act], [data-view]');
  if (!b) return;
  if (b.dataset.view) { view = b.dataset.view; render(); window.scrollTo(0, 0); return; }
  const fn = ACTIONS[b.dataset.act];
  if (!fn) return;
  if (b.type !== 'radio') e.preventDefault();
  fn(b);
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.shopKey !== undefined) {
    const sh = shopWeek();
    sh.checked ||= {};
    if (t.checked) sh.checked[t.dataset.shopKey] = true; else delete sh.checked[t.dataset.shopKey];
    saveShopWeek(sh); render();
  } else if (t.closest('#types')) {
    saveTypes();
  } else if (t.closest('#phrases')) {
    savePhrases();
  } else if (t.dataset.setting) {
    const v = t.dataset.setting === 'planningDay' ? Number(t.value) : t.value;
    commit({ t: 'settings.set', settings: { [t.dataset.setting]: v } });
    toast('נשמר');
  } else if (t.id === 'importFile') {
    importBackup(t.files[0]);
    t.value = '';
  }
});
document.addEventListener('submit', e => {
  if (e.target.id === 'loginForm') { e.preventDefault(); submitLogin(e.target); return; }
  if (e.target.id !== 'shopAdd') return;
  e.preventDefault();
  const name = e.target.elements.item.value.trim();
  if (!name) return;
  const sh = shopWeek();
  (sh.extra ||= []).push({ id: R.uid(), name });
  saveShopWeek(sh); render();
  document.querySelector('#shopAdd input').focus();
});
dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });

// ---------- start ----------
async function init() {
  try { state = await loadState(); } catch (e) { console.error(e); }
  if (state) { state = migrate(state); persist(); }
  else { state = freshState(); await saveState(state).catch(console.error); }
  const focusTask = openFromLink();
  render();
  if (focusTask) {
    const el = document.querySelector(`[data-task-id="${CSS.escape(focusTask)}"]`);
    if (el) { el.classList.add('flash'); el.scrollIntoView({ block: 'center' }); }
  }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(console.error);
  navigator.storage?.persist?.().catch(() => {});
  if (state.auth) scheduleSync(100); else loadUsersInfo();
  const refresh = () => { if (state.auth) { softRender(); scheduleSync(100); } };
  setInterval(() => { if (!document.hidden) refresh(); }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  addEventListener('online', refresh);
}
// A tapped notification opens ./?task=<id> (or ./?view=week&week=next): show that task or screen.
function openFromLink() {
  const q = new URLSearchParams(location.search);
  if (![...q.keys()].length) return null;
  history.replaceState(null, '', location.pathname);
  if (VIEWS[q.get('view')]) view = q.get('view');
  if (q.get('week') === 'next') weekOffset = 1;
  const id = q.get('task');
  if (!id) return null;
  view = 'prep';
  const t = allTasks().find(x => x.id === id);
  if (t) weekOffset = Math.round((R.weekStart(t.fireAt) - R.weekStart(new Date())) / (7 * 86400e3));
  return id;
}
init();
