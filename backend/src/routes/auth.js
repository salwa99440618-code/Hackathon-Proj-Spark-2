const express = require('express');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const db = require('../db');
const config = require('../config');
const { signToken, requireAuth } = require('../middleware/auth');
const { badRequest, conflict, forbidden, unauthorized, unprocessable, HttpError } = require('../lib/errors');
const { generateAnonymizedId, audit, sendMail, normalizeMajor } = require('../lib/platform');

const router = express.Router();

const UNIVERSITY_ID_RE = /^\d{7}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RESEND_COOLDOWN_MS = 60 * 1000;

function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) return 'password is required (min 8 characters)';
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return 'password must contain letters and digits';
  return null;
}

/** Own-profile view: the authenticated user may see their own identity. */
const profile = (u) => ({
  id: u.id,
  role: u.role,
  anonymized_id: u.anonymized_id,
  full_name: u.full_name,
  email: u.email,
  university_id: u.university_id,
  major: u.major,
  status: u.status,
  language_pref: u.language_pref,
});

function issueOtp(email) {
  const d = db.get();
  d.prepare('UPDATE otp_codes SET verified = 1 WHERE email = ? AND verified = 0').run(email); // invalidate older codes
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const expiresAt = new Date(Date.now() + config.otpTtlMinutes * 60 * 1000).toISOString();
  d.prepare('INSERT INTO otp_codes (email, code, expires_at) VALUES (?, ?, ?)').run(email, code, expiresAt);
  sendMail({
    to: email,
    subject: 'Your verification code / رمز التحقق',
    text: `Your code is ${code}. It expires in ${config.otpTtlMinutes} minutes.`,
    action: 'otp_email_sent',
    target: 'otp_codes',
  });
  return { code, expiresAt };
}

router.post('/student/signup', (req, res) => {
  const { full_name: fullName, university_id: universityId, email, password, major, language_pref: lang = 'ar' } = req.body || {};
  const errors = [];
  if (!fullName || String(fullName).trim().length < 2) errors.push({ field: 'full_name', message: 'full_name is required' });
  if (typeof universityId !== 'string' || !UNIVERSITY_ID_RE.test(universityId)) {
    errors.push({ field: 'university_id', message: 'university_id must be exactly 7 digits (^\\d{7}$), sent as a string' });
  }
  if (!email || !EMAIL_RE.test(email)) errors.push({ field: 'email', message: 'a valid email is required' });
  const pwErr = validatePassword(password);
  if (pwErr) errors.push({ field: 'password', message: pwErr });
  const normMajor = normalizeMajor(major);
  if (!normMajor) errors.push({ field: 'major', message: 'major must be CS, SE or CYS' });
  if (!['ar', 'en'].includes(lang)) errors.push({ field: 'language_pref', message: 'language_pref must be ar or en' });
  if (errors.length) throw unprocessable('Validation failed', errors);

  const d = db.get();
  const existing = d.prepare('SELECT * FROM users WHERE email = ? OR university_id = ?').get(email, universityId);
  if (existing) {
    if (existing.status === 'pending' && existing.role === 'student' && existing.email.toLowerCase() === email.toLowerCase()) {
      throw conflict('Account awaiting email verification — use /api/auth/student/resend-otp', { next: '/api/auth/student/resend-otp' });
    }
    throw conflict('Email or university_id already registered');
  }

  const result = db.transaction(() => {
    const anon = generateAnonymizedId('student');
    const info = d.prepare(`INSERT INTO users (role, anonymized_id, full_name, university_id, email, password_hash, major, status, language_pref)
                            VALUES ('student', ?, ?, ?, ?, ?, ?, 'pending', ?)`)
      .run(anon, String(fullName).trim(), universityId, email, bcrypt.hashSync(password, 10), normMajor, lang);
    const otp = issueOtp(email);
    audit({ role: 'student', anonymized_id: anon }, 'student_signup', `users:${info.lastInsertRowid}`);
    return { otp, anon };
  });

  res.status(201).json({
    message: 'Account created. Enter the 6-digit code sent to your email to activate it.',
    email,
    anonymized_id: result.anon,
    otp_expires_at: result.otp.expiresAt,
    ...(config.exposeOtp ? { dev_otp: result.otp.code } : {}),
  });
});

