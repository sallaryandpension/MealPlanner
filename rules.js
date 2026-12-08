// Dates, meal types (meat / chicken / fish …), prep reminders and quiet hours.

// ---------- dates ----------
export const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
export const DAYS_SHORT = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];
export const pad = n => String(n).padStart(2, '0');
export const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parseYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const toDate = (s, t) => { const d = parseYmd(s); const [h, mi] = (t || '19:00').split(':').map(Number); d.setHours(h, mi, 0, 0); return d; };
export const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
export const weekStart = d => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - x.getDay()); return x; };
export const fmtDM = d => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
export const fmtHM = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const hm = s => { const [h, m] = (s || '00:00').split(':').map(Number); return h * 60 + m; };
// ---------- meals of the day ----------
// A meal is morning / noon / evening; the clock time used for reminders comes from settings.
export const SLOTS = {
  morning: { label: 'בוקר', setting: 'breakfastTime' },
  lunch: { label: 'צהריים', setting: 'lunchTime' },
  dinner: { label: 'ערב', setting: 'dinnerTime' },
};
export const SLOT_ORDER = ['morning', 'lunch', 'dinner'];
export const slotFromTime = t => (!t ? 'dinner' : t < '11:00' ? 'morning' : t < '16:00' ? 'lunch' : 'dinner');
export const mealTime = (meal, s) => s[SLOTS[meal.slot]?.setting] || meal.time || s.dinnerTime || '19:00';
export const slotLabel = meal => SLOTS[meal.slot]?.label || 'ערב';
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// ---------- supermarket aisles (shopping list) ----------
export const AISLES = ['ירקות ופירות', 'קצביה ועוף', 'דגים', 'מוצרי חלב וביצים', 'מאפייה', 'קפואים',
  'יבשים ושימורים', 'תבלינים ורטבים', 'משקאות', 'ניקיון ובית', 'אחר'];
const AISLE_WORDS = {
  'ירקות ופירות': ['עגבני', 'מלפפון', 'בצל', 'שום', 'גזר', 'תפוח', 'פלפל', 'חסה', 'פטרוזיליה', 'כוסברה', 'לימון',
    'תפוחי אדמה', 'בטטה', 'קישוא', 'חציל', 'שמיר', 'נענע', 'כרוב', 'ברוקולי', 'כרובית', 'פטריות', 'אבוקדו', 'בננ', 'ירקות', 'פירות'],
  'קצביה ועוף': ['עוף', 'חזה', 'שוקיים', 'כרעיים', 'פרגיות', 'כנפיים', 'בשר', 'טחון', 'הודו', 'אנטריקוט', 'צלי', 'כבד', 'סטייק', 'שניצל', 'המבורגר'],
  'דגים': ['דג', 'סלמון', 'אמנון', 'בקלה', 'לברק', 'דניס', 'מושט'],
  'מוצרי חלב וביצים': ['חלב', 'גבינ', 'יוגורט', 'שמנת', 'חמאה', 'ביצ', 'לבנה', 'קוטג'],
  'מאפייה': ['לחם', 'פיתה', 'פיתות', 'לחמני', 'חלה', 'באגט'],
  'יבשים ושימורים': ['אורז', 'פסטה', 'ספגטי', 'קמח', 'סוכר', 'חומוס', 'שעועית', 'עדשים', 'קטניות', 'פירורי', 'שימור',
    'רסק', 'קוסקוס', 'בורגול', 'שמרים', 'שמן', 'טחינה', 'פתיתים', 'אטריות'],
  'תבלינים ורטבים': ['מלח', 'פפריקה', 'כמון', 'כורכום', 'פלפל שחור', 'רוטב', 'סויה', 'חרדל', 'מיונז', 'קטשופ', 'תבלין', 'סילאן', 'דבש', 'חומץ'],
  'משקאות': ['מיץ', 'יין', 'סודה', 'מים מינרליים'],
  'ניקיון ובית': ['נייר', 'סבון', 'שקיות', 'רדיד'],
};
export function guessAisle(name = '') {
  let best = 'אחר', len = 0;
  for (const [aisle, words] of Object.entries(AISLE_WORDS)) {
    for (const w of words) if (name.includes(w) && w.length > len) { best = aisle; len = w.length; }
  }
  return best;
}

