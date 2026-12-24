const DAY_ALIASES = {
  sun: 'Sun', sunday: 'Sun', su: 'Sun', 'الأحد': 'Sun',
  mon: 'Mon', monday: 'Mon', mo: 'Mon', 'الاثنين': 'Mon',
  tue: 'Tue', tuesday: 'Tue', tu: 'Tue', 'الثلاثاء': 'Tue',
  wed: 'Wed', wednesday: 'Wed', we: 'Wed', 'الأربعاء': 'Wed',
  thu: 'Thu', thursday: 'Thu', th: 'Thu', 'الخميس': 'Thu',
  fri: 'Fri', friday: 'Fri', fr: 'Fri', 'الجمعة': 'Fri',
  sat: 'Sat', saturday: 'Sat', sa: 'Sat', 'السبت': 'Sat',
};
const DAY_ORDER = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

const isHHMM = (s) => HHMM.test(String(s ?? ''));

const toMinutes = (s) => {
  const m = HHMM.exec(s);
  if (!m) throw new Error(`Invalid HH:MM time "${s}"`);
  return Number(m[1]) * 60 + Number(m[2]);
};

/** Normalizes "Sun Tue Thu", "sun,tue", ["Sun"] → "Sun,Tue,Thu"; returns null if any token is unknown. */
function normalizeDays(input) {
  const tokens = Array.isArray(input) ? input : String(input ?? '').split(/[\s,/;|-]+/);
  const days = [];
  for (const t of tokens.map((x) => String(x).trim()).filter(Boolean)) {
    const d = DAY_ALIASES[t.toLowerCase()] || DAY_ALIASES[t];
    if (!d) return null;
    if (!days.includes(d)) days.push(d);
  }
  if (!days.length) return null;
  return days.sort((a, b) => DAY_ORDER.indexOf(a) - DAY_ORDER.indexOf(b)).join(',');
}

const daysOf = (section) => String(section.days).split(',');

/** Article 9: conflict if they share a day and startA < endB && startB < endA (minute precision). */
function sectionsConflict(a, b) {
  const shared = daysOf(a).some((d) => daysOf(b).includes(d));
  if (!shared) return false;
  return toMinutes(a.start_time) < toMinutes(b.end_time) && toMinutes(b.start_time) < toMinutes(a.end_time);
}

module.exports = { isHHMM, toMinutes, normalizeDays, sectionsConflict, DAY_ORDER };
