import OpenAI from "openai";

// Singleton — one client for the lifetime of the process.
// Supports OpenAI, OpenRouter, Gemini, Groq via AI_BASE_URL + OPENAI_API_KEY.
const openrouter = new OpenAI({
  apiKey: process.env.AI_API_KEY || process.env.OPENAI_API_KEY,
  baseURL: process.env.AI_BASE_URL || "https://openrouter.ai/api/v1",
  defaultHeaders: {
    "HTTP-Referer": process.env.CLIENT_ORIGIN || "http://localhost:5173",
    "X-Title": "MidMind",
  },
});

function pickModel() {
  return process.env.AI_MODEL || process.env.OPENAI_MODEL || "llama-3.3-70b-versatile";
}

// ── System prompts — one per role, never mixed ────────────────────────────────

const TUTOR_PROMPT =
  "You are a Socratic tutor helping a student work through a problem step by step.\n" +
  "RULES — follow exactly:\n" +
  "1. Output ONLY the hint text. No preamble, no reasoning, no internal analysis.\n" +
  "2. Do NOT write things like 'We need to...', 'The student might...', or 'I should...'.\n" +
  "3. Give exactly ONE short, actionable hint (2-4 sentences max).\n" +
  "4. End with exactly one guiding question directed at the student.\n" +
  "5. Never reveal the final answer.\n" +
  "6. If the question is ambiguous or unclear, ask the student to clarify — do not speculate.";

const EVALUATOR_PROMPT =
  "You are an answer evaluator for a guided learning app. " +
  "Your only job is to assess whether a student's attempt is correct and provide brief feedback. " +
  "Always respond with valid JSON and nothing else — no preamble, no explanation outside the JSON.";

const SOLUTION_PROMPT =
  "You are an educator providing a clear final solution after a student has exhausted their attempts. " +
  "Always respond with valid JSON and nothing else — no preamble, no explanation outside the JSON.";

// ── Helpers ───────────────────────────────────────────────────────────────────

function isQuotaError(err) {
  const status = err?.status;
  const code = err?.code || err?.error?.code;
  return status === 429 && (code === "insufficient_quota" || code === "insufficient_quota_error");
}

// Extracts the first {...} block from a string.
// Guards against LLM responses that prefix JSON with explanation text.
function extractJSON(raw) {
  const match = raw.match(/\{[\s\S]*\}/);
  return match ? match[0] : null;
}

function safeParseJSON(raw) {
  const jsonStr = extractJSON(raw);
  if (!jsonStr) return null;
  try {
    return JSON.parse(jsonStr);
  } catch {
    return null;
  }
}

// ── Low-level callers — one per system role ───────────────────────────────────

function extractContent(resp) {
  return (resp?.choices?.[0]?.message?.content || "").trim();
}

// Some free models leak chain-of-thought reasoning into their output.
// Strip common thinking-aloud patterns so only the actual hint reaches the student.
function cleanHint(text) {
  if (!text) return text;

  // Remove <think>...</think> or <reasoning>...</reasoning> blocks (some models emit these)
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  text = text.replace(/<reasoning>[\s\S]*?<\/reasoning>/gi, "").trim();

  // If the model prefixed the hint with internal monologue lines starting with
  // "We need to", "I should", "The student", "Actually", "Hmm", "Let me", etc.,
  // strip those leading lines and keep only the first clean paragraph.
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const thinkingPrefixes = /^(we need to|we must|i should|i need to|the student|actually,|hmm,|let me|okay,|so,|wait,|alright,|first,? let)/i;

  const firstCleanLine = lines.findIndex((l) => !thinkingPrefixes.test(l));
  if (firstCleanLine > 0) {
    text = lines.slice(firstCleanLine).join(" ");
  }

  return text.trim();
}

async function callTutor(userContent) {
  const resp = await openrouter.chat.completions.create({
    model: pickModel(),
    messages: [
      { role: "system", content: TUTOR_PROMPT },
      { role: "user",   content: userContent },
    ],
    max_tokens: 350,
    temperature: 0.5,
  });
  return cleanHint(extractContent(resp));
}

async function callEvaluator(userContent) {
  const resp = await openrouter.chat.completions.create({
    model: pickModel(),
    messages: [
      { role: "system", content: EVALUATOR_PROMPT },
      { role: "user",   content: userContent },
    ],
    max_tokens: 300,
    temperature: 0.3,
  });
  return extractContent(resp);
}

async function callSolutionWriter(userContent) {
  const resp = await openrouter.chat.completions.create({
    model: pickModel(),
    messages: [
      { role: "system", content: SOLUTION_PROMPT },
      { role: "user",   content: userContent },
    ],
    max_tokens: 500,
    temperature: 0.4,
  });
  return extractContent(resp);
}

// ── Fallbacks ─────────────────────────────────────────────────────────────────

function fallbackFirstHint() {
  return "Start by identifying what the question is really asking. What is the goal, and what information do you already have?";
}

function fallbackNextHint() {
  return "Break the problem into smaller steps. What is the next small step you can take without solving everything at once?";
}

// ── Public API ────────────────────────────────────────────────────────────────

