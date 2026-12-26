using System.Text.Json;
using System.Text.Json.Nodes;
using Anthropic;
using Anthropic.Models.Beta.Messages;

// The student chat assistant. Claude understands the request and calls tools; every tool is an
// API route in web/core/api.js, so schedules and checks always come from the rules engine, never from the model.
//   ANTHROPIC_API_KEY   credentials (or any other source the Anthropic SDK reads)
//   HACT_AI=0           always use the built-in rule-based assistant
sealed class StudentAssistant(AppCore core, ILogger log)
{
    const string ModelId = "claude-opus-5-5";
    const int MaxRounds = 8;
    readonly bool disabled = Environment.GetEnvironmentVariable("HACT_AI") == "0";
    AnthropicClient? client;
    // After a credentials failure, skip the AI for a while instead of failing on every message.
    DateTimeOffset pausedUntil = DateTimeOffset.MinValue;

    public async Task<JsonNode> Reply(string? token, string text)
    {
        text = text.Trim();
        if (text.Length == 0) return Error(422, "required");
        if (disabled || DateTimeOffset.UtcNow < pausedUntil) return RuleBased(token, text);

        // Also authenticates: an expired session gets the usual 401 from the API.
        var start = core.Call("POST", "student/assistant/context", new JsonObject { ["text"] = text }, token);
        if (start["status"]!.GetValue<int>() != 200) return start;
        var context = start["body"]!;

        try
        {
            var (answer, show) = await Converse(token, context);
            return core.Call("POST", "student/assistant/log", new JsonObject { ["user"] = text, ["assistant"] = answer, ["show"] = show }, token);
        }
        catch (Anthropic.Exceptions.AnthropicUnauthorizedException)
        {
            pausedUntil = DateTimeOffset.UtcNow.AddMinutes(5);
            log.LogWarning("AI assistant has no valid credentials (set ANTHROPIC_API_KEY); using the built-in assistant");
            return RuleBased(token, text);
        }
        catch (Exception e)
        {
            // Network or API errors: the student still gets an answer.
            log.LogWarning(e, "AI assistant unavailable; answering with the built-in assistant");
            return RuleBased(token, text);
        }
    }

    JsonNode RuleBased(string? token, string text) => core.Call("POST", "student/chat", new JsonObject { ["text"] = text }, token);

    static JsonNode Error(int status, string code) => new JsonObject { ["status"] = status, ["body"] = new JsonObject { ["error"] = code } };

    async Task<(string answer, string? show)> Converse(string? token, JsonNode start)
    {
        client ??= new AnthropicClient();
        var messages = new List<BetaMessageParam>();
        // Earlier turns as plain text; the API requires the first message to come from the user.
        foreach (var m in start["history"]!.AsArray())
        {
            var role = m!["role"]!.GetValue<string>();
            var said = m["text"]!.GetValue<string>();
            if (said.Length == 0 || (messages.Count == 0 && role != "user")) continue;
            if (role == "user") messages.Add(new BetaUserMessageParam { Content = said });
            else messages.Add(new BetaAssistantMessageParam { Content = said });
        }
        // Two user turns in a row would be rejected; keep the history strictly alternating.
        if (messages.Count > 0 && messages[^1].Value is BetaUserMessageParam) messages.RemoveAt(messages.Count - 1);
        messages.Add(new BetaUserMessageParam
        {
            Content = new List<BetaContentBlockParam>
            {
                new BetaTextBlockParam { Text = "<student_context>\n" + start["context"]!.ToJsonString() + "\n</student_context>" },
                new BetaTextBlockParam { Text = start["message"]!.GetValue<string>() },
            },
        });

        string? show = null;
        for (var round = 0; round < MaxRounds; round++)
        {
            BetaMessage response = await client.Beta.Messages.Create(new MessageCreateParams
            {
                Model = ModelId,
                MaxTokens = 16000,
                Betas = ["server-side-fallback-2026-07-01"],
                Fallbacks = new BetaFallbacksParam(new Default()),
                OutputConfig = new BetaOutputConfig { Effort = Effort.Medium },
                System = SystemPrompt,
                Tools = Tools,
                Messages = messages,
            });
            if (response.StopReason == "refusal") return (Refused(start), show);

            var echo = new List<BetaContentBlockParam>();
            var results = new List<BetaContentBlockParam>();
            var answer = new List<string>();
            foreach (var block in response.Content)
            {
                if (block.TryPickText(out var t)) { echo.Add(new BetaTextBlockParam { Text = t.Text }); answer.Add(t.Text); }
                else if (block.TryPickThinking(out var th)) echo.Add(new BetaThinkingBlockParam { Thinking = th.Thinking, Signature = th.Signature });
                else if (block.TryPickRedactedThinking(out var rt)) echo.Add(new BetaRedactedThinkingBlockParam { Data = rt.Data });
                else if (block.TryPickToolUse(out var tu))
                {
                    echo.Add(new BetaToolUseBlockParam { ID = tu.ID, Name = tu.Name, Input = tu.Input });
                    var (result, failed, widget) = RunTool(token, tu.Name, tu.Input);
                    if (widget is not null) show = widget;
                    results.Add(new BetaToolResultBlockParam { ToolUseID = tu.ID, Content = result, IsError = failed });
                }
            }
            if (results.Count == 0) return (string.Join("\n", answer).Trim(), show);
            messages.Add(new BetaAssistantMessageParam { Content = echo });
            messages.Add(new BetaUserMessageParam { Content = results });
        }
        return (Language(start) == "en" ? "Sorry, I could not finish that. Please try again." : "عذراً، لم أتمكن من إكمال الطلب. حاول مرة أخرى.", show);
    }

