const crypto = require('node:crypto');
const db = require('../db');

/** Generates a unique pseudonym such as "Student #A402" or "Helper #H117" (Article 20). */
function generateAnonymizedId(role) {
  const prefix = role === 'helper' ? 'Helper' : role === 'admin' ? 'Admin' : 'Student';
  const exists = db.get().prepare('SELECT 1 FROM users WHERE anonymized_id = ?');
  for (let i = 0; i < 200; i += 1) {
    const letter = String.fromCharCode(65 + crypto.randomInt(26));
    const id = `${prefix} #${letter}${String(crypto.randomInt(1000)).padStart(3, '0')}`;
    if (!exists.get(id)) return id;
  }
  return `${prefix} #${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
}

/** audit_logs never store PII — only the actor's role and pseudonym. */
function audit(actor, action, targetEntity, details) {
  db.get()
    .prepare('INSERT INTO audit_logs (actor_role, actor_anon_id, action, target_entity, details) VALUES (?, ?, ?, ?, ?)')
    .run(actor?.role || 'system', actor?.anonymized_id || null, action, targetEntity || null, details ? JSON.stringify(details) : null);
}

/**
 * Outbound mail. No SMTP in the hackathon build: messages are written to the console and
 * recorded in audit_logs (recipient redacted) so admins can confirm a mail was triggered.
 */
function sendMail({ to, subject, text, actor, action, target }) {
  if (process.env.NODE_ENV !== 'test') {
    console.log(`[mail] to=${to} subject="${subject}"\n${text}\n`);
  }
  audit(actor, action || 'email_sent', target, { subject, recipient: 'redacted' });
}

const MAJORS = ['CS', 'SE', 'CYS'];
const MAJOR_ALIASES = {
  cs: 'CS', 'computer science': 'CS', 'علم الحاسوب': 'CS',
  se: 'SE', 'software engineering': 'SE', 'هندسة البرمجيات': 'SE',
  cys: 'CYS', cyber: 'CYS', cybersecurity: 'CYS', 'cyber security': 'CYS', 'الأمن السيبراني': 'CYS',
};
const normalizeMajor = (m) => {
  if (!m) return null;
  const s = String(m).trim();
  return MAJORS.includes(s.toUpperCase()) ? s.toUpperCase() : MAJOR_ALIASES[s.toLowerCase()] || null;
};

module.exports = { generateAnonymizedId, audit, sendMail, MAJORS, normalizeMajor };
