// Dates, prep rules engine, aisles and starter recipes.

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
export const fmtQty = q => String(Math.round(q * 100) / 100);
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// ---------- units and aisles ----------
export const UNITS = ['', 'יח׳', 'ק״ג', 'גרם', 'כוס', 'כף', 'כפית', 'ליטר', 'מ״ל', 'חבילה', 'קופסה', 'שן', 'צרור'];
export const AISLES = ['ירקות ופירות', 'קצביה ועוף', 'דגים', 'מוצרי חלב וביצים', 'מאפייה', 'קפואים',
  'יבשים ושימורים', 'תבלינים ורטבים', 'משקאות', 'ניקיון ובית', 'אחר'];
const AISLE_WORDS = {
  'ירקות ופירות': ['עגבני', 'מלפפון', 'בצל', 'שום', 'גזר', 'תפוח', 'פלפל', 'חסה', 'פטרוזיליה', 'כוסברה', 'לימון',
    'תפוחי אדמה', 'בטטה', 'קישוא', 'חציל', 'שמיר', 'נענע', 'כרוב', 'ברוקולי', 'כרובית', 'פטריות', 'אבוקדו', 'בננ', 'סלרי'],
  'קצביה ועוף': ['עוף', 'חזה', 'שוקיים', 'כרעיים', 'כרעי', 'פרגיות', 'כנפיים', 'בשר', 'טחון', 'הודו', 'אנטריקוט', 'צלי',
    'כבד', 'סטייק', 'אסאדו', 'שניצל'],
  'דגים': ['דג', 'סלמון', 'אמנון', 'בקלה', 'לברק', 'דניס', 'מושט'],
  'מוצרי חלב וביצים': ['חלב', 'גבינ', 'יוגורט', 'שמנת', 'חמאה', 'ביצ', 'לבנה', 'קוטג'],
  'מאפייה': ['לחם', 'פיתה', 'פיתות', 'לחמני', 'חלה ', 'באגט'],
  'יבשים ושימורים': ['אורז', 'פסטה', 'ספגטי', 'קמח', 'סוכר', 'חומוס', 'שעועית', 'עדשים', 'פירורי', 'שימור', 'רסק',
    'קוסקוס', 'בורגול', 'שמרים', 'שמן', 'טחינה', 'פתיתים', 'קורנפלקס', 'אטריות'],
  'תבלינים ורטבים': ['מלח', 'פפריקה', 'כמון', 'כורכום', 'פלפל שחור', 'רוטב', 'סויה', 'חרדל', 'מיונז', 'קטשופ', 'תבלין',
    'סילאן', 'דבש', 'חומץ', 'אורגנו', 'בזיליקום'],
  'משקאות': ['מיץ', 'יין', 'סודה', 'מים מינרליים'],
  'ניקיון ובית': ['נייר', 'סבון', 'שקיות', 'נייר אפייה', 'רדיד'],
};
export function guessAisle(name = '') {
  let best = 'אחר', len = 0;
  for (const [aisle, words] of Object.entries(AISLE_WORDS)) {
    for (const w of words) if (name.includes(w) && w.length > len) { best = aisle; len = w.length; }
  }
  return best;
}

// ---------- prep rules ----------
// Checked in order; the first rule whose word appears in the ingredient (or free-text meal) name wins.
// frozenOnly rules apply only when the item is frozen. perKg scales the lead time by weight.
// Lead times follow the "thaw in the fridge" guidance; check them against an official food-safety source.
export const CATS = {
  thaw: { icon: '❄️', label: 'הפשרה' },
  soak: { icon: '💧', label: 'השריה' },
  marinate: { icon: '🧂', label: 'מרינדה' },
  rise: { icon: '🍞', label: 'התפחה' },
  buy: { icon: '🛒', label: 'קנייה' },
  cook: { icon: '🍲', label: 'בישול מראש' },
  other: { icon: '📌', label: 'אחר' },
};
const thaw = (id, words, label, hours, perKg) => ({ id, words, label, hours, perKg, cat: 'thaw', frozenOnly: true,
  title: `להעביר את ${label} מהמקפיא למקרר` });
