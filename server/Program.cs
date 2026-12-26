using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Jint;
using Jint.Native;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.FileProviders;

// Serves the frontend and runs web/core/api.js against SQLite.
//   HACT_DEMO=0             turns off demo logins and on-screen verification codes
//   HACT_ADMIN_PASSWORD=…   creates the "admin" account on first run
//   HACT_DB=path            database file (default: server/data/hact.db)
var builder = WebApplication.CreateBuilder(args);
if (builder.Configuration["urls"] is null) builder.WebHost.UseUrls("http://localhost:5173");
builder.WebHost.ConfigureKestrel(k => k.Limits.MaxRequestBodySize = 4 * 1024 * 1024);
var app = builder.Build();

var web = Path.GetFullPath(Path.Combine(app.Environment.ContentRootPath, "..", "web"));
var dbPath = Environment.GetEnvironmentVariable("HACT_DB") ?? Path.Combine(app.Environment.ContentRootPath, "data", "hact.db");
var core = new AppCore(web, dbPath, Environment.GetEnvironmentVariable("HACT_DEMO") != "0", Environment.GetEnvironmentVariable("HACT_ADMIN_PASSWORD"));

app.Use(async (ctx, next) =>
{
    var h = ctx.Response.Headers;
    h["X-Content-Type-Options"] = "nosniff";
    h["Referrer-Policy"] = "same-origin";
    h["Content-Security-Policy"] = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' data: blob:; frame-ancestors 'none'";
    await next();
});

// Student chat: answered by Claude when credentials are configured, otherwise by the built-in rule-based assistant.
var assistant = new StudentAssistant(core, app.Logger);
app.MapPost("/api/student/chat", async (HttpContext ctx) =>
{
    if (!ctx.Request.HasJsonContentType()) return Results.Json(new { error = "json_required" }, statusCode: 415);
    JsonNode? body;
    try { body = await JsonNode.ParseAsync(ctx.Request.Body); }
    catch (JsonException) { return Results.Json(new { error = "invalid" }, statusCode: 400); }
    var reply = await assistant.Reply(ctx.Request.Cookies["hact_session"], body?["text"]?.GetValue<string>() ?? "");
    ctx.Response.Headers.CacheControl = "no-store";
    return Results.Content(reply["body"]?.ToJsonString() ?? "null", "application/json", Encoding.UTF8, reply["status"]!.GetValue<int>());
});

app.Map("/api/{**path}", async (HttpContext ctx, string path) =>
{
    JsonNode? body = null;
    if (ctx.Request.ContentLength > 0 || ctx.Request.Headers.TransferEncoding.Count > 0)
    {
        // Requiring JSON also stops cross-site form posts.
        if (!ctx.Request.HasJsonContentType()) return Results.Json(new { error = "json_required" }, statusCode: 415);
        try { body = await JsonNode.ParseAsync(ctx.Request.Body); }
        catch (JsonException) { return Results.Json(new { error = "invalid" }, statusCode: 400); }
    }
    var request = new JsonObject { ["method"] = ctx.Request.Method, ["path"] = path, ["body"] = body, ["token"] = ctx.Request.Cookies["hact_session"] };
    JsonNode reply;
    try { reply = core.Handle(request.ToJsonString()); }
    catch (Exception e)
    {
        app.Logger.LogError(e, "API failure on {Method} {Path}", ctx.Request.Method, path);
        return Results.Json(new { error = "server" }, statusCode: 500);
    }
    if (reply["token"] is JsonNode t)
    {
        var token = t.GetValue<string>();
        if (token == "") ctx.Response.Cookies.Delete("hact_session");
        else ctx.Response.Cookies.Append("hact_session", token, new CookieOptions { HttpOnly = true, SameSite = SameSiteMode.Strict, Secure = ctx.Request.IsHttps, MaxAge = TimeSpan.FromDays(7), Path = "/" });
    }
    ctx.Response.Headers.CacheControl = "no-store";
    return Results.Content(reply["body"]?.ToJsonString() ?? "null", "application/json", Encoding.UTF8, reply["status"]!.GetValue<int>());
});

var types = new FileExtensionContentTypeProvider();
types.Mappings[".mjs"] = "text/javascript";
types.Mappings[".md"] = "text/plain; charset=utf-8";
types.Mappings[".csv"] = "text/csv; charset=utf-8";
var files = new StaticFileOptions { FileProvider = new PhysicalFileProvider(web), ContentTypeProvider = types, OnPrepareResponse = c => c.Context.Response.Headers.CacheControl = "no-cache" };
app.UseStaticFiles(files);
app.MapFallbackToFile("index.html", files);
app.Run();

sealed class AppCore
{
    readonly Lock gate = new();
    readonly string web, connection;
    readonly bool demo;
    readonly string? adminPassword;
    Func<string, string> handle;

