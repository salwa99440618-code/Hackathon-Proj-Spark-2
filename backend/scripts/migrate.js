const db = require('../src/db');

db.open();
const ran = db.migrate();
console.log(ran.length ? `applied: ${ran.join(', ')}` : 'schema up to date');
db.close();
