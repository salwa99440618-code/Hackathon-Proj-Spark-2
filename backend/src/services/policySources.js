const db = require('../db');

/** Citation for a registration-guide.md article, used as `source` on every rule result. */
function cite(articleNumber) {
  const row = db.get()
    .prepare(`SELECT source_file, version, effective_semester, article_number, title, content_text
              FROM policy_documents WHERE article_number = ? ORDER BY version DESC LIMIT 1`)
    .get(articleNumber);
  if (!row) {
    return { source_file: 'registration-guide.md', version: '2026', article_number: articleNumber, excerpt: null };
  }
  return {
    source_file: row.source_file,
    version: row.version,
    effective_semester: row.effective_semester,
    article_number: row.article_number,
    title: row.title,
    excerpt: row.content_text,
  };
}

module.exports = { cite };
