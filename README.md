# Smart Academic Advisor & Course Scheduler

Bilingual (AR/EN) registration advisor for Computer Science, Software Engineering and Cybersecurity, built on Northfield University's 2026 Registration Guide.

## Run

Requires the .NET 11 SDK. There is no frontend build step.

```
dotnet run --project server
```

Open http://localhost:5173. Data is stored in `server/data/hact.db` (SQLite); delete that file to start over.

| Variable | Effect |
|---|---|
| `HACT_DEMO=0` | Turns off the demo logins and on-screen verification codes. Set this before exposing the app to anyone: demo mode lets any visitor in as an admin. |
| `HACT_ADMIN_PASSWORD` | Creates the `admin` account, on first run only |
| `HACT_DB` | Path of the database file |

`HACT_DEMO` and `HACT_ADMIN_PASSWORD` affect the seed data, so set them before the first run.

## Layout

| Path | Contents |
|---|---|
| `web/core/engine.js` | Rules: GPA, limits, conflicts, eligibility, schedule generation |
| `web/core/api.js` | Every API route, permission check and privacy rule |
| `web/core/articles.js` | Guide articles quoted as citations |
| `web/js/` | Interface: one file per page, plus `i18n.js`, `client.js`, `upload.js`, `export.js` |
| `web/data/` | Source files used for the initial data |
| `server/Program.cs` | HTTP, cookies, password hashing, SQLite. Runs `web/core/api.js` |

The server and the offline fallback run the same `web/core` code, so they follow the same rules. The fallback starts only when the server is unreachable, keeps everything in memory, and says so on screen.

To use another backend, change `<meta name="api-base">` in `web/index.html` and implement the routes in `web/core/api.js`.

## Data gaps

- **Software Engineering and Cybersecurity** have offered sections but no plan, prerequisites or difficulty in the source files. Their plans are marked provisional and students are referred to Admissions & Registration.
- **Capacity and enrolment** are not in the timetable, so seats show as "Not published" until an admin enters or imports them.
- **Summer (`S`)** has no sections yet.
- **English course names** are translations; the source files are Arabic only.

## Not connected

- **Email:** verification codes and helper decisions are not sent. Codes appear on screen in demo mode, and helper messages are stored in the `outbox` collection.
- **Language model:** suggestions come from the rules engine, not an LLM.
