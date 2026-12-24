// Usage: node scripts/seed.js [--reset]   (--reset deletes the SQLite file first)
const fs = require('node:fs');
const config = require('../src/config');
const db = require('../src/db');
const { seed } = require('../src/db/seed');

if (process.argv.includes('--reset')) {
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${config.dbFile}${suffix}`, { force: true });
  console.log(`removed ${config.dbFile}`);
}
db.open();
const ran = db.migrate();
if (ran.length) console.log(`migrations applied: ${ran.join(', ')}`);
seed();
db.close();
