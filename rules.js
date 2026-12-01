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
  { id: 't-chicken', name: 'עוף', icon: '🍗', action: 'thaw', hours: 24 },
  { id: 't-fish', name: 'דגים', icon: '🐟', action: 'thaw', hours: 12 },
  { id: 't-sausage', name: 'נקניקיות', icon: '🌭', action: 'thaw', hours: 1 },
];
// Bumped when a new default type is added, so existing phones get it once (and can still delete it).
export const TYPES_VERSION = 2;

export function itemLabel(item, type) {
  if (!type) return item.note || 'סוג שנמחק';
  return item.note ? `${type.name} – ${item.note}` : type.name;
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

// One reminder per item that needs prep (a frozen item needs thawing; an item marked fresh needs nothing).
export function computeMealTasks(meal, types, settings) {
  const mealAt = toDate(meal.date, mealTime(meal, settings));
  const out = [];
  for (const item of meal.items || []) {
    const type = types.find(t => t.id === item.typeId);
    const hours = Number(type?.hours);
    if (!type || !ACTIONS[type.action]?.verb || !(hours > 0)) continue;
    if (type.action === 'thaw' && item.frozen === false) continue;
    const plannedAt = new Date(mealAt.getTime() - hours * 3600e3);
    const { date, adjusted } = adjustQuiet(plannedAt, settings);
    out.push({
      id: `${meal.id}|${item.id}`, title: `${ACTIONS[type.action].verb}: ${itemLabel(item, type)}`,
      hours, cat: type.action, plannedAt, fireAt: date, adjusted, mealAt,
    });
  }
  return out.sort((a, b) => a.fireAt - b.fireAt);
}