// ---------- meal types ----------
// Each type says what has to be done before the meal and how many hours ahead.
// Thaw times assume thawing in the fridge; check them against official food-safety guidance.
export const ACTIONS = {
  thaw: { icon: '❄️', label: 'הפשרה', verb: 'להוציא מהמקפיא למקרר' },
  soak: { icon: '💧', label: 'השריה', verb: 'להשרות במים' },
  none: { icon: '📌', label: 'בלי הכנה', verb: '' },
};
export const DEFAULT_TYPES = [
  { id: 't-beef', name: 'בשר', icon: '🥩', action: 'thaw', hours: 24 },
  { id: 't-chicken', name: 'עוף', icon: '🍗', action: 'thaw', hours: 24, options: [
    { id: 'thick', label: 'עבה', hours: 24 }, { id: 'thin', label: 'דק', hours: 12 }] },
  { id: 't-fish', name: 'דגים', icon: '🐟', action: 'thaw', hours: 12 },
  { id: 't-sausage', name: 'נקניקיות', icon: '🌭', action: 'thaw', hours: 1 },
  { id: 't-none', name: 'ללא הפשרה', icon: '🍽️', action: 'none', hours: 0 },
];
// Bumped when the default types change, so an existing plan gets the additions once (and they can still be deleted).
export const TYPES_VERSION = 3;
export function upgradeTypes(types, from) {
  const out = structuredClone(types);
  const add = id => {
    const t = DEFAULT_TYPES.find(x => x.id === id);
    if (!out.some(x => x.id === id || x.name === t.name)) out.push(structuredClone(t));
  };
  if (from < 2) add('t-sausage');
  if (from < 3) {
    add('t-none');
    const chicken = out.find(t => t.id === 't-chicken');   // only if its time was never changed
    if (chicken && !chicken.options && chicken.action === 'thaw' && Number(chicken.hours) === 24) {
      chicken.options = structuredClone(DEFAULT_TYPES.find(t => t.id === 't-chicken').options);
    }
  }
  return out;
}

// A type can have several prep times (thick / thin chicken). The first one is the default.
// Types saved before that have just `hours`.
export const typeOptions = type => (type?.options?.length ? type.options : [{ id: 'base', label: '', hours: Number(type?.hours) || 0 }]);
// The prep time that applies to this item, or null when it needs no prep ("ללא הפשרה").
export function prepOption(item, type) {
  if (!type || !ACTIONS[type.action]?.verb) return null;
  if (type.action === 'thaw' && item.frozen === false) return null;
  const options = typeOptions(type);
  return options.find(o => o.id === item.optionId) || options[0];
}

export function itemLabel(item, type) {
  if (!type) return item.note || 'סוג שנמחק';
  if (type.id === 't-none') return item.note || type.name;
  const option = prepOption(item, type)?.label;
  const name = option ? `${type.name} ${option}` : type.name;
  return item.note ? `${name} – ${item.note}` : name;
}
export function mealLabel(meal, types) {
  return (meal.items || []).map(i => itemLabel(i, types.find(t => t.id === i.typeId))).join(', ') || 'ארוחה';
}

// Moves a reminder that falls inside quiet hours EARLIER, to 30 minutes before quiet hours start.
export function adjustQuiet(d, s) {
  const qs = hm(s.quietStart), qe = hm(s.quietEnd);
  if (qs === qe) return { date: d, adjusted: false };
  const m = d.getHours() * 60 + d.getMinutes();
  const inQuiet = qs > qe ? (m >= qs || m < qe) : (m >= qs && m < qe);
  if (!inQuiet) return { date: d, adjusted: false };
  const x = new Date(d);
  if (qs > qe && m < qe) x.setDate(x.getDate() - 1);
  const t = Math.max(qs - 30, 0);
  x.setHours(Math.floor(t / 60), t % 60, 0, 0);
  return { date: x, adjusted: true };
}

// ---------- shared plan (used by the app and by the server) ----------
export const USERS = { hadar: 'הדר', or: 'אור' };
export const otherUser = id => (id === 'hadar' ? 'or' : 'hadar');
export const DEFAULT_PLAN_MESSAGE = 'בואי נחליט מה אוכלים השבוע';
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);

// The parts of the data that both phones share.
export function normalizeDoc(d = {}) {
  return {
    types: Array.isArray(d.types) && d.types.length ? d.types : structuredClone(DEFAULT_TYPES),
    meals: Array.isArray(d.meals) ? d.meals : [],
    settings: isObj(d.settings) ? d.settings : {},
    taskStatus: isObj(d.taskStatus) ? d.taskStatus : {},
    shopping: isObj(d.shopping) ? d.shopping : {},
    phrases: isObj(d.phrases) ? d.phrases : {},
  };
}

