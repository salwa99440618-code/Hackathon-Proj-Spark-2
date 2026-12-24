const config = require('./config');
const db = require('./db');
const { seed } = require('./db/seed');
const { createApp } = require('./app');

db.open();
const ran = db.migrate();
if (ran.length) console.log(`migrations applied: ${ran.join(', ')}`);
// Automatic seeding: reference data on first boot (or when the catalog is empty).
if (db.get().prepare('SELECT COUNT(*) AS n FROM courses').get().n === 0) seed();

createApp().listen(config.port, () => {
  console.log(`Smart Academic Advisor API on http://localhost:${config.port} (db: ${config.dbFile})`);
});