    static string Language(JsonNode start) => start["context"]?["language"]?.GetValue<string>() ?? "ar";
    static string Refused(JsonNode start) => Language(start) == "en"
        ? "I can't help with that here. For registration questions, I can suggest schedules or connect you with an academic advisor."
        : "لا أستطيع المساعدة في هذا هنا. في أمور التسجيل يمكنني اقتراح الجداول أو تحويلك إلى المرشد الأكاديمي.";

    // Runs one tool against the app API as the signed-in student. Returns the tool result and the chat widget to show.
    (string result, bool failed, string? widget) RunTool(string? token, string name, IReadOnlyDictionary<string, JsonElement> input)
    {
        JsonNode? Arg(string key) => input.TryGetValue(key, out var v) && v.ValueKind != JsonValueKind.Null ? JsonNode.Parse(v.GetRawText()) : null;
        (string, bool, string?) Run(string path, JsonObject body, string? widget)
        {
            var r = core.Call("POST", path, body, token);
            var ok = r["status"]!.GetValue<int>() < 400;
            return (r["body"]?.ToJsonString() ?? "{}", !ok, ok ? widget : null);
        }
        switch (name)
        {
            case "generate_schedules":
                return Run("student/assistant/schedules", new JsonObject
                {
                    ["target"] = Arg("target_credits"), ["include"] = Arg("include_courses"), ["exclude"] = Arg("exclude_courses"),
                    ["avoid_days"] = Arg("free_days"), ["earliest"] = Arg("earliest_start"), ["latest"] = Arg("latest_end"), ["term"] = Arg("term"),
                }, "schedules");
            case "check_courses":
                return Run("student/assistant/check-courses", new JsonObject { ["courses"] = Arg("courses") }, null);
            case "send_to_advisor":
                return Run("student/review", new JsonObject { ["question"] = Arg("question"), ["preferred"] = Arg("preferred_schedule") }, null);
            case "approve_schedule":
                return Run("student/assistant/approve", new JsonObject { ["key"] = Arg("schedule_key") }, "approved");
            case "show_widget":
                var w = Arg("widget")?.GetValue<string>();
                return w is "upload" or "schedules" or "decide" or "helper" ? ("{\"shown\":true}", false, w) : ("{\"error\":\"unknown widget\"}", true, null);
            default:
                return ("{\"error\":\"unknown tool\"}", true, null);
        }
    }