// Every change is one small operation, so two phones editing at the same time don't overwrite each other.
// `doc` is changed in place. `userId` is who sends it (phrases can only be written for the other person).
export function applyOp(doc, op, userId) {
  const clearTasks = mealId => { for (const k of Object.keys(doc.taskStatus)) if (k.startsWith(mealId + '|')) delete doc.taskStatus[k]; };
  switch (op?.t) {
    case 'meal.put': {
      if (!isObj(op.meal) || typeof op.meal.id !== 'string') throw new Error('bad meal');
      const i = doc.meals.findIndex(m => m.id === op.meal.id);
      if (i >= 0) doc.meals[i] = op.meal; else doc.meals.push(op.meal);
      if (op.clearTasks) clearTasks(op.meal.id);
      break;
    }
    case 'meal.del': doc.meals = doc.meals.filter(m => m.id !== op.id); clearTasks(op.id); break;
    case 'task.set': if (op.value) doc.taskStatus[op.id] = op.value; else delete doc.taskStatus[op.id]; break;
    case 'types.set': if (!Array.isArray(op.types)) throw new Error('bad types'); doc.types = op.types; break;
    case 'settings.set': if (!isObj(op.settings)) throw new Error('bad settings'); Object.assign(doc.settings, op.settings); break;
    case 'shop.set': if (op.value) doc.shopping[op.week] = op.value; else delete doc.shopping[op.week]; break;
    case 'phrases.set':
      if (!USERS[op.to] || op.to === userId) throw new Error('phrases are written for the other person');
      if (!Array.isArray(op.list)) throw new Error('bad phrases');
      doc.phrases[op.to] = op.list.slice(0, 100).map(p => ({ id: String(p.id), text: String(p.text || '').slice(0, 200) })).filter(p => p.text);
      break;
    case 'doc.replace': {   // restore from a backup (keeps the phrases)
      const n = normalizeDoc(op.doc);
      Object.assign(doc, { types: n.types, meals: n.meals, settings: n.settings, taskStatus: n.taskStatus, shopping: n.shopping });
      break;
    }
    default: throw new Error('unknown change: ' + op?.t);
  }
}

// The 7 dates of the week that starts on `sunday` ('YYYY-MM-DD'), computed without time zones.
export function weekDatesFrom(sunday) {
  const [y, m, d] = sunday.split('-').map(Number);
  return [0, 1, 2, 3, 4, 5, 6].map(i => new Date(Date.UTC(y, m - 1, d + i)).toISOString().slice(0, 10));
}
// True when every day of that week has at least one meal.
export const weekIsPlanned = (doc, sunday) => weekDatesFrom(sunday).every(day => (doc.meals || []).some(m => m.date === day));

// 'YYYY-MM-DDTHH:MM' (a datetime-local value) <-> local Date
export const parseLocal = s => { const [d, t] = String(s).split('T'); return toDate(d, t); };
export const toLocalInput = d => `${ymd(d)}T${fmtHM(d)}`;
// How long before the meal, in words: "45 דקות" / "6 שעות"
export const leadText = h => (Math.round(h * 10) === 10 ? 'שעה' : h < 1 ? `${Math.max(0, Math.round(h * 60))} דקות` : `${Math.round(h * 10) / 10} שעות`);

// One reminder per item that needs prep (a frozen item needs thawing; an item marked fresh needs nothing).
// item.remindAt (optional, 'YYYY-MM-DDTHH:MM') is a time the user picked instead of the recommended one.
export function computeMealTasks(meal, types, settings) {
  const mealAt = toDate(meal.date, mealTime(meal, settings));
  const out = [];
  for (const item of meal.items || []) {
    const type = types.find(t => t.id === item.typeId);
    const hours = Number(prepOption(item, type)?.hours);
    if (!(hours > 0)) continue;
    const plannedAt = new Date(mealAt.getTime() - hours * 3600e3);
    const recommended = adjustQuiet(plannedAt, settings);
    const custom = !!item.remindAt;
    const fireAt = custom ? parseLocal(item.remindAt) : recommended.date;
    const leadHours = (mealAt - fireAt) / 3600e3;
    out.push({
      id: `${meal.id}|${item.id}`, itemId: item.id, title: `${ACTIONS[type.action].verb}: ${itemLabel(item, type)}`,
      hours, cat: type.action, plannedAt, fireAt, adjusted: !custom && recommended.adjusted, mealAt,
      custom, recommendedAt: recommended.date, leadHours, tooShort: leadHours < hours - 0.01,
    });
  }
  return out.sort((a, b) => a.fireAt - b.fireAt);
}
