const express = require('express');
const db = require('../db');
const { requireAuth, stripPii } = require('../middleware/auth');
const { notFound, unprocessable, conflict, badRequest } = require('../lib/errors');
const { audit, normalizeMajor } = require('../lib/platform');

const router = express.Router();
// requireAuth rejects non-active users, so pending/rejected helpers never reach these handlers.
router.use(requireAuth('helper'), stripPii);

/** Helper view: pseudonym only. The schedule is visible only when the student shared it (Article 18). */
const view = (r) => ({
  id: r.id,
  anonymized_student_id: r.anonymized_student_id,
  major: r.major,
  gpa: r.gpa,
  question: r.question,
  request_type: r.request_type,
  schedule_shared: Boolean(r.schedule_shared),
  mismatch_alerts: db.parseJson(r.mismatch_alerts, []),
  policy_violations: db.parseJson(r.policy_violations, []),
  suggested_schedules: r.schedule_shared ? db.parseJson(r.suggested_schedules, []) : null,
  helper_reply: r.helper_reply,
  recommended_schedule_id: r.recommended_schedule_id,
  status: r.status,
  created_at: r.created_at,
  updated_at: r.updated_at,
});

router.get('/requests', (req, res) => {
  const where = [];
  const params = [];
  if (req.query.major) {
    const major = normalizeMajor(req.query.major);
    if (!major) throw badRequest('major must be CS, SE or CYS');
    where.push('major = ?');
    params.push(major);
  }
  if (req.query.status) {
    where.push('status = ?');
    params.push(String(req.query.status));
  }
  const sql = `SELECT * FROM helper_requests ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY status = 'pending' DESC, created_at ASC`;
  res.json({ requests: db.get().prepare(sql).all(...params).map(view) });
});

router.post('/requests/:id/reply', (req, res) => {
  const id = Number(req.params.id);
  const { reply, approve = false, recommended_schedule_id: recommended = null } = req.body || {};
  if (!reply || String(reply).trim().length < 2) throw unprocessable('reply is required');
  const updated = db.transaction((d) => {
    const r = d.prepare('SELECT * FROM helper_requests WHERE id = ?').get(id);
    if (!r) throw notFound('Request not found');
    if (r.status === 'approved') throw conflict('Request already approved');
    const schedules = r.schedule_shared ? db.parseJson(r.suggested_schedules, []) : [];
    if (recommended !== null) {
      if (!r.schedule_shared) throw unprocessable('The student did not share a schedule for this request');
      if (!schedules.some((s) => s.schedule_id === recommended)) throw unprocessable(`recommended_schedule_id must be one of ${schedules.map((s) => s.schedule_id).join(', ')}`);
    }
    if (approve) {
      if (r.request_type === 'question') throw unprocessable('Only review or overload requests can be approved');
      if (!recommended) throw unprocessable('approve requires recommended_schedule_id');
      const chosen = schedules.find((s) => s.schedule_id === recommended);
      // An approval may only waive the Article 18 advisor-approval requirement, nothing else.
      const otherViolations = (chosen.policy_violations || []).filter((v) => v.rule !== 'HELPER_APPROVAL_REQUIRED');
      if (otherViolations.length) throw unprocessable('Recommended schedule violates registration-guide.md and cannot be approved', otherViolations);
    }
    const status = approve ? 'approved' : 'replied';
    d.prepare(`UPDATE helper_requests SET helper_reply = ?, recommended_schedule_id = ?, status = ?, replied_by = ?,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`)
      .run(String(reply).trim(), recommended, status, req.user.id, id);
    audit(req.user, approve ? 'helper_request_approved' : 'helper_request_replied', `helper_requests:${id}`, { recommended_schedule_id: recommended });
    return d.prepare('SELECT * FROM helper_requests WHERE id = ?').get(id);
  });
  res.json({ request: view(updated) });
});

module.exports = router;