export const PREP_RULES = [
  thaw('thaw-whole-chicken', ['עוף שלם'], 'העוף השלם', 24, 14),
  thaw('thaw-turkey', ['הודו'], 'ההודו', 24, 10),
  thaw('thaw-mince', ['טחון', 'קציצות', 'המבורגר'], 'הבשר הטחון', 18),
  thaw('thaw-fish', ['דג', 'סלמון', 'אמנון', 'בקלה', 'לברק', 'דניס', 'מושט'], 'הדג', 12),
  thaw('thaw-chicken', ['עוף', 'חזה', 'שוקיים', 'כרעיים', 'כרעי', 'פרגיות', 'כנפיים', 'שניצל'], 'העוף', 24),
  thaw('thaw-meat', ['בשר', 'צלי', 'אסאדו', 'אנטריקוט', 'סטייק', 'כתף', 'שייטל', 'אונטריב', 'צלעות'], 'הבשר', 24, 12),
  { id: 'soak', words: ['גרגרי חומוס', 'חומוס יבש', 'שעועית יבשה', 'שעועית לבנה', 'פול'], label: 'הקטניות', hours: 12,
    cat: 'soak', title: 'להשרות את הקטניות במים' },
];
export function matchRule(name = '') {
  return PREP_RULES.find(r => r.words.some(w => name.includes(w))) || null;
}
function toKg(qty, unit) {
  if (!qty) return 0;
  if (unit === 'ק״ג') return qty;
  if (unit === 'גרם') return qty / 1000;
  return 0;
}
function ruleHours(rule, ing, scale) {
  let h = rule.hours;
  if (rule.perKg && ing) {
    const kg = toKg(Number(ing.qty) * scale, ing.unit);
    if (kg) h = Math.max(h, Math.ceil(kg * rule.perKg));
  }
  return h;
}
const isFrozen = (meal, name, def) => {
  const o = meal.frozen?.[name];
  return o === undefined ? def !== false : !!o;
};
export function ruleHint(ing) {
  const r = matchRule(ing?.name);
  if (!r) return '';
  return `${CATS[r.cat].icon} ${CATS[r.cat].label} ${ruleHours(r, ing, 1)} ש׳ לפני`;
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

// Items in a meal that a "frozen" rule applies to, for the "what's frozen?" checkboxes.
export function freezables(meal, recipe) {
  if (recipe) {
    return (recipe.ingredients || [])
      .filter(i => matchRule(i.name)?.frozenOnly)
      .map(i => ({ name: i.name, frozen: i.frozen !== false }));
  }
  return meal.name && matchRule(meal.name)?.frozenOnly ? [{ name: meal.name, frozen: true }] : [];
}

export function computeMealTasks(meal, recipe, settings) {
  const mealAt = toDate(meal.date, meal.time || settings.dinnerTime);
  const out = [];
  const seen = new Set();
  const add = (key, title, hours, cat) => {
    if (seen.has(key)) return;
    seen.add(key);
    const plannedAt = new Date(mealAt.getTime() - hours * 3600e3);
    const { date, adjusted } = adjustQuiet(plannedAt, settings);
    out.push({ id: `${meal.id}|${key}`, key, title, hours, cat, plannedAt, fireAt: date, adjusted, mealAt });
  };
  if (recipe) {
    const scale = (meal.servings || recipe.servings || 1) / (recipe.servings || 1);
    for (const ing of recipe.ingredients || []) {
      const rule = matchRule(ing.name);
      if (!rule) continue;
      if (rule.frozenOnly && !isFrozen(meal, ing.name, ing.frozen)) continue;
      const amount = ing.qty ? ` ${fmtQty(ing.qty * scale)} ${ing.unit || ''}`.trimEnd() : '';
      add(`${rule.id}:${ing.name}`, `${rule.title} (${ing.name}${amount})`, ruleHours(rule, ing, scale), rule.cat);
    }
    (recipe.prep || []).forEach((p, i) => {
      if (p.title && Number(p.hours) > 0) add(`p${i}:${p.title}`, p.title, Number(p.hours), p.cat || 'other');
    });
  } else if (meal.name) {
    const rule = matchRule(meal.name);
    if (rule && (!rule.frozenOnly || isFrozen(meal, meal.name, true))) {
      add(`${rule.id}:${meal.name}`, rule.title, rule.hours, rule.cat);
    }
  }
  return out.sort((a, b) => a.fireAt - b.fireAt);
}

// ---------- starter recipes (editable / deletable in the app) ----------
const I = (name, qty, unit, frozen) => ({ name, qty, unit, ...(frozen === false ? { frozen: false } : {}) });
export const STARTER_RECIPES = [
  { id: 'r-schnitzel', name: 'שניצל עוף', servings: 4, ingredients: [
    I('חזה עוף', 1, 'ק״ג'), I('ביצים', 3, 'יח׳'), I('פירורי לחם', 2, 'כוס'), I('קמח', 1, 'כוס'), I('שמן לטיגון', 1, 'כוס')], prep: [] },
  { id: 'r-drumsticks', name: 'כרעי עוף בתנור עם תפוחי אדמה', servings: 4, ingredients: [
    I('כרעי עוף', 6, 'יח׳'), I('תפוחי אדמה', 1, 'ק״ג'), I('בצל', 2, 'יח׳'), I('פפריקה', 2, 'כף'), I('שמן זית', 3, 'כף')],
    prep: [{ title: 'להכין מרינדה לעוף ולהשרות במקרר', hours: 4, cat: 'marinate' }] },
  { id: 'r-bolognese', name: 'פסטה בולונז', servings: 4, ingredients: [
    I('בשר טחון', 500, 'גרם'), I('פסטה', 500, 'גרם'), I('רסק עגבניות', 1, 'קופסה'), I('בצל', 1, 'יח׳'), I('שום', 3, 'שן')], prep: [] },
  { id: 'r-meatballs', name: 'קציצות ברוטב עגבניות', servings: 5, ingredients: [
    I('בשר טחון', 1, 'ק״ג'), I('ביצים', 2, 'יח׳'), I('פירורי לחם', 0.5, 'כוס'), I('רסק עגבניות', 1, 'קופסה'), I('אורז', 2, 'כוס')], prep: [] },
  { id: 'r-salmon', name: 'סלמון בתנור', servings: 4, ingredients: [
    I('פילה סלמון', 4, 'יח׳'), I('לימון', 1, 'יח׳'), I('שמיר', 1, 'צרור'), I('אורז', 2, 'כוס')], prep: [] },
  { id: 'r-shakshuka', name: 'שקשוקה', servings: 3, ingredients: [
    I('ביצים', 6, 'יח׳'), I('עגבניות', 6, 'יח׳'), I('פלפל אדום', 1, 'יח׳'), I('בצל', 1, 'יח׳'), I('שום', 2, 'שן'), I('לחם', 1, 'יח׳')], prep: [] },
  { id: 'r-hummus', name: 'חומוס ביתי', servings: 6, ingredients: [
    I('גרגרי חומוס יבשים', 500, 'גרם'), I('טחינה גולמית', 1, 'כוס'), I('לימון', 2, 'יח׳'), I('שום', 2, 'שן'), I('פיתות', 6, 'יח׳')],
    prep: [{ title: 'לבשל את החומוס (כשעתיים)', hours: 3, cat: 'cook' }] },
  { id: 'r-challah', name: 'חלה', servings: 8, ingredients: [
    I('קמח', 1, 'ק״ג'), I('שמרים יבשים', 1, 'כף'), I('סוכר', 0.5, 'כוס'), I('ביצים', 2, 'יח׳'), I('שמן', 0.5, 'כוס')],
    prep: [{ title: 'להכין בצק לחלה ולהתפיח', hours: 3, cat: 'rise' }] },
];