router.post('/student/verify-otp', (req, res) => {
  const { email, code } = req.body || {};
  if (!email || !/^\d{6}$/.test(String(code ?? ''))) throw unprocessable('email and a 6-digit code are required');
  const d = db.get();
  const user = d.prepare("SELECT * FROM users WHERE email = ? AND role = 'student'").get(email);
  if (!user) throw unauthorized('Invalid code');
  if (user.status === 'active') throw conflict('Account already verified');
  const otp = d.prepare('SELECT * FROM otp_codes WHERE email = ? AND verified = 0 ORDER BY id DESC LIMIT 1').get(email);
  if (!otp || otp.code !== String(code)) throw unauthorized('Invalid code');
  if (new Date(otp.expires_at) < new Date()) throw new HttpError(410, 'OTP_EXPIRED', 'Code expired — request a new one');
  db.transaction(() => {
    d.prepare('UPDATE otp_codes SET verified = 1 WHERE id = ?').run(otp.id);
    d.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(user.id);
    audit(user, 'student_email_verified', `users:${user.id}`);
  });
  const active = { ...user, status: 'active' };
  res.json({ token: signToken(active), user: profile(active) });
});

router.post('/student/resend-otp', (req, res) => {
  const { email } = req.body || {};
  if (!email) throw unprocessable('email is required');
  const d = db.get();
  const user = d.prepare("SELECT * FROM users WHERE email = ? AND role = 'student'").get(email);
  // Same response whether or not the account exists, to avoid account enumeration.
  const generic = { message: 'If the account is awaiting verification, a new code has been sent.' };
  if (!user || user.status !== 'pending') return res.json(generic);
  const last = d.prepare('SELECT created_at FROM otp_codes WHERE email = ? ORDER BY id DESC LIMIT 1').get(email);
  if (last && Date.now() - new Date(last.created_at).getTime() < RESEND_COOLDOWN_MS) {
    throw new HttpError(429, 'TOO_MANY_REQUESTS', 'Please wait a minute before requesting another code');
  }
  const otp = db.transaction(() => issueOtp(email));
  return res.json({ ...generic, otp_expires_at: otp.expiresAt, ...(config.exposeOtp ? { dev_otp: otp.code } : {}) });
});

router.post('/login', (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) throw badRequest('email and password are required');
  const user = db.get().prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user || !bcrypt.compareSync(String(password), user.password_hash)) throw unauthorized('Invalid email or password');
  if (user.role === 'helper' && user.status === 'pending') throw new HttpError(403, 'HELPER_PENDING', 'Helper account is awaiting admin approval');
  if (user.role === 'helper' && user.status === 'rejected') throw new HttpError(403, 'HELPER_REJECTED', 'Helper application was rejected');
  if (user.status === 'pending') throw new HttpError(403, 'EMAIL_NOT_VERIFIED', 'Verify your email with the 6-digit code first');
  if (user.status !== 'active') throw forbidden(`Account is ${user.status}`);
  audit(user, 'login', `users:${user.id}`);
  res.json({ token: signToken(user), user: profile(user) });
});

router.post('/helper/request', (req, res) => {
  const { full_name: fullName, email, password, major, university_id: universityId = null, language_pref: lang = 'ar' } = req.body || {};
  const errors = [];
  if (!fullName || String(fullName).trim().length < 2) errors.push({ field: 'full_name', message: 'full_name is required' });
  if (!email || !EMAIL_RE.test(email)) errors.push({ field: 'email', message: 'a valid email is required' });
  const pwErr = validatePassword(password);
  if (pwErr) errors.push({ field: 'password', message: pwErr });
  const normMajor = normalizeMajor(major);
  if (!normMajor) errors.push({ field: 'major', message: 'major must be CS, SE or CYS' });
  if (universityId !== null && (typeof universityId !== 'string' || !UNIVERSITY_ID_RE.test(universityId))) {
    errors.push({ field: 'university_id', message: 'university_id must be exactly 7 digits when provided' });
  }
  if (!['ar', 'en'].includes(lang)) errors.push({ field: 'language_pref', message: 'language_pref must be ar or en' });
  if (errors.length) throw unprocessable('Validation failed', errors);
  const d = db.get();
  if (d.prepare('SELECT 1 FROM users WHERE email = ? OR (university_id IS NOT NULL AND university_id = ?)').get(email, universityId)) {
    throw conflict('Email or university_id already registered');
  }
  const anon = db.transaction(() => {
    const a = generateAnonymizedId('helper');
    const info = d.prepare(`INSERT INTO users (role, anonymized_id, full_name, university_id, email, password_hash, major, status, language_pref)
               VALUES ('helper', ?, ?, ?, ?, ?, ?, 'pending', ?)`)
      .run(a, String(fullName).trim(), universityId, email, bcrypt.hashSync(password, 10), normMajor, lang);
    audit({ role: 'helper', anonymized_id: a }, 'helper_access_requested', `users:${info.lastInsertRowid}`);
    return a;
  });
  res.status(201).json({ message: 'Helper request submitted and pending admin approval.', anonymized_id: anon, status: 'pending' });
});

router.get('/me', requireAuth(), (req, res) => res.json({ user: profile(req.user) }));

module.exports = router;
