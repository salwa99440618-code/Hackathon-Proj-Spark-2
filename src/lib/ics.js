const ICS_DAYS = { Sun: 'SU', Mon: 'MO', Tue: 'TU', Wed: 'WE', Thu: 'TH', Fri: 'FR', Sat: 'SA' };
const JS_DAY = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

const pad = (n) => String(n).padStart(2, '0');
const escapeText = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

/** Fold lines to 75 octets per RFC 5545. */
function fold(line) {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const parts = [];
  let start = 0;
  while (start < bytes.length) {
    let end = Math.min(start + (parts.length ? 74 : 75), bytes.length);
    while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end -= 1; // don't split a UTF-8 sequence
    parts.push(bytes.subarray(start, end).toString('utf8'));
    start = end;
  }
  return parts.join('\r\n ');
}

/** First date on/after `startDate` (YYYY-MM-DD) that falls on one of `days`. */
function firstOccurrence(startDate, days) {
  const d = new Date(`${startDate}T00:00:00Z`);
  for (let i = 0; i < 7; i += 1) {
    const day = Object.keys(JS_DAY).find((k) => JS_DAY[k] === d.getUTCDay());
    if (days.includes(day)) return d;
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return d;
}

const ymd = (d) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;

/** Weekly recurring VEVENT per section, floating local time, for `weeks` weeks from semester start. */
function buildIcs({ scheduleId, semester, sections, startDate, weeks, calName }) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const until = new Date(`${startDate}T23:59:59Z`);
  until.setUTCDate(until.getUTCDate() + weeks * 7 - 1);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Northfield University//Smart Academic Advisor//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeText(calName || `Schedule ${semester}`)}`,
  ];
  for (const s of sections) {
    const days = String(s.days).split(',');
    const first = firstOccurrence(startDate, days);
    const [sh, sm] = s.start_time.split(':');
    const [eh, em] = s.end_time.split(':');
    lines.push(
      'BEGIN:VEVENT',
      `UID:schedule-${scheduleId}-section-${s.section_id}@advisor.northfield.edu`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${ymd(first)}T${sh}${sm}00`,
      `DTEND:${ymd(first)}T${eh}${em}00`,
      `RRULE:FREQ=WEEKLY;BYDAY=${days.map((d) => ICS_DAYS[d]).join(',')};UNTIL=${ymd(until)}T235959Z`,
      `SUMMARY:${escapeText(`${s.course_code} ${s.name_en || ''} (Sec ${s.section_number})`.trim())}`,
      `LOCATION:${escapeText(s.room || '')}`,
      `DESCRIPTION:${escapeText(`${s.name_ar || ''}\nInstructor: ${s.instructor || 'TBA'}\nCredits: ${s.credits}`)}`,
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

module.exports = { buildIcs };
