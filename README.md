# Smart Academic Advisor & Course Scheduler

Bilingual (AR/EN) registration advisor for Computer Science, Software Engineering, Cybersecurity, Computer Information Systems, Business Information Technology, and Data Science & AI, built on Northfield University's 2026 Registration Guide.

## Run

Requires the .NET 11 SDK. There is no frontend build step.

```
dotnet run --project server
```

Open http://localhost:5173. Data is stored in `server/data/hact.db` (SQLite); delete that file to start over.

| Variable | Effect |
|---|---|
| `HACT_DEMO=0` | Turns off the demo logins and on-screen verification codes. Set this before exposing the app to anyone: demo mode lets any visitor in as an admin. |
| `HACT_ADMIN_PASSWORD` | Password for the built-in admin account (default `AD2006`), used only when that account is first created |
| `HACT_DB` | Path of the database file |
| `ANTHROPIC_API_KEY` | Turns on the AI student assistant (Claude). Without it, the built-in rule-based assistant answers |
| `HACT_AI=0` | Always use the built-in assistant, even when a key is set |

`HACT_DEMO` and `HACT_ADMIN_PASSWORD` affect the seed data, so set them before the first run.

**Admin login:** choose the Admin tab and sign in with `Admin@gmail.com` and password `AD2006`. The account is created on startup if it is missing, including in existing databases. This password is weak and is public in this repository, so change it (set `HACT_ADMIN_PASSWORD` before the account is first created) before the app is reachable by anyone else.

**Passwords** for new student and helper accounts need at least 8 characters, including a letter, a digit and a symbol such as `! @ # $`.

## Student assistant

After logging in, students land on the assistant (`/assistant`). It reads the uploaded study plan or transcript, suggests three schedules, tells the student when a course they ask for is not in their study plan, and then either sends their question to an academic advisor or approves a schedule, which is saved under **My approved schedule** (`/my-schedule`).

- **With `ANTHROPIC_API_KEY` set**, `server/StudentAssistant.cs` sends the conversation to Claude (`claude-opus-5-5`), with the server-side refusal fallback enabled. Claude only talks and calls tools; every schedule and rule check comes from `web/core/engine.js`. It receives the student's pseudonym and academic data only, never their name, university ID or email, and messages are redacted first. Each message costs API usage.
- **Without a key**, or if the AI call fails, the built-in assistant in `web/core/api.js` answers with keyword rules in Arabic or English. It runs the same actions and works offline.

Credit limits: 12 to 18 hours in a main term. A student expected to graduate this term (21 or fewer hours left) may take up to 21 without approval. A student with GPA 3.0 or higher may go up to 21 with an advisor's approval. Probation stays at 12. Remaining hours use the higher of the hours computed from the catalog and the hours stated on the transcript, because the catalog lists only 105 of the CS plan's 132 hours.

## Layout

| Path | Contents |
|---|---|
| `web/core/engine.js` | Rules: GPA, limits, conflicts, eligibility, schedule generation |
| `web/core/api.js` | Every API route, permission check and privacy rule |
| `web/core/articles.js` | Guide articles quoted as citations |
| `web/js/` | Interface: one file per page, plus `i18n.js`, `client.js`, `upload.js`, `export.js` |
| `web/data/` | Source files used for the initial data |
| `server/Program.cs` | HTTP, cookies, password hashing, SQLite. Runs `web/core/api.js` |
| `server/StudentAssistant.cs` | The AI student assistant: Claude conversation and its tools |
| `web/js/assistant.js` | Student assistant chat and My approved schedule pages |

The server and the offline fallback run the same `web/core` code, so they follow the same rules. The fallback starts only when the server is unreachable, keeps everything in memory, and says so on screen.

To use another backend, change `<meta name="api-base">` in `web/index.html` and implement the routes in `web/core/api.js`.

## Data gaps

- **Software Engineering and Cybersecurity** have offered sections but no plan, prerequisites or difficulty in the source files. Their plans are marked provisional and students are referred to Admissions & Registration.
- **Computer Information Systems, Business Information Technology, and Data Science & AI** have no published plans either. Their provisional plans start from the offered courses of the closest department in the timetable: Computer Information Systems uses its own department, Business IT uses the Information Technology department, and Data Science & AI uses the Computer Science department. Admins can correct them in the Curriculum tab.
- **Capacity and enrolment** are not in the timetable, so seats show as "Not published" until an admin enters or imports them.
- **Summer (`S`)** has no sections yet.
- **English course names** are translations; the source files are Arabic only.

## Not connected

- **Email:** verification codes and helper decisions are not sent. Codes appear on screen in demo mode, and helper messages are stored in the `outbox` collection.
- **Language model:** schedules always come from the rules engine. The student assistant uses Claude only when `ANTHROPIC_API_KEY` is set.