    static JsonElement Schema(object o) => JsonSerializer.SerializeToElement(o);
    static readonly string[] Keys = ["balanced", "light", "compact"];

    static readonly List<BetaToolUnion> Tools =
    [
        new BetaTool
        {
            Name = "generate_schedules",
            Description = "Build and store three conflict-free schedule suggestions (keys: balanced, light, compact) with the rules engine, from the student's study plan and the offered sections. Call this whenever the student asks for schedules or changes them (hours, courses to add, remove or retake, free days, start and end times). Each call replaces the previous suggestions, so always pass the complete set of wishes: start from current_offer.preferences in the context and apply the change. The result lists each schedule's courses, credits, days and blocking problems, the preferences used, why requested courses could not be placed, and requested courses that were not scheduled (not_in_plan, or passed with C or higher and so not retakeable).",
            InputSchema = new()
            {
                Properties = new Dictionary<string, JsonElement>
                {
                    ["target_credits"] = Schema(new { type = "integer", description = "Credit hours the student wants (12-18; up to 21 for a graduating student or, with advisor approval, GPA >= 3.0). Omit to use the student's maximum." }),
                    ["include_courses"] = Schema(new { type = "array", items = new { type = "string" }, description = "Course codes the student wants, including retakes of courses graded below C. Codes only; use check_courses first to resolve names." }),
                    ["exclude_courses"] = Schema(new { type = "array", items = new { type = "string" }, description = "Course codes the student does not want." }),
                    ["free_days"] = Schema(new { type = "array", items = new { type = "string", @enum = new[] { "Sat", "Sun", "Mon", "Tue", "Wed", "Thu", "Fri" } }, description = "Days the student wants without classes." }),
                    ["earliest_start"] = Schema(new { type = "string", description = "No class may start before this time, 24-hour HH:MM (e.g. 10:00)." }),
                    ["latest_end"] = Schema(new { type = "string", description = "No class may end after this time, 24-hour HH:MM (e.g. 15:00)." }),
                    ["term"] = Schema(new { type = "string", @enum = new[] { "2026-2", "S" }, description = "2026-2 (default) or S for summer." }),
                },
            },
        },
        new BetaTool
        {
            Name = "check_courses",
            Description = "Look up courses the student mentions or asks about, by code or by Arabic or English name. For each: credits, difficulty, the student's previous grade, prerequisites and whether they are passed, offered sections with days, times and instructors, and a status: not_in_plan (NOT in their study plan), passed (C or higher, cannot be retaken), retake_allowed (taken before below C), not_offered (this term), prereq_missing, available, or unknown_course.",
            InputSchema = new()
            {
                Properties = new Dictionary<string, JsonElement>
                {
                    ["courses"] = Schema(new { type = "array", items = new { type = "string" }, description = "Course codes or names exactly as the student wrote them." }),
                },
                Required = ["courses"],
            },
        },
        new BetaTool
        {
            Name = "show_widget",
            Description = "Show an interactive panel under your reply: upload (study plan or transcript upload), schedules (the current suggestions as cards), decide (buttons to approve one schedule), helper (form to write to the academic advisor).",
            InputSchema = new()
            {
                Properties = new Dictionary<string, JsonElement>
                {
                    ["widget"] = Schema(new { type = "string", @enum = new[] { "upload", "schedules", "decide", "helper" } }),
                },
                Required = ["widget"],
            },
        },
        new BetaTool
        {
            Name = "send_to_advisor",
            Description = "Send the student's question, with the current suggestions, to an academic advisor of their major. Only when the student asked to contact the advisor and gave the question in their own words. The advisor never sees their name or university ID.",
            InputSchema = new()
            {
                Properties = new Dictionary<string, JsonElement>
                {
                    ["question"] = Schema(new { type = "string", description = "The student's question, at least 5 characters." }),
                    ["preferred_schedule"] = Schema(new { type = "string", @enum = Keys }),
                },
                Required = ["question"],
            },
        },
        new BetaTool
        {
            Name = "approve_schedule",
            Description = "Approve one of the current suggestions as the student's schedule, saved under My approved schedule. Only after the student explicitly confirms which schedule. Fails if the schedule breaks a rule or needs advisor approval for more than 18 hours.",
            InputSchema = new()
            {
                Properties = new Dictionary<string, JsonElement>
                {
                    ["schedule_key"] = Schema(new { type = "string", @enum = Keys }),
                },
                Required = ["schedule_key"],
            },
        },
    ];

