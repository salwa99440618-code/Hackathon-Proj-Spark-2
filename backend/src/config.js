const path = require('node:path');

const root = path.resolve(__dirname, '..');

module.exports = {
  root,
  port: Number(process.env.PORT || 4000),
  dbFile: process.env.DB_FILE || path.join(root, 'advisor.db'),
  dataDir: path.join(root, 'data'),
  jwtSecret: process.env.JWT_SECRET || 'dev-only-change-me',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '8h',
  otpTtlMinutes: Number(process.env.OTP_TTL_MINUTES || 10),
  // Dev convenience: echo the OTP in the signup response so the flow can be tested without SMTP.
  exposeOtp: process.env.EXPOSE_OTP ? process.env.EXPOSE_OTP === '1' : process.env.NODE_ENV !== 'production',
  currentSemester: process.env.CURRENT_SEMESTER || '2026-2',
  // First teaching day (a Sunday) of the current semester; used for .ics export. 16 weeks per Article 2.
  semesterStartDate: process.env.SEMESTER_START_DATE || '2027-02-07',
  semesterWeeks: 16,
  seedAdmin: {
    email: process.env.ADMIN_EMAIL || 'admin@northfield.edu',
    password: process.env.ADMIN_PASSWORD || 'Admin@2026',
  },
};
