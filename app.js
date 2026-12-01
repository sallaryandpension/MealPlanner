import { loadState, saveState } from './db.js';
import * as R from './rules.js';

const main = document.getElementById('main');
const dlg = document.getElementById('dlg');
const TITLES = { week: 'תכנון ארוחות', prep: 'לו״ז הכנות', shop: 'רשימת קניות', recipes: 'מתכונים', settings: 'הגדרות' };
const DEFAULT_SETTINGS = { dinnerTime: '19:00', lunchTime: '13:00', quietStart: '23:00', quietEnd: '07:00', planningDay: 6, planningTime: '20:00' };
const DEFAULT_PUSH = { serverUrl: '', deviceKey: '', vapidKey: '', enabled: false, lastSync: 0, lastError: '', pending: null };
let state, view = 'week', weekOffset = 0, saveTimer, syncTimer;

// ---------- helpers ----------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = cat => (R.CATS[cat] || R.CATS.other).icon;
const byName = (a, b) => a.name.localeCompare(b.name, 'he');
const recipeById = id => state.recipes.find(r => r.id === id);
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
  return { version: 1, settings: { ...DEFAULT_SETTINGS }, recipes: structuredClone(R.STARTER_RECIPES), meals: [], taskStatus: {}, shopping: {}, push: { ...DEFAULT_PUSH } };
}
function migrate(s) {
  return {
    version: 1,
    settings: { ...DEFAULT_SETTINGS, ...(s.settings || {}) },
    recipes: Array.isArray(s.recipes) ? s.recipes : [],
    meals: Array.isArray(s.meals) ? s.meals : [],
    taskStatus: s.taskStatus || {},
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
const tasksForMeal = m => R.computeMealTasks(m, recipeById(m.recipeId), state.settings).map(t => decorate(t, m));
const allTasks = () => state.meals.flatMap(tasksForMeal);
function mealsInWeek(ws) {
  const a = R.ymd(ws), b = R.ymd(R.addDays(ws, 7));
  return state.meals.filter(m => m.date >= a && m.date < b)
    .sort((x, y) => (x.date + x.time).localeCompare(y.date + y.time));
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
      <div class="t-sub">לארוחת ${esc(t.meal.name)} · ${R.DAYS[t.mealAt.getDay()]} ${R.fmtHM(t.mealAt)}${notes ? ' · ' + notes : ''}</div>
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
  const chips = tasksForMeal(m).map(t => `<span class="chip ${t.status}">${icon(t.cat)} ${when(t.fireAt)}</span>`).join('');
  return `<button class="meal" data-act="edit-meal" data-id="${m.id}">
    <span class="m-time">${esc(m.time)}</span>
    <span class="m-body">
      <span class="m-name">${esc(m.name)}</span>
      <span class="m-sub">${m.slot === 'lunch' ? 'צהריים' : 'ערב'} · ${m.servings} מנות${m.recipeId ? '' : ' · בלי מתכון'}</span>
      ${chips ? `<span class="chips">${chips}</span>` : ''}
    </span>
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

function shopData(ws) {
  const key = R.ymd(ws);
  const sh = state.shopping[key] || { checked: {}, extra: [] };
  const map = new Map();
  let freeMeals = 0;
  for (const m of mealsInWeek(ws)) {
    const r = recipeById(m.recipeId);
    if (!r) { freeMeals++; continue; }
    const scale = (m.servings || r.servings || 1) / (r.servings || 1);
    for (const ing of r.ingredients) {
      if (!ing.name?.trim()) continue;
      if (R.matchRule(ing.name)?.frozenOnly) {
        const o = m.frozen?.[ing.name];
        if (o === undefined ? ing.frozen !== false : o) continue; // already in my freezer
      }
      const k =ing.name.trim() + '|' + (ing.unit || '');
      let e = map.get(k);
      if (!e) { e = { key: k, name: ing.name.trim(), unit: ing.unit || '', qty: 0, aisle: ing.aisle || R.guessAisle(ing.name) }; map.set(k, e); }
      if (ing.qty) e.qty += Number(ing.qty) * scale;
    }
  }
  for (const x of sh.extra || []) {
    map.set('x:' + x.id, { key: 'x:' + x.id, name: x.name, unit: '', qty: 0, aisle: R.guessAisle(x.name), extra: x.id });
  }
  const items = [...map.values()];
  items.forEach(i => (i.checked = !!sh.checked?.[i.key]));
  return { key, items, freeMeals };
}
const qtyText = i => (i.qty ? `${R.fmtQty(i.qty)} ${i.unit}`.trim() : '');
function viewShop() {
  const ws = curWeek();
  const { items, freeMeals } = shopData(ws);
  let html = weekNav(ws) + `<form id="shopAdd" class="inline-form">
    <input name="item" placeholder="להוסיף פריט לרשימה…" autocomplete="off">
    <button class="btn primary">הוספה</button></form>`;
  if (!items.length) {
    html += `<p class="empty">הרשימה ריקה. היא נבנית אוטומטית מהמתכונים של הארוחות בשבוע.</p>`;
  } else {
    for (const aisle of R.AISLES) {
      const list = items.filter(i => i.aisle === aisle).sort((a, b) => a.checked - b.checked || a.name.localeCompare(b.name, 'he'));
      if (!list.length) continue;
      html += `<section class="card shop"><h3>${aisle}</h3>${list.map(i => `
        <div class="shop-row${i.checked ? ' checked' : ''}">
          <label class="check"><input type="checkbox" data-shop-key="${esc(i.key)}"${i.checked ? ' checked' : ''}>
            <span class="s-name">${esc(i.name)}</span> <span class="s-qty">${esc(qtyText(i))}</span></label>
          ${i.extra ? `<button class="icon-btn small" data-act="shop-del-extra" data-id="${i.extra}" aria-label="הסרה">✕</button>` : ''}
        </div>`).join('')}</section>`;
    }
    html += `<div class="actions"><button class="btn primary" data-act="shop-share">שיתוף (וואטסאפ)</button>
      <button class="btn ghost" data-act="shop-clear">ניקוי מה שסומן</button></div>`;
  }
  html += `<p class="muted note">מצרכים שסומנו כ"קפוא" לא נכנסים לרשימה – הם כבר במקפיא.</p>`;
  if (freeMeals) html += `<p class="muted note">${freeMeals} ארוחות בלי מתכון לא נכנסו לרשימה.</p>`;
  return html;
}

function viewRecipes() {
  const list = state.recipes.slice().sort(byName).map(r => {
    const hints = [...new Set([
      ...r.ingredients.map(i => R.matchRule(i.name)?.cat).filter(Boolean),
      ...(r.prep || []).map(p => p.cat || 'other'),
    ])].map(icon).join(' ');
    return `<button class="recipe" data-act="edit-recipe" data-id="${r.id}" data-name="${esc(r.name)}">
      <span class="m-name">${esc(r.name)}</span>
      <span class="m-sub">${r.servings} מנות · ${r.ingredients.length} מצרכים ${hints}</span></button>`;
  }).join('');
  return `<div class="inline-form"><input id="rsearch" type="search" placeholder="חיפוש מתכון…">
    <button class="btn primary" data-act="new-recipe">+ מתכון</button></div>
    <div id="rlist">${list || '<p class="empty">אין עדיין מתכונים.</p>'}</div>`;
}

function viewSettings() {
  const s = state.settings;
  const dayOpts = R.DAYS.map((d, i) => `<option value="${i}"${Number(s.planningDay) === i ? ' selected' : ''}>${d}</option>`).join('');
  return `<section class="card form">
      <h2>זמנים</h2>
      <label>שעת ארוחת ערב<input type="time" data-setting="dinnerTime" value="${s.dinnerTime}"></label>
      <label>שעת ארוחת צהריים<input type="time" data-setting="lunchTime" value="${s.lunchTime}"></label>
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
      <p class="muted">הזמנים מבוססים על הפשרה במקרר, לא על השיש. מומלץ לבדוק אותם מול הנחיות משרד הבריאות.</p>
    </section>
    <section class="card form">
      <button class="btn danger ghost" data-act="reset">מחיקת כל הנתונים</button>
    </section>`;
}

const VIEWS = { week: viewWeek, prep: viewPrep, shop: viewShop, recipes: viewRecipes, settings: viewSettings };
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
    ? `<button class="btn" data-act="push-test">התראת בדיקה</button>
       <button class="btn" data-act="push-sync">סנכרון עכשיו</button>
       <button class="btn ghost danger" data-act="push-off">כיבוי</button>`
    : '<button class="btn primary" data-act="push-on">הפעלת תזכורות</button>';
  return `<section class="card form">
    <h2>תזכורות בטלפון</h2>${iosHint}
    <label>כתובת שרת התזכורות<input type="url" data-push="serverUrl" value="${esc(p.serverUrl)}" dir="ltr"
      placeholder="https://….workers.dev" autocapitalize="off" autocorrect="off" spellcheck="false"></label>
    <p class="muted" id="pushStatus">${pushStatusText()}</p>
    <div class="actions">${buttons}</div>
  </section>`;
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
      body: `לארוחת ${t.meal.name} · ${R.DAYS[t.mealAt.getDay()]} ${R.fmtHM(t.mealAt)}`,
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
    const res = await api('/sync', { deviceKey: state.push.deviceKey, subscription: sub.toJSON(), reminders: buildReminders() });
    Object.assign(state.push, { lastSync: Date.now(), lastError: res.lastError || '', pending: res.pending });
  } catch (e) {
    state.push.lastError = navigator.onLine === false ? 'אין אינטרנט – יסונכרן כשהחיבור יחזור' : e.message;
  }
  persist();
  showPushStatus();
}

// ---------- meal dialog ----------
function openMeal(id, date) {
  const m = id ? structuredClone(state.meals.find(x => x.id === id))
    : { id: null, date, slot: 'dinner', time: state.settings.dinnerTime, recipeId: '', name: '', servings: 4, frozen: {} };
  if (!m) return;
  const opts = state.recipes.slice().sort(byName)
    .map(r => `<option value="${r.id}"${r.id === m.recipeId ? ' selected' : ''}>${esc(r.name)}</option>`).join('');
  dlg.innerHTML = `<form class="sheet" id="mealForm">
    <header class="sheet-h"><h2>${id ? 'עריכת ארוחה' : 'ארוחה חדשה'}</h2>
      <button type="button" class="icon-btn" data-act="close" aria-label="סגירה">✕</button></header>
    <label>מה מבשלים?<select name="recipeId"><option value="">אחר – כתיבה חופשית</option>${opts}</select></label>
    <label class="free"${m.recipeId ? ' hidden' : ''}>שם הארוחה<input name="mealName" value="${esc(m.recipeId ? '' : m.name)}" placeholder="למשל: שניצל עוף"></label>
    <div class="row3">
      <label>תאריך<input type="date" name="date" value="${m.date}" required></label>
      <label>ארוחה<select name="slot"><option value="dinner">ערב</option><option value="lunch"${m.slot === 'lunch' ? ' selected' : ''}>צהריים</option></select></label>
      <label>שעה<input type="time" name="time" value="${m.time}" required></label>
    </div>
    <label>מנות<input type="number" name="servings" min="1" max="60" inputmode="numeric" value="${m.servings}"></label>
    <fieldset class="frz" id="frz" hidden></fieldset>
    <div class="preview" id="pv"></div>
    <footer class="sheet-f">
      ${id ? '<button type="button" class="btn danger ghost" data-act="meal-delete">מחיקה</button>' : ''}
      <button type="submit" class="btn primary">שמירה</button>
    </footer>
  </form>`;
  dlg.dataset.mealId = id || '';
  const f = document.getElementById('mealForm');
  renderFrozen(f, m.frozen || {});
  updatePreview(f);
  f.addEventListener('change', e => {
    const n = e.target.name;
    if (n === 'recipeId') {
      const r = recipeById(e.target.value);
      f.querySelector('.free').hidden = !!r;
      if (r) f.elements.servings.value = r.servings;
      renderFrozen(f, {});
    }
    if (n === 'mealName') renderFrozen(f, readFrozen(f));
    if (n === 'slot') f.elements.time.value = e.target.value === 'lunch' ? state.settings.lunchTime : state.settings.dinnerTime;
    updatePreview(f);
  });
  f.addEventListener('input', () => updatePreview(f));
  f.addEventListener('submit', e => { e.preventDefault(); saveMeal(f); });
  dlg.showModal();
}
function readFrozen(f) {
  const o = {};
  f.querySelectorAll('#frz input[type=checkbox]').forEach(c => (o[c.dataset.name] = c.checked));
  return o;
}
function readMeal(f) {
  const g = n => f.elements[n].value;
  const r = recipeById(g('recipeId'));
  return {
    id: dlg.dataset.mealId || 'preview',
    date: g('date'), slot: g('slot'), time: g('time') || state.settings.dinnerTime,
    recipeId: r ? r.id : '', name: r ? r.name : g('mealName').trim(),
    servings: Math.max(1, Number(g('servings')) || 1),
    frozen: readFrozen(f),
  };
}
function renderFrozen(f, prev) {
  const m = readMeal(f);
  const items = R.freezables(m, recipeById(m.recipeId));
  const fs = f.querySelector('#frz');
  fs.hidden = !items.length;
  fs.innerHTML = items.length ? `<legend>מה קפוא אצלך?</legend>` + items.map(i =>
    `<label class="check"><input type="checkbox" data-name="${esc(i.name)}"${(prev[i.name] ?? i.frozen) ? ' checked' : ''}> ${esc(i.name)} קפוא</label>`).join('') : '';
}
function updatePreview(f) {
  const pv = f.querySelector('#pv');
  const m = readMeal(f);
  if (!m.date) { pv.innerHTML = ''; return; }
  const tasks = R.computeMealTasks(m, recipeById(m.recipeId), state.settings);
  const now = new Date();
  pv.innerHTML = tasks.length ? `<h3>תזכורות שייווצרו</h3>` + tasks.map(t => {
    const late = t.fireAt < now && t.mealAt > now;
    const warn = t.cat === 'thaw' ? 'אין מספיק זמן להפשרה בטוחה במקרר. כדאי להחליף ארוחה או יום.' : 'הזמן להכנה הזו כבר עבר.';
    return `<div class="pv-row${late ? ' warn' : ''}">${icon(t.cat)} <b>${when(t.fireAt)} ${R.fmtDM(t.fireAt)}</b> – ${esc(t.title)}
      ${t.adjusted ? '<span class="muted">(הוקדם בגלל שעות שקט)</span>' : ''}
      ${late ? `<div class="warn-txt">⚠️ ${warn}</div>` : ''}</div>`;
  }).join('') : `<p class="muted">אין הכנות מיוחדות לארוחה הזו.</p>`;
}
function clearStatuses(mealId) {
  for (const k of Object.keys(state.taskStatus)) if (k.startsWith(mealId + '|')) delete state.taskStatus[k];
}
function saveMeal(f) {
  const m = readMeal(f);
  if (!m.name) { toast('צריך לבחור מתכון או לכתוב שם'); return; }
  if (dlg.dataset.mealId) {
    const i = state.meals.findIndex(x => x.id === m.id);
    const old = state.meals[i];
    if (old.date !== m.date || old.time !== m.time) clearStatuses(m.id);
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

// ---------- recipe dialog ----------
const catOpts = sel => Object.entries(R.CATS).map(([k, v]) => `<option value="${k}"${k === sel ? ' selected' : ''}>${v.icon} ${v.label}</option>`).join('');
function ingRow(i = {}) {
  const rule = R.matchRule(i.name);
  return `<div class="ing-row">
    <input class="i-name" placeholder="מצרך" value="${esc(i.name)}">
    <input class="i-qty" type="number" step="any" min="0" inputmode="decimal" placeholder="כמות" value="${i.qty ?? ''}">
    <select class="i-unit">${R.UNITS.map(u => `<option value="${u}"${u === (i.unit || '') ? ' selected' : ''}>${u || '—'}</option>`).join('')}</select>
    <select class="i-aisle"><option value="">מחלקה: אוטומטית</option>${R.AISLES.map(a => `<option${a === i.aisle ? ' selected' : ''}>${a}</option>`).join('')}</select>
    <label class="check i-frz"${rule?.frozenOnly ? '' : ' hidden'}><input type="checkbox" class="i-frozen"${i.frozen !== false ? ' checked' : ''}> בד״כ קפוא</label>
    <span class="i-hint muted">${esc(R.ruleHint(i))}</span>
    <button type="button" class="icon-btn small" data-act="del-row" aria-label="הסרה">✕</button>
  </div>`;
}
function prepRow(p = {}) {
  return `<div class="prep-row">
    <input class="p-title" placeholder="למשל: להכין מרינדה" value="${esc(p.title)}">
    <label class="p-hours"><input type="number" class="p-h" min="0" step="0.5" inputmode="decimal" value="${p.hours ?? ''}"> ש׳ לפני</label>
    <select class="p-cat">${catOpts(p.cat || 'other')}</select>
    <button type="button" class="icon-btn small" data-act="del-row" aria-label="הסרה">✕</button>
  </div>`;
}
function openRecipe(id) {
  const r = id ? recipeById(id) : { name: '', servings: 4, ingredients: [{}, {}, {}], prep: [], notes: '' };
  dlg.innerHTML = `<form class="sheet" id="recipeForm">
    <header class="sheet-h"><h2>${id ? 'עריכת מתכון' : 'מתכון חדש'}</h2>
      <button type="button" class="icon-btn" data-act="close" aria-label="סגירה">✕</button></header>
    <div class="row2"><label>שם<input name="rname" value="${esc(r.name)}" required></label>
      <label>מנות<input type="number" name="servings" min="1" inputmode="numeric" value="${r.servings}"></label></div>
    <h3>מצרכים</h3>
    <p class="muted">הפשרה והשריה נוספות אוטומטית לפי שם המצרך (למשל "חזה עוף", "בשר טחון", "גרגרי חומוס").</p>
    <div id="ings">${r.ingredients.map(ingRow).join('')}</div>
    <button type="button" class="btn small" data-act="add-ing">+ מצרך</button>
    <h3>הכנות נוספות</h3>
    <div id="preps">${(r.prep || []).map(prepRow).join('')}</div>
    <button type="button" class="btn small" data-act="add-prep">+ הכנה</button>
    <label>הערות<textarea name="notes" rows="3">${esc(r.notes)}</textarea></label>
    <footer class="sheet-f">
      ${id ? '<button type="button" class="btn danger ghost" data-act="recipe-delete">מחיקה</button>' : ''}
      <button type="submit" class="btn primary">שמירה</button>
    </footer>
  </form>`;
  dlg.dataset.recipeId = id || '';
  const f = document.getElementById('recipeForm');
  f.addEventListener('input', e => {
    const row = e.target.closest('.ing-row');
    if (!row) return;
    const ing = { name: row.querySelector('.i-name').value, qty: row.querySelector('.i-qty').value, unit: row.querySelector('.i-unit').value };
    row.querySelector('.i-hint').textContent = R.ruleHint(ing);
    row.querySelector('.i-frz').hidden = !R.matchRule(ing.name)?.frozenOnly;
  });
  f.addEventListener('submit', e => { e.preventDefault(); saveRecipe(f); });
  dlg.showModal();
}
function saveRecipe(f) {
  const name = f.elements.rname.value.trim();
  if (!name) { toast('צריך שם למתכון'); return; }
  const ingredients = [...f.querySelectorAll('.ing-row')].map(row => {
    const ing = {
      name: row.querySelector('.i-name').value.trim(),
      qty: Number(row.querySelector('.i-qty').value) || 0,
      unit: row.querySelector('.i-unit').value,
    };
    const aisle = row.querySelector('.i-aisle').value;
    if (aisle) ing.aisle = aisle;
    if (!row.querySelector('.i-frozen').checked) ing.frozen = false;
    return ing;
  }).filter(i => i.name);
  const prep = [...f.querySelectorAll('.prep-row')].map(row => ({
    title: row.querySelector('.p-title').value.trim(),
    hours: Number(row.querySelector('.p-h').value) || 0,
    cat: row.querySelector('.p-cat').value,
  })).filter(p => p.title && p.hours > 0);
  const id = dlg.dataset.recipeId || R.uid();
  const recipe = { id, name, servings: Math.max(1, Number(f.elements.servings.value) || 1), ingredients, prep, notes: f.elements.notes.value };
  const i = state.recipes.findIndex(r => r.id === id);
  if (i >= 0) state.recipes[i] = recipe; else state.recipes.push(recipe);
  state.meals.forEach(m => { if (m.recipeId === id) m.name = name; });
  save();
  dlg.close();
  render();
  toast('המתכון נשמר');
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
    if (!Array.isArray(data.recipes) || !Array.isArray(data.meals)) throw new Error('הקובץ לא נראה כמו גיבוי של האפליקציה');
    if (!confirm(`לשחזר ${data.recipes.length} מתכונים ו-${data.meals.length} ארוחות? הנתונים הנוכחיים יוחלפו.`)) return;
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
      if (list.length) lines.push('', `*${aisle}*`, ...list.map(i => `• ${i.name} ${qtyText(i)}`.trim()));
    }
    const text = lines.join('\n');
    if (navigator.share) { try { await navigator.share({ text }); } catch { /* cancelled */ } }
    else window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank');
  },
  'shop-clear': () => {
    const key = R.ymd(curWeek());
    const sh = state.shopping[key];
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
  'new-recipe': () => openRecipe(null),
  'edit-recipe': b => openRecipe(b.dataset.id),
  'add-ing': () => { document.getElementById('ings').insertAdjacentHTML('beforeend', ingRow()); document.querySelector('#ings .ing-row:last-child .i-name').focus(); },
  'add-prep': () => { document.getElementById('preps').insertAdjacentHTML('beforeend', prepRow()); document.querySelector('#preps .prep-row:last-child .p-title').focus(); },
  'del-row': b => b.closest('.ing-row, .prep-row').remove(),
  'recipe-delete': () => {
    const id = dlg.dataset.recipeId;
    const used = state.meals.filter(m => m.recipeId === id).length;
    if (!confirm(used ? `המתכון משמש ב-${used} ארוחות. הן יישארו ביומן בלי מתכון. למחוק?` : 'למחוק את המתכון?')) return;
    state.recipes = state.recipes.filter(r => r.id !== id);
    state.meals.forEach(m => { if (m.recipeId === id) m.recipeId = ''; });
    save(); dlg.close(); render();
  },
  'push-on': () => enablePush(),
  'push-test': async () => {
    try {
      const r = await api('/test', { deviceKey: state.push.deviceKey });
      toast(r.ok ? 'נשלחה התראת בדיקה – היא אמורה להגיע תוך כמה שניות' : `שירות ההתראות החזיר שגיאה ${r.status}`);
    } catch (e) { toast('הבדיקה נכשלה: ' + e.message); }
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
    if (!confirm('למחוק את כל המתכונים, הארוחות וההגדרות? אי אפשר לבטל.')) return;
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
document.addEventListener('input', e => {
  if (e.target.id !== 'rsearch') return;
  const q = e.target.value.trim();
  document.querySelectorAll('#rlist .recipe').forEach(b => (b.hidden = !!q && !b.dataset.name.includes(q)));
});
dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });

// ---------- start ----------
async function init() {
  try { state = await loadState(); } catch (e) { console.error(e); }
  if (state) state = migrate(state);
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