    public AppCore(string web, string dbPath, bool demo, string? adminPassword)
    {
        (this.web, this.demo, this.adminPassword) = (web, demo, adminPassword);
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(dbPath))!);
        connection = new SqliteConnectionStringBuilder { DataSource = dbPath }.ToString();
        using var db = Open();
        using var cmd = db.CreateCommand();
        cmd.CommandText = "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS records (collection TEXT NOT NULL, id TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY (collection, id)) WITHOUT ROWID;";
        cmd.ExecuteNonQuery();
        handle = Start();
    }

    public JsonNode Call(string method, string path, JsonNode? body, string? token) =>
        Handle(new JsonObject { ["method"] = method, ["path"] = path, ["body"] = body, ["token"] = token }.ToJsonString());

    public JsonNode Handle(string request)
    {
        lock (gate)
        {
            try
            {
                var reply = JsonNode.Parse(handle(request))!;
                // Committed before the response goes out: a success the user sees is always on disk.
                Save(reply["writes"]!.AsArray());
                return reply;
            }
            catch
            {
                handle = Start(); // Memory may be ahead of the database; rebuild it from disk.
                throw;
            }
        }
    }

    SqliteConnection Open() { var c = new SqliteConnection(connection); c.Open(); return c; }

    void Save(JsonArray writes)
    {
        if (writes.Count == 0) return;
        using var db = Open();
        using var tx = db.BeginTransaction();
        foreach (var w in writes)
        {
            using var cmd = db.CreateCommand();
            cmd.Transaction = tx;
            cmd.Parameters.AddWithValue("$c", w!["c"]!.GetValue<string>());
            cmd.Parameters.AddWithValue("$id", w["id"]!.GetValue<string>());
            if (w["json"] is JsonNode json)
            {
                cmd.CommandText = "INSERT INTO records VALUES ($c, $id, $j) ON CONFLICT DO UPDATE SET json = excluded.json";
                cmd.Parameters.AddWithValue("$j", json.GetValue<string>());
            }
            else cmd.CommandText = "DELETE FROM records WHERE collection = $c AND id = $id";
            cmd.ExecuteNonQuery();
        }
        tx.Commit();
    }

    Func<string, string> Start()
    {
        var stored = new JsonArray();
        using (var db = Open())
        using (var cmd = db.CreateCommand())
        {
            cmd.CommandText = "SELECT collection, id, json FROM records";
            using var r = cmd.ExecuteReader();
            while (r.Read()) stored.Add((JsonNode)new JsonObject { ["c"] = r.GetString(0), ["id"] = r.GetString(1), ["json"] = r.GetString(2) });
        }
        var engine = new Engine(o => o.EnableModules(Path.Combine(web, "core")).TimeoutInterval(TimeSpan.FromSeconds(30)));
        engine.SetValue("__now", () => (double)DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        engine.SetValue("__token", () => Convert.ToHexString(RandomNumberGenerator.GetBytes(24)).ToLowerInvariant());
        engine.SetValue("__sha", (string s) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(s))).ToLowerInvariant());
        engine.SetValue("__randomInt", (double max) => (double)RandomNumberGenerator.GetInt32((int)max));
        engine.SetValue("__hash", (string p) => HashPassword(p));
        engine.SetValue("__verify", (string p, string h) => VerifyPassword(p, h));
        engine.SetValue("__createApp", engine.Modules.Import("./api.js").Get("createApp"));
        var boot = new JsonObject
        {
            ["stored"] = stored, ["demo"] = demo, ["adminPassword"] = adminPassword,
            ["catalogCsv"] = File.ReadAllText(Path.Combine(web, "data", "catalog.csv")),
            ["timetableCsv"] = File.ReadAllText(Path.Combine(web, "data", "timetable_2026-2.csv")),
        };
        engine.SetValue("__boot", boot.ToJsonString());
        engine.Execute("""
            const boot = JSON.parse(__boot);
            const app = __createApp({ now: __now, token: __token, sha: __sha, randomInt: __randomInt, hash: __hash, verify: __verify, demo: boot.demo, adminPassword: boot.adminPassword }, boot);
            const handleJson = (r) => JSON.stringify(app.handle(JSON.parse(r)));
            """);
        Save(JsonNode.Parse(engine.Evaluate("JSON.stringify(app.seedWrites)").AsString())!.AsArray());
        var fn = engine.Evaluate("handleJson");
        return request => engine.Invoke(fn, request).AsString();
    }

    const int Iterations = 210_000;
    static string HashPassword(string p)
    {
        var salt = RandomNumberGenerator.GetBytes(16);
        return $"{Iterations}.{Convert.ToBase64String(salt)}.{Convert.ToBase64String(Rfc2898DeriveBytes.Pbkdf2(p, salt, Iterations, HashAlgorithmName.SHA512, 32))}";
    }
    static bool VerifyPassword(string p, string stored)
    {
        var x = stored.Split('.');
        var want = Convert.FromBase64String(x[2]);
        return CryptographicOperations.FixedTimeEquals(want, Rfc2898DeriveBytes.Pbkdf2(p, Convert.FromBase64String(x[1]), int.Parse(x[0]), HashAlgorithmName.SHA512, 32));
    }
}
