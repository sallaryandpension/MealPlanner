import { loadState, saveState } from './db.js';
import * as R from './rules.js';

// Shown at the bottom of Settings, to check that the phone loaded the latest version. Bump on every release.
const APP_VERSION = '2026-12-02 (7)';
const main = document.getElementById('main');
const dlg = document.getElementById('dlg');
const TITLES = { week: 'תכנון ארוחות', prep: 'לו״ז הכנות', shop: 'רשימת קניות', settings: 'הגדרות' };
const DEFAULT_SETTINGS = { breakfastTime: '08:00', lunchTime: '13:00', dinnerTime: '19:00', quietStart: '23:00', quietEnd: '07:00', planningDay: 6, planningTime: '20:00' };
const DEFAULT_PUSH = { serverUrl: '', deviceKey: '', vapidKey: '', enabled: false, lastSync: 0, lastError: '', pending: null };
let state, view = 'week', weekOffset = 0, saveTimer, syncTimer;

// ---------- helpers ----------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = cat => (R.ACTIONS[cat] || R.ACTIONS.none).icon;
const typeById = id => state.types.find(t => t.id === id);
const curWeek = () => R.addDays(R.weekStart(new Date()), weekOffset * 7);

function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveState(state).catch(e => toast('שגיאה בשמירה: ' + e.message)), 150);
}
// Every change is saved on the phone and, if reminders are on, sent to the reminder server shortly after.
function save() {
  persist();
  scheduleSync();
}
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 2600);
}
function freshState() {
  return { version: 2, typesVersion: R.TYPES_VERSION, settings: { ...DEFAULT_SETTINGS }, types: structuredClone(R.DEFAULT_TYPES), meals: [], taskStatus: {}, shopping: {}, push: { ...DEFAULT_PUSH } };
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
function migrate(s) {
  const v1 = !s.version || s.version < 2;
  let types = Array.isArray(s.types) && s.types.length ? s.types : structuredClone(R.DEFAULT_TYPES);
  if ((s.typesVersion || 1) < R.TYPES_VERSION) {  // add new default types this phone hasn't seen yet
    for (const t of R.DEFAULT_TYPES) if (!types.some(x => x.id === t.id || x.name === t.name)) types.push(structuredClone(t));
  }
  return {
    version: 2,
    typesVersion: R.TYPES_VERSION,
    settings: { ...DEFAULT_SETTINGS, ...(s.settings || {}) },
    types,
    meals: (Array.isArray(s.meals) ? s.meals : []).map(m => {
      const meal = Array.isArray(m.items) ? m : { id: m.id, date: m.date, time: m.time, items: oldMealToItems(m) };
      if (!R.SLOTS[meal.slot]) meal.slot = R.slotFromTime(meal.time);  // meals saved with a clock time
      return meal;
    }),
    taskStatus: v1 ? {} : s.taskStatus || {},
    shopping: s.shopping || {},
    push: { ...DEFAULT_PUSH, ...(s.push || {}) },
  };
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

// ---------- views ----------
function viewWeek() {
  const ws = curWeek(), now = new Date(), today = R.ymd(now);
  const meals = mealsInWeek(ws);
  let html = weekNav(ws);
  if (weekOffset === 0 && now.getDay() === Number(state.settings.planningDay) && !mealsInWeek(R.addDays(ws, 7)).length) {
    html += `<div class="banner">🗓️ זה הזמן לתכנן את השבוע הבא <button class="btn small primary" data-act="week-next">לתכנון</button></div>`;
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
    const frozen = t?.action === 'thaw' && i.frozen !== false ? ' <span class="badge">קפוא</span>' : '';
    return `<span class="m-item">${t?.icon || '🍽️'} <b>${esc(t?.name || '')}</b>${i.note ? `${t ? ' – ' : ''}${esc(i.note)}` : ''}${frozen}</span>`;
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
function shopData(ws) {
  const key = R.ymd(ws);
  const sh = state.shopping[key] || { checked: {}, extra: [] };
  const items = [];
  for (const m of mealsInWeek(ws)) {
    for (const i of m.items || []) {
      const t = typeById(i.typeId);
      if (t?.action === 'thaw' && i.frozen !== false) continue; // already in my freezer
      const name = R.itemLabel(i, t);
      items.push({ key: `m:${m.id}:${i.id}`, name, sub: `${R.DAYS[R.parseYmd(m.date).getDay()]}`, aisle: R.guessAisle(t?.name || name) });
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

function typeRow(t = {}) {
  const actOpts = Object.entries(R.ACTIONS).map(([k, a]) => `<option value="${k}"${k === (t.action || 'thaw') ? ' selected' : ''}>${a.label}</option>`).join('');
  return `<div class="type-row" data-type-id="${esc(t.id || R.uid())}">
    <input class="ty-icon" value="${esc(t.icon || '🍽️')}" aria-label="סמל" maxlength="4">
    <input class="ty-name" value="${esc(t.name)}" placeholder="למשל: הודו" aria-label="שם">
    <button type="button" class="icon-btn small" data-act="del-row" aria-label="הסרה">✕</button>
    <select class="ty-action" aria-label="הכנה">${actOpts}</select>
    <label class="ty-hours"><input type="number" class="ty-h" min="0" step="1" inputmode="numeric" value="${t.hours ?? 24}"> ש׳ לפני</label>
  </div>`;
}
function viewSettings() {
  const s = state.settings;
  const dayOpts = R.DAYS.map((d, i) => `<option value="${i}"${Number(s.planningDay) === i ? ' selected' : ''}>${d}</option>`).join('');
  return `<section class="card form">
      <h2>סוגי מנות</h2>
      <p class="muted">מה אפשר לבחור בכל ארוחה, ומתי להזכיר. למשל בשר: הפשרה 24 שעות לפני.</p>
      <div id="types">${state.types.map(typeRow).join('')}</div>
      <button class="btn small" data-act="add-type">+ סוג</button>
    </section>
    <section class="card form">
      <h2>זמנים</h2>
      <p class="muted">באיזו שעה בערך כל ארוחה – לפי זה מחושבות התזכורות.</p>
      <div class="row3 slots3"><label>בוקר<input type="time" data-setting="breakfastTime" value="${s.breakfastTime}"></label>
      <label>צהריים<input type="time" data-setting="lunchTime" value="${s.lunchTime}"></label>
      <label>ערב<input type="time" data-setting="dinnerTime" value="${s.dinnerTime}"></label></div>
      <div class="row2"><label>יום תכנון שבועי<select data-setting="planningDay">${dayOpts}</select></label>
      <label>בשעה<input type="time" data-setting="planningTime" value="${s.planningTime}"></label></div>
      <div class="row2"><label>שעות שקט מ־<input type="time" data-setting="quietStart" value="${s.quietStart}"></label>
      <label>עד<input type="time" data-setting="quietEnd" value="${s.quietEnd}"></label></div>
      <p class="muted">תזכורת שנופלת בשעות השקט מוקדמת לחצי שעה לפני תחילתן, אף פעם לא נדחית.</p>
    </section>
    ${pushCard()}
    <section class="card form">
      <h2>גיבוי</h2>
      <p class="muted">כל הנתונים שמורים רק בטלפון הזה. כדאי לשמור גיבוי מדי פעם.</p>
      <div class="actions"><button class="btn primary" data-act="export">שמירת גיבוי</button>
        <button class="btn" data-act="import">שחזור מגיבוי</button></div>
      <input type="file" id="importFile" accept="application/json,.json" hidden>
      <p class="muted" id="persist"></p>
    </section>
    <section class="card form">
      <h2>בטיחות מזון</h2>
      <p class="muted">הזמנים מבוססים על הפשרה במקרר, לא על השיש. נתח גדול (צלי, עוף שלם) צריך יותר זמן. מומלץ לבדוק מול הנחיות משרד הבריאות.</p>
    </section>
    <section class="card form">
      <button class="btn danger ghost" data-act="reset">מחיקת כל הנתונים</button>
    </section>
    <p class="muted version">גרסה ${APP_VERSION}</p>`;
}
function saveTypes() {
  const rows = [...document.querySelectorAll('#types .type-row')];
  state.types = rows.map(r => ({
    id: r.dataset.typeId,
    icon: r.querySelector('.ty-icon').value.trim() || '🍽️',
    name: r.querySelector('.ty-name').value.trim(),
    action: r.querySelector('.ty-action').value,
    hours: Math.max(0, Number(r.querySelector('.ty-h').value) || 0),
  })).filter(t => t.name);
  save();
  toast('נשמר');
}

const VIEWS = { week: viewWeek, prep: viewPrep, shop: viewShop, settings: viewSettings };
function render() {
  main.innerHTML = VIEWS[view]();
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.view === view));
  document.getElementById('title').textContent = TITLES[view];
  if (view === 'settings') showPersist();
}
async function showPersist() {
  const el = document.getElementById('persist');
  if (!el || !navigator.storage?.persisted) return;
  el.textContent = (await navigator.storage.persisted()) ? 'האחסון מוגן מפני מחיקה אוטומטית.' : '';
}

// ---------- phone reminders (Web Push through the Cloudflare reminder server) ----------
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const serverUrl = () => (state.push.serverUrl || '').trim().replace(/\/+$/, '');
const b64uToBytes = s => {
  const t = s.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(t + '==='.slice((t.length + 3) % 4)), c => c.charCodeAt(0));
};
const randomKey = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function api(path, body) {
  const res = await fetch(serverUrl() + path, body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `שגיאת שרת ${res.status}`);
  return data;
}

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
    <label>כתובת שרת התזכורות<input type="url" data-push="serverUrl" value="${esc(p.serverUrl)}" dir="ltr"
      placeholder="https://….workers.dev" autocapitalize="off" autocorrect="off" spellcheck="false"></label>
    <p class="muted" id="pushStatus">${pushStatusText()}</p>
    <div class="actions">${buttons}</div>
    <ol class="steps" id="pushTest" hidden></ol>
  </section>`;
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

  // 0. permission
  let s = step('1. הרשאה להצגת התראות');
  if (!pushSupported()) return fail(s, isIOS && !isStandalone() ? 'באייפון צריך לפתוח את האפליקציה מהאייקון במסך הבית.' : 'הדפדפן הזה לא תומך בהתראות.');
  if (Notification.permission !== 'granted') {
    return fail(s, Notification.permission === 'denied'
      ? (isIOS ? 'ההתראות חסומות. הגדרות האייפון ← התראות ← ארוחות ← לאפשר.' : 'ההתראות חסומות. הגדרות האתר בדפדפן ← התראות ← לאפשר.')
      : 'לוחצים "הפעלת תזכורות" ומאשרים.');
  }
  pass(s, '1. יש הרשאה להצגת התראות');

  // 1. push registration on this phone
  s = step('2. רישום הטלפון לקבלת התראות');
  let sub;
  try {
    sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
    if (!sub) sub = await renewSubscription();
    pass(s, `2. הטלפון רשום לקבלת התראות (${service(sub)})`);
  } catch (e) { return fail(s, e.message); }

  // 2. reminder server
  s = step('3. חיבור לשרת התזכורות');
  try {
    ({ sub } = await syncWith(sub));
    pass(s, `3. השרת מחובר – ${state.push.pending ?? 0} תזכורות ממתינות`);
  } catch (e) { return fail(s, e.message); }

  // 3. a real push through Apple/Google
  s = step(`4. שליחת התראה דרך ${service(sub)}`);
  try {
    let r = await api('/test', { deviceKey: state.push.deviceKey });
    if (r.gone) {   // the address had expired: register again and retry once
      ({ sub } = await syncWith(await renewSubscription()));
      r = await api('/test', { deviceKey: state.push.deviceKey });
    }
    if (r.ok) pass(s, `4. ${service(sub)} קיבלו את ההתראה – היא אמורה להופיע עכשיו`);
    else fail(s, `${service(sub)} החזירו שגיאה ${r.status || ''} ${r.detail || ''}`.trim());
  } catch (e) { fail(s, e.message); }
  persist();
  showPushStatus();
}
function pushStatusText() {
  const p = state.push;
  let s;
  if (!p.enabled) {
    s = p.vapidKey ? 'השרת מחובר ✔ נשאר ללחוץ "הפעלת תזכורות".' : 'מדביקים את כתובת השרת מ-Cloudflare ולוחצים "הפעלת תזכורות".';
  } else {
    s = '✔ התזכורות פעילות.';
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

async function connectServer(url) {
  state.push.serverUrl = url.trim();
  state.push.vapidKey = '';
  state.push.lastError = '';
  if (state.push.serverUrl && !/^https:\/\/|^http:\/\/localhost[:/]/.test(state.push.serverUrl)) {
    state.push.lastError = 'הכתובת צריכה להתחיל ב-https://';
  } else if (state.push.serverUrl) {
    try {
      state.push.vapidKey = (await api('/vapid-public-key')).publicKey;
      toast('השרת מחובר ✔');
    } catch (e) {
      state.push.lastError = 'לא הצלחתי להתחבר לשרת: ' + e.message;
    }
  }
  persist();
  showPushStatus();
}

// Must start from a tap: iPhone only shows the permission prompt in response to one.
async function enablePush() {
  if (!serverUrl()) { toast('קודם מדביקים את כתובת שרת התזכורות'); return; }
  if (!pushSupported()) {
    toast(isIOS && !isStandalone() ? 'באייפון: פותחים את האפליקציה מהאייקון במסך הבית' : 'הדפדפן הזה לא תומך בהתראות');
    return;
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') { toast('ההתראות לא אושרו. אפשר לאשר בהגדרות הטלפון'); return; }
  try {
    const reg = await navigator.serviceWorker.ready;
    const publicKey = state.push.vapidKey || (await api('/vapid-public-key')).publicKey;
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

// The reminders the server should send: open prep tasks in the next 14 days, plus the weekly planning nudge.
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
  const plan = nextPlanningTime();
  if (plan) list.push({ id: 'plan|' + R.ymd(plan), fireAt: plan.getTime(), title: '🗓️ מה מבשלים השבוע?', body: 'הגיע הזמן לתכנן את הארוחות של השבוע הבא', url: './?view=week&week=next' });
  return list.sort((a, b) => a.fireAt - b.fireAt).slice(0, 300);
}
function nextPlanningTime() {
  const s = state.settings, now = new Date();
  for (let i = 0; i < 8; i++) {
    const d = R.addDays(now, i);
    if (d.getDay() !== Number(s.planningDay)) continue;
    const t = R.toDate(R.ymd(d), s.planningTime || '20:00');
    if (t > now) return t;
  }
  return null;
}
// The phone's push address expired (Apple/Google answered 404/410): drop it and register again.
// Works without a tap once permission was granted; if the phone refuses, the user taps "הפעלת תזכורות" again.
async function renewSubscription() {
  const reg = await navigator.serviceWorker.ready;
  const old = await reg.pushManager.getSubscription();
  await old?.unsubscribe().catch(() => {});
  const key = state.push.vapidKey || (await api('/vapid-public-key')).publicKey;
  try {
    return await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(key) });
  } catch (e) {
    state.push.enabled = false;
    throw new Error('הרישום להתראות פג ולא הצלחתי לחדש אותו לבד. לוחצים שוב "הפעלת תזכורות".');
  }
}
// Sends the reminders; if the server says the push address expired, registers again and retries once.
async function syncWith(sub) {
  let res = await api('/sync', { deviceKey: state.push.deviceKey, subscription: sub.toJSON(), reminders: buildReminders() });
  if (res.resubscribe) {
    sub = await renewSubscription();
    res = await api('/sync', { deviceKey: state.push.deviceKey, subscription: sub.toJSON(), reminders: buildReminders() });
    if (res.resubscribe) throw new Error('גם אחרי רישום מחדש השרת לא מקבל את הטלפון');
  }
  Object.assign(state.push, { lastSync: Date.now(), lastError: res.lastError || '', pending: res.pending });
  return { res, sub };
}
function scheduleSync() {
  if (!state.push?.enabled) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => pushSync(), 1500);
}
async function pushSync() {
  if (!state.push.enabled || !serverUrl() || !pushSupported()) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (!sub) {
      state.push.enabled = false;
      throw new Error('ההרשמה להתראות בוטלה בטלפון. צריך להפעיל מחדש.');
    }
    await syncWith(sub);
  } catch (e) {
    state.push.lastError = navigator.onLine === false ? 'אין אינטרנט – יסונכרן כשהחיבור יחזור' : e.message;
  }
  persist();
  showPushStatus();
}

// ---------- meal dialog ----------
function itemRow(i) {
  const t = typeById(i.typeId);
  return `<div class="item-row" data-item-id="${esc(i.id)}" data-type-id="${esc(i.typeId)}">
    <span class="ir-name">${t?.icon || '🍽️'} ${esc(t?.name || 'אחר')}</span>
    <input class="ir-note" value="${esc(i.note)}" placeholder="הערה, למשל: המבורגר">
    ${t?.action === 'thaw' ? `<label class="check ir-frz"><input type="checkbox" class="ir-frozen"${i.frozen !== false ? ' checked' : ''}> קפוא</label>` : '<span></span>'}
    <button type="button" class="icon-btn small" data-act="del-row" aria-label="הסרה">✕</button>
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
  f.addEventListener('input', () => updatePreview(f));
  f.addEventListener('change', e => {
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
      const cb = r.querySelector('.ir-frozen');
      return { id: r.dataset.itemId, typeId: r.dataset.typeId, note: r.querySelector('.ir-note').value.trim(), frozen: cb ? cb.checked : false };
    }),
  };
}
function updatePreview(f) {
  const pv = f.querySelector('#pv');
  const m = readMeal(f);
  f.querySelector('.items-empty').hidden = m.items.length > 0;
  if (!m.date || !m.items.length) { pv.hidden = true; return; }
  pv.hidden = false;
  const tasks = R.computeMealTasks(m, state.types, state.settings);
  const now = new Date();
  pv.innerHTML = tasks.length ? `<h3>תזכורות שייווצרו</h3>` + tasks.map(t => {
    const late = t.fireAt < now && t.mealAt > now;
    const warn = t.cat === 'thaw' ? 'אין מספיק זמן להפשרה בטוחה במקרר. כדאי להחליף יום או לבחור משהו לא קפוא.' : 'הזמן להכנה הזו כבר עבר.';
    return `<div class="pv-row${late ? ' warn' : ''}">${icon(t.cat)} <b>${when(t.fireAt)} ${R.fmtDM(t.fireAt)}</b> – ${esc(t.title)}
      ${t.adjusted ? '<span class="muted">(הוקדם בגלל שעות שקט)</span>' : ''}
      ${late ? `<div class="warn-txt">⚠️ ${warn}</div>` : ''}</div>`;
  }).join('') : `<p class="muted">אין צורך בהכנה מראש.</p>`;
}
function clearStatuses(mealId) {
  for (const k of Object.keys(state.taskStatus)) if (k.startsWith(mealId + '|')) delete state.taskStatus[k];
}
function saveMeal(f) {
  const m = readMeal(f);
  if (!m.items.length) { toast('בוחרים לפחות סוג אחד (בשר, עוף, דגים…)'); return; }
  if (dlg.dataset.mealId) {
    const i = state.meals.findIndex(x => x.id === m.id);
    const old = state.meals[i];
    if (old.date !== m.date || old.slot !== m.slot) clearStatuses(m.id);
    state.meals[i] = m;
  } else {
    m.id = R.uid();
    state.meals.push(m);
  }
  save();
  dlg.close();
  render();
  toast('הארוחה נשמרה');
}

// ---------- backup ----------
async function exportBackup() {
  const name = `meal-plan-backup-${R.ymd(new Date())}.json`;
  const file = new File([JSON.stringify(state, null, 1)], name, { type: 'application/json' });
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
    if (!confirm(`לשחזר ${data.meals.length} ארוחות? הנתונים הנוכחיים יוחלפו.`)) return;
    state = migrate(data);
    await saveState(state);
    render();
    toast('הגיבוי שוחזר');
  } catch (e) {
    toast('שחזור נכשל: ' + e.message);
  }
}

// ---------- actions ----------
const ACTIONS = {
  'week-prev': () => { weekOffset--; render(); },
  'week-next': () => { weekOffset++; render(); },
  'week-today': () => { weekOffset = 0; render(); },
  'add-meal': b => openMeal(null, b.dataset.date),
  'edit-meal': b => openMeal(b.dataset.id),
  'close': () => dlg.close(),
  'add-item': b => {
    document.getElementById('items').insertAdjacentHTML('beforeend', itemRow({ id: R.uid(), typeId: b.dataset.type, note: '', frozen: true }));
    document.querySelector('#items .item-row:last-child .ir-note').focus();
    updatePreview(document.getElementById('mealForm'));
  },
  'meal-delete': () => {
    const id = dlg.dataset.mealId;
    if (!confirm('למחוק את הארוחה?')) return;
    state.meals = state.meals.filter(m => m.id !== id);
    clearStatuses(id);
    save(); dlg.close(); render();
  },
  'task-done': b => { state.taskStatus[b.dataset.id] = { status: 'done', at: Date.now() }; save(); render(); toast('סומן כבוצע ✔'); },
  'task-snooze': b => {
    const t = allTasks().find(x => x.id === b.dataset.id);
    if (!t) return;
    const until = Math.max(Date.now(), t.fireAt.getTime()) + 3600e3;
    state.taskStatus[t.id] = { status: 'snoozed', until };
    save(); render(); toast(`נדחה ל-${R.fmtHM(new Date(until))}`);
  },
  'task-undo': b => { delete state.taskStatus[b.dataset.id]; save(); render(); },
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
    const sh = state.shopping[R.ymd(curWeek())];
    if (!sh) return;
    const checkedExtra = new Set(Object.keys(sh.checked).filter(k => k.startsWith('x:')).map(k => k.slice(2)));
    sh.extra = (sh.extra || []).filter(x => !checkedExtra.has(x.id));
    sh.checked = {};
    save(); render();
  },
  'shop-del-extra': b => {
    const sh = state.shopping[R.ymd(curWeek())];
    sh.extra = sh.extra.filter(x => x.id !== b.dataset.id);
    delete sh.checked['x:' + b.dataset.id];
    save(); render();
  },
  'add-type': () => {
    document.getElementById('types').insertAdjacentHTML('beforeend', typeRow({}));
    document.querySelector('#types .type-row:last-child .ty-name').focus();
  },
  'del-row': b => {
    const row = b.closest('.item-row, .type-row');
    const inTypes = !!row.closest('#types');
    if (inTypes && state.meals.some(m => m.items?.some(i => i.typeId === row.dataset.typeId))
      && !confirm('הסוג הזה משמש בארוחות שכבר תוכננו. להסיר אותו?')) return;
    row.remove();
    if (inTypes) saveTypes();
    const f = document.getElementById('mealForm');
    if (f && dlg.open) updatePreview(f);
  },
  'push-on': () => enablePush(),
  'push-test': () => runPushTest(),
  // The server sends it 5 seconds later, so there is time to close the app or lock the screen.
  'push-delay': async () => {
    try {
      let r = await api('/test', { deviceKey: state.push.deviceKey, delay: 5 });
      if (r.gone) {   // expired push address: register again and retry once
        await syncWith(await renewSubscription());
        r = await api('/test', { deviceKey: state.push.deviceKey, delay: 5 });
      }
      toast(r.ok ? 'ההתראה תגיע בעוד 5 שניות – אפשר לסגור את האפליקציה או לנעול מסך' : 'השליחה נכשלה – כדאי להריץ "בדיקת התראות"');
    } catch (e) { toast('השליחה נכשלה: ' + e.message); }
  },
  'push-sync': async () => { await pushSync(); toast(state.push.lastError ? 'הסנכרון נכשל' : 'סונכרן ✔'); },
  'push-off': async () => {
    if (!confirm('לכבות את התזכורות בטלפון?')) return;
    try {
      const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      await sub?.unsubscribe();
      await api('/unsubscribe', { deviceKey: state.push.deviceKey });
    } catch { /* the server forgets unused devices anyway */ }
    Object.assign(state.push, { enabled: false, pending: null, lastError: '' });
    persist();
    render();
  },
  'export': exportBackup,
  'import': () => document.getElementById('importFile').click(),
  'reset': async () => {
    if (!confirm('למחוק את כל הארוחות וההגדרות? אי אפשר לבטל.')) return;
    state = freshState();
    await saveState(state);
    weekOffset = 0; view = 'week'; render();
  },
};