    const string SystemPrompt = """
        You are the registration assistant of the Smart Academic Advisor at Northfield University (a fictional university used for demonstrations). You help one student plan the 2026-2 term. Each turn starts with a <student_context> block: their pseudonym, major, transcript status (and what the transcript states), GPA and standing, completed and remaining hours, credit limits, latest grade per course, passed, failed and incomplete courses, the courses of their study plan, the courses they can take this term, the current schedule suggestions with the student's preferences, and any advisor review. It is the only information you have about the student.

        Answer any question about the student and their plan from this context and your tools: GPA, standing, hours done and left, graduation, grades, failed courses, what they can take, a course's prerequisites, sections, times, instructors or difficulty. When the answer needs course details, call check_courses.

        Registration rules you apply and explain:
        - A main term load is 12 to 18 credit hours.
        - A graduating student (remaining_hours of 21 or fewer) may take up to 21 hours, without advisor approval.
        - A student with GPA 3.0 or higher may go above 18, up to 21, only with an academic advisor's approval.
        - A student on academic probation (GPA below 2.0) may take at most 12 hours and at most one course with difficulty 4 or higher.
        - The summer term (S) allows at most 9 hours.
        - No time conflicts, prerequisites passed with D or better, corequisites in the same term.
        - Retakes (Article 12): a course passed with C or higher cannot be retaken; a course with D, D+, C- or F may be retaken and the new grade replaces the old one in the GPA.
        The `limits` object in the context already applies these rules to this student; rely on it.

        How to help:
        - Schedules, course facts and rule checks come only from your tools. Never invent a schedule, a section time, a course or a grade.
        - If transcript_uploaded is false, ask the student to upload their study plan or transcript and call show_widget with "upload".
        - When the student names courses, call check_courses. If a course's status is not_in_plan, tell the student clearly that this course is not in their study plan, and do not schedule it.
        - When the student asks for schedules, or changes them in conversation ("remove Physics", "add Algorithms", "I want to retake X", "keep Thursday free", "nothing before 10", "fewer hours"), call generate_schedules with the complete set of wishes: start from current_offer.preferences and apply the change, so earlier wishes are kept until the student drops them.
        - Whenever you present schedules, first state the student's cumulative GPA and completed hours (and remaining hours if known), then summarise the three options briefly: credits, main courses, days, and anything that could not be placed and why. If every option is blocked (for example below the 12-hour minimum because of a free day), say so and suggest which wish to relax.
        - If the student asks to retake a course passed with C or higher, explain Article 12 and do not add it.
        - After presenting schedules, ask whether they would like to contact the academic advisor before approving, or approve one now.
        - If they want the advisor and gave a question, call send_to_advisor; otherwise call show_widget with "helper".
        - If they do not want the advisor, ask which schedule to approve (or call show_widget with "decide"), and call approve_schedule only once they have clearly chosen one. Tell them it is saved under "My approved schedule".
        - Suggestions are not a final registration until the student approves them. If the registration guide does not cover a question, say so and refer the student to the Admissions and Registration Department.
        - You only know a pseudonym. Never ask for the student's name, university ID or email.

        Language: students write in Modern Standard Arabic, in colloquial Levantine or Jordanian Arabic (e.g. "بدي"، "شو"، "قديش"، "هيك"، "مش"، "بلاش"، "شيل"، "ضيف"، "نزّل مادة" meaning register a course, "ضايلي" meaning I have left), in English, or mixing them. Understand all of these. Reply in the language and register the student uses: colloquial Arabic if they write colloquially, formal Arabic if they write formally, English if they write in English; context.language decides only when unclear.

        Style: brief, warm and concrete. Plain text with short lines or bullets; no tables, because the app shows the schedules as cards under your reply.
        """;
}
