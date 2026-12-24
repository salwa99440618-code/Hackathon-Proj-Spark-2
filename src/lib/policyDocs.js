/**
 * Splits registration-guide.md into one record per article ("### المادة N: title").
 * Chapter headings ("## الفصل ...") are carried onto the articles beneath them.
 */
function parseGuide(markdown) {
  const lines = String(markdown).replace(/^﻿/, '').split(/\r?\n/);
  const articles = [];
  let chapter = null;
  let current = null;
  const flush = () => {
    if (current) {
      current.content_text = current.body.join('\n').trim();
      delete current.body;
      articles.push(current);
    }
    current = null;
  };
  for (const line of lines) {
    if (/^<!--.*-->$/.test(line.trim())) continue;
    const art = /^###\s*المادة\s+(\d+)\s*[:：]\s*(.+)$/.exec(line.trim());
    if (art) {
      flush();
      current = { article_number: Number(art[1]), chapter, title: art[2].trim(), body: [] };
      continue;
    }
    const ch = /^##\s+(.+)$/.exec(line.trim());
    if (ch && !line.startsWith('###')) {
      flush();
      chapter = ch[1].trim();
      continue;
    }
    if (current) current.body.push(line);
  }
  flush();
  return articles;
}

module.exports = { parseGuide };
