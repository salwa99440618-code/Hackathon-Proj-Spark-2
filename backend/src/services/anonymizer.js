/**
 * Article 20: name and university ID are withheld before the plan is processed automatically.
 * toAdvisorInput is the only path from a user + plan into the advisor/scheduler, and it refuses
 * to pass anything that still contains the student's identity.
 */
function toAdvisorInput(user, plan) {
  const input = {
    anonymized_id: user.anonymized_id,
    major: plan.major,
    entries: plan.entries.map(({ code, grade, credits, semester }) => ({ code, grade, credits, semester })),
  };
  assertNoPii(input, user);
  return input;
}

function assertNoPii(payload, user) {
  const text = JSON.stringify(payload).toLowerCase();
  const leaks = [user.full_name, user.email]
    .filter((v) => v && String(v).length >= 3)
    .filter((v) => text.includes(String(v).toLowerCase()));
  // Match the 7-digit ID only as a whole JSON value; it is a prefix of many 10-digit course codes.
  if (user.university_id && text.includes(`"${user.university_id}"`)) leaks.push('university_id');
  if (leaks.length) {
    const err = new Error('PII detected in advisor payload; refusing to process');
    err.status = 500;
    throw err;
  }
}

module.exports = { toAdvisorInput, assertNoPii };