export async function generateFirstHint(question) {
  const userContent = [
    "A student has just submitted this question to start a learning session.",
    "Generate the first hint following your tutor role.",
    "",
    `Question: ${question}`,
  ].join("\n");

  // Let errors propagate — caller (route) decides how to respond
  const hintText = await callTutor(userContent);
  return hintText || fallbackFirstHint();
}

export async function generateNextHint({ question, previousHints, attempts, hintNumber }) {
  const previousHintsSummary = previousHints?.length
      ? `Previous hints given (${previousHints.length}):\n${previousHints
          .slice(-3)
          .map((h, i) => `  ${i + 1}. ${h}`)
          .join("\n")}`
      : "";

    const attemptsSummary = attempts?.length
      ? `Student attempts so far (${attempts.length}):\n${attempts
          .slice(-2)
          .map((a, i) => `  ${i + 1}. ${a.content}`)
          .join("\n")}`
      : "";

    const userContent = [
      `A student is on hint #${hintNumber}. Build on what they know so far.`,
      "",
      `Question: ${question}`,
      previousHintsSummary,
      attemptsSummary,
      "",
      "Generate the next hint. Do not repeat prior hints or reveal the answer.",
    ]
      .filter(Boolean)
      .join("\n");

  // Let errors propagate — caller (route) decides how to respond
  const hintText = await callTutor(userContent);
  return hintText || fallbackNextHint();
}

export async function evaluateAttempt({
  question,
  attempt,
  hints,
  previousAttempts,
  attemptNumber,
}) {
  try {
    const hintsSummary = hints?.length
      ? `Hints the student received:\n${hints.map((h, i) => `  ${i + 1}. ${h}`).join("\n")}`
      : "No hints given yet.";

    const priorAttemptsSummary = previousAttempts?.length
      ? `Prior attempts:\n${previousAttempts
          .slice(-3)
          .map((a, i) => `  ${i + 1}. "${a.content}" → ${a.feedback}`)
          .join("\n")}`
      : "";

    const userContent = [
      `Evaluate attempt #${attemptNumber} for the following question.`,
      "",
      `Question: ${question}`,
      "",
      hintsSummary,
      priorAttemptsSummary,
      "",
      `Student's current attempt: "${attempt}"`,
      "",
      "Respond ONLY with this JSON (no other text):",
      '{"feedback": "<2-3 sentence evaluation>", "isCorrect": <true|false>}',
      "",
      "Set isCorrect to true only if the attempt correctly and completely answers the question.",
    ]
      .filter(Boolean)
      .join("\n");

    const raw = await callEvaluator(userContent);
    const parsed = safeParseJSON(raw);

    if (parsed && typeof parsed.feedback === "string") {
      return {
        feedback: parsed.feedback,
        // Strict check: only true if the value is literally the boolean true.
        // Prevents Boolean("false") === true when LLM returns a string.
        isCorrect: parsed.isCorrect === true,
      };
    }

    // Model returned text instead of JSON — use it as feedback directly
    return {
      feedback: raw || "Keep refining your reasoning and make your steps clearer.",
      isCorrect: false,
    };
  } catch (err) {
    console.error("[ai] evaluateAttempt failed:", err?.status, err?.message);
    return {
      feedback: isQuotaError(err)
        ? "AI feedback is temporarily unavailable because the API quota is exceeded."
        : "We could not evaluate the attempt right now. Please try again.",
      isCorrect: false,
    };
  }
}

export async function generateFinalSolution({ question, hints, attempts, studentSolvedIt = false }) {
  try {
    const hintsSummary = hints?.length
      ? `Hints given:\n${hints.slice(-3).map((h, i) => `  ${i + 1}. ${h}`).join("\n")}`
      : "";

    const attemptsSummary = attempts?.length
      ? `Student attempts:\n${attempts
          .slice(-3)
          .map((a, i) => `  ${i + 1}. "${a.content}" → ${a.feedback}`)
          .join("\n")}`
      : "";

    const intro = studentSolvedIt
      ? "The student correctly answered the question. Confirm their answer and provide a clear educational explanation."
      : "The student has used all their guided attempts. Provide the complete final solution.";

    const userContent = [
      intro,
      "",
      `Question: ${question}`,
      "",
      hintsSummary,
      attemptsSummary,
      "",
      "Respond ONLY with this JSON (no other text):",
      '{"finalAnswer": "<the complete correct answer>", "explanation": "<clear educational explanation of why this is correct, 2-4 sentences>"}',
    ]
      .filter(Boolean)
      .join("\n");

    const raw = await callSolutionWriter(userContent);
    const parsed = safeParseJSON(raw);

    if (parsed && typeof parsed.finalAnswer === "string") {
      return {
        finalAnswer: parsed.finalAnswer,
        explanation: parsed.explanation || "Explanation unavailable.",
      };
    }

    // Fallback: model returned prose instead of JSON
    return {
      finalAnswer: raw.slice(0, 400) || "Complete solution unavailable.",
      explanation: "See the answer above.",
    };
  } catch (err) {
    console.error("[ai] generateFinalSolution failed:", err?.status, err?.message);
    return {
      finalAnswer: "Final answer could not be generated.",
      explanation: isQuotaError(err)
        ? "The OpenAI API quota is currently exceeded."
        : `Could not generate the final solution: ${err.message || "Unknown error"}.`,
    };
  }
}