document.addEventListener('click', e => {
  const b = e.target.closest('[data-act], [data-view]');
  if (!b) return;
  if (b.dataset.view) { view = b.dataset.view; render(); window.scrollTo(0, 0); return; }
  const fn = ACTIONS[b.dataset.act];
  if (fn) { e.preventDefault(); fn(b); }
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.shopKey !== undefined) {
    const sh = state.shopping[R.ymd(curWeek())] ||= { checked: {}, extra: [] };
    if (t.checked) sh.checked[t.dataset.shopKey] = true; else delete sh.checked[t.dataset.shopKey];
    save(); render();
  } else if (t.closest('#types')) {
    saveTypes();
  } else if (t.dataset.setting) {
    state.settings[t.dataset.setting] = t.dataset.setting === 'planningDay' ? Number(t.value) : t.value;
    save(); toast('נשמר');
  } else if (t.dataset.push === 'serverUrl') {
    connectServer(t.value);
  } else if (t.id === 'importFile') {
    importBackup(t.files[0]);
    t.value = '';
  }
});
document.addEventListener('submit', e => {
  if (e.target.id !== 'shopAdd') return;
  e.preventDefault();
  const input = e.target.elements.item;
  const name = input.value.trim();
  if (!name) return;
  const sh = state.shopping[R.ymd(curWeek())] ||= { checked: {}, extra: [] };
  (sh.extra ||= []).push({ id: R.uid(), name });
  save(); render();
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
  scheduleSync();
  const refresh = () => { if (!dlg.open && (view === 'week' || view === 'prep')) render(); };
  setInterval(refresh, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { refresh(); scheduleSync(); } });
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
