const express = require('express');
const db = require('./db');
const { HttpError } = require('./lib/errors');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));
  app.use(express.text({ type: ['text/csv', 'text/plain'], limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    const courses = db.get().prepare('SELECT COUNT(*) AS n FROM courses').get().n;
    res.json({ status: 'ok', courses });
  });

  app.get('/api/policies', (_req, res) => {
    res.json({ policies: db.get().prepare('SELECT * FROM policy_documents ORDER BY article_number').all() });
  });

  app.use('/api/auth', require('./routes/auth'));
  app.use('/api/admin', require('./routes/admin'));
  app.use('/api/student', require('./routes/student'));
  app.use('/api/helper', require('./routes/helper'));

  app.use((req, _res, next) => next(new HttpError(404, 'NOT_FOUND', `No route ${req.method} ${req.path}`)));

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: { code: 'BAD_JSON', message: 'Malformed JSON body' } });
    }
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    }
    if (err.code === 'ERR_SQLITE_ERROR' && /constraint/i.test(err.message)) {
      return res.status(409).json({ error: { code: 'CONSTRAINT', message: err.message } });
    }
    if (err.status && err.status < 500) {
      return res.status(err.status).json({ error: { code: 'ERROR', message: err.message } });
    }
    console.error(err);
    return res.status(500).json({ error: { code: 'INTERNAL', message: 'Internal server error' } });
  });

  return app;
}

module.exports = { createApp };
