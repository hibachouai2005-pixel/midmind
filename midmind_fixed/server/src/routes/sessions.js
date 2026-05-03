import { Router } from "express";
import { sessionDb } from "../data/db.js";
import {
  generateFirstHint,
  generateNextHint,
  evaluateAttempt,
  generateFinalSolution
} from "../services/ai.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();
const MAX_GUIDED_INTERACTIONS = Number(process.env.MAX_GUIDED_INTERACTIONS) || 5;

const GIVE_UP_PATTERNS = [
  /^i(\s+don'?t|\s+do\s+not)\s+know/i,
  /^(idk|idek|idc)\b/i,
  /^i\s+(have\s+)?no\s+(idea|clue)/i,
  /^(i\s+)?(give\s+up|giving\s+up)/i,
  /^(show\s+me|just\s+tell\s+me|tell\s+me)\b/i,
  /^i('m|\s+am)\s+(stuck|lost|confused|clueless)/i,
  /^(no\s+idea|not\s+sure(\s+at\s+all)?|completely\s+lost)/i,
  /^i\s+can'?t\s+(figure|solve|do|understand)/i,
];

// Single filler words / greetings / random keywords that signal no real attempt
const BYPASS_WORDS = new Set([
  "yes","no","ok","okay","sure","fine","maybe","whatever","nothing","none",
  "idk","lol","wtf","omg","hmm","hm","uh","um","ah","oh","eh","wow","huh","meh",
  "yep","nope","nah","yup","welp","dunno","dunno","test","hello","hi","hey","bye",
  "asdf","qwerty","abc","xyz","123","foo","bar","baz","blah","random","answer",
  "solution","help","please","thanks","thank","no idea","don't know","dont know",
]);

// All characters belong to the same QWERTY keyboard row
const KEYBOARD_ROWS = [
  new Set("qwertyuiop"),
  new Set("asdfghjkl"),
  new Set("zxcvbnm"),
];

function isGibberish(text) {
  // Strip non-letters and check vowel ratio — real English text has at least ~15% vowels
  // We count 'y' as a vowel to avoid false-positives on words like "gym", "rhythm"
  const letters = text.replace(/[^a-z]/gi, "");
  if (letters.length < 5) return false;
  const vowels = (letters.match(/[aeiouy]/gi) || []).length;
  return vowels / letters.length < 0.12;
}

function isBypassAttempt(text) {
  const t = text.trim().toLowerCase();

  // Too short to be a real attempt
  if (t.replace(/\s+/g, "").length < 5) return true;

  // Single filler word (with optional punctuation)
  const bare = t.replace(/[^a-z0-9\s]/g, "").trim();
  if (BYPASS_WORDS.has(bare)) return true;

  // Repeated character spam: "aaaaaaa", "...", "!!!!!"
  if (/^(.)\1{3,}$/.test(t)) return true;

  // All characters are from the same QWERTY keyboard row (e.g. "asdfghjkl", "qwertyuiop")
  const noSpaces = t.replace(/\s/g, "");
  if (noSpaces.length >= 5 && KEYBOARD_ROWS.some((row) => [...noSpaces].every((c) => row.has(c)))) return true;

  // Low vowel ratio — gibberish / consonant-only strings
  if (isGibberish(t)) return true;

  // Only symbols / digits with no real words
  if (/^[^a-z]+$/i.test(t)) return true;

  return false;
}

function isGivingUp(text) {
  return GIVE_UP_PATTERNS.some((re) => re.test(text.trim()));
}

function now() {
  return new Date().toISOString();
}

function canAccess(req, session) {
  return req.user.role === "admin" || session.userId === req.user.id;
}

// ── List sessions ─────────────────────────────────────────────────────────────

router.get("/sessions", requireAuth, (req, res) => {
  const sessions = req.user.role === "admin"
    ? sessionDb.findAll()
    : sessionDb.findByUserId(req.user.id);
  res.json(sessions);
});

// ── Stats ─────────────────────────────────────────────────────────────────────

router.get("/sessions/stats", requireAuth, (req, res) => {
  const row = req.user.role === "admin"
    ? sessionDb.stats()
    : sessionDb.stats(req.user.id);

  const total    = row.total    || 0;
  const revealed = row.revealed || 0;

  res.json({
    totalSessions:       total,
    revealedSessions:    revealed,
    averageHintsUsed:    Math.round((row.avg_hints    || 0) * 10) / 10,
    averageAttemptsUsed: Math.round((row.avg_attempts || 0) * 10) / 10,
    completionRate:      total ? Math.round((revealed / total) * 10000) / 100 : 0,
  });
});

// ── Create session ────────────────────────────────────────────────────────────

router.post("/sessions", requireAuth, async (req, res) => {
  const question = String(req.body?.question || "").trim();

  if (!question)               return res.status(400).send("Question is required");
  if (question.length < 15)    return res.status(400).send("Please describe your question in more detail (at least 15 characters).");
  if (question.length > 2000)  return res.status(400).send("Question must be 2000 characters or fewer");

  let firstHint;
  try {
    firstHint = await generateFirstHint(question);
  } catch (err) {
    console.error("[sessions] generateFirstHint error:", err?.status, err?.message);
    return res.status(502).send(
      err?.status === 429
        ? "AI quota exceeded. Please try again later."
        : "AI service is temporarily unavailable. Please try again."
    );
  }

  const createdAt = now();
  const session = sessionDb.create({
    userId: req.user.id,
    question,
    currentStep:      3,
    hintCount:        1,
    attemptCount:     0,
    realAttemptCount: 0,
    createdAt,
  });

  sessionDb.addHint({ sessionId: session.id, content: firstHint, hintNumber: 1, createdAt });

  return res.status(201).json(sessionDb.findById(session.id));
});

// ── Get session ───────────────────────────────────────────────────────────────

router.get("/sessions/:id", requireAuth, (req, res) => {
  const session = sessionDb.findById(Number(req.params.id));
  if (!session)               return res.status(404).send("Session not found");
  if (!canAccess(req, session)) return res.status(403).send("Forbidden");
  return res.json(session);
});

// ── Submit attempt ────────────────────────────────────────────────────────────

router.post("/sessions/:id/attempt", requireAuth, async (req, res) => {
  const id          = Number(req.params.id);
  const attemptText = String(req.body?.attempt || "").trim();
  const session     = sessionDb.findById(id);

  if (!session)                 return res.status(404).send("Session not found");
  if (!canAccess(req, session)) return res.status(403).send("Forbidden");
  if (!attemptText)             return res.status(400).send("Attempt is required");
  if (attemptText.length > 1000) return res.status(400).send("Attempt must be 1000 characters or fewer");
  if (session.isRevealed)        return res.json(session);
  if (session.currentStep !== 3) return res.status(400).send("Get your next hint before submitting another attempt");

  // ── Bypass / gibberish detection ─────────────────────────────────────────────
  if (isBypassAttempt(attemptText)) {
    const newAttemptCount = session.attemptCount + 1;
    const feedback =
      "That doesn't look like a real attempt. Try to engage with the question — " +
      "even a rough or uncertain answer is fine. Re-read the hint and write what you think, " +
      "even if you're not sure. What does the hint suggest to you?";

    sessionDb.addAttempt({
      sessionId: id, content: attemptText, feedback,
      attemptNumber: newAttemptCount, isCorrect: false, isGaveUp: true, createdAt: now(),
    });
    sessionDb.update(id, { attemptCount: newAttemptCount, currentStep: 4 });
    return res.json(sessionDb.findById(id));
  }

  // ── Give-up phrase: encourage, don't count toward real-attempt budget ────────
  if (isGivingUp(attemptText)) {
    const priorGiveUps = session.attempts.filter((a) => a.isGaveUp).length;
    const encouragements = [
      "It's okay to feel unsure — that's part of learning! Look at the hint again and take your best guess. Even a wrong attempt helps you understand more than skipping.",
      "Give it a shot! You don't need to be certain. Based on the hint, what do you think the answer could be? There's no penalty for being wrong.",
      "You've said you don't know a couple of times now — let's push through it. Re-read the hint carefully and write anything that comes to mind. If you're really stuck, use the 'Show answer' button below.",
    ];
    const feedback       = encouragements[Math.min(priorGiveUps, encouragements.length - 1)];
    const newAttemptCount = session.attemptCount + 1;

    sessionDb.addAttempt({
      sessionId: id, content: attemptText, feedback,
      attemptNumber: newAttemptCount, isCorrect: false, isGaveUp: true, createdAt: now(),
    });

    const updates = { attemptCount: newAttemptCount, currentStep: 4 };

    if (session.realAttemptCount >= MAX_GUIDED_INTERACTIONS) {
      try {
        const { finalAnswer, explanation } = await generateFinalSolution({
          question: session.question,
          hints:    session.hints.map((h) => h.content),
          attempts: session.attempts.map((a) => ({ content: a.content, feedback: a.feedback })),
        });
        Object.assign(updates, { isRevealed: true, finalAnswer, explanation });
      } catch (err) {
        console.error("[sessions] generateFinalSolution (give-up exhausted) error:", err?.status, err?.message);
        Object.assign(updates, { isRevealed: true, finalAnswer: "Solution could not be generated.", explanation: "AI service is temporarily unavailable." });
      }
    }

    sessionDb.update(id, updates);
    return res.json(sessionDb.findById(id));
  }

  // ── Real attempt ──────────────────────────────────────────────────────────────
  const attemptNumber = session.attemptCount + 1;

  let feedback, isCorrect;
  try {
    ({ feedback, isCorrect } = await evaluateAttempt({
      question:        session.question,
      attempt:         attemptText,
      hints:           session.hints.map((h) => h.content),
      previousAttempts: session.attempts.map((a) => ({ content: a.content, feedback: a.feedback })),
      attemptNumber,
    }));
  } catch (err) {
    console.error("[sessions] evaluateAttempt error:", err?.status, err?.message);
    return res.status(502).send(
      err?.status === 429
        ? "AI quota exceeded. Please try again later."
        : "AI service is temporarily unavailable. Please try again."
    );
  }

  sessionDb.addAttempt({
    sessionId: id, content: attemptText, feedback,
    attemptNumber, isCorrect, isGaveUp: false, createdAt: now(),
  });

  const newRealAttemptCount = session.realAttemptCount + 1;
  const shouldReveal        = newRealAttemptCount >= MAX_GUIDED_INTERACTIONS || isCorrect;
  const updates = { attemptCount: attemptNumber, realAttemptCount: newRealAttemptCount, currentStep: 4 };

  if (shouldReveal) {
    try {
      const { finalAnswer, explanation } = await generateFinalSolution({
        question: session.question,
        hints:    session.hints.map((h) => h.content),
        attempts: [...session.attempts, { content: attemptText, feedback }].map((a) => ({ content: a.content, feedback: a.feedback })),
        studentSolvedIt: isCorrect,
      });
      Object.assign(updates, { isRevealed: true, finalAnswer, explanation });
    } catch (err) {
      console.error("[sessions] generateFinalSolution error:", err?.status, err?.message);
      Object.assign(updates, {
        isRevealed:  true,
        finalAnswer: isCorrect ? attemptText : "Solution could not be generated.",
        explanation: feedback || "AI service is temporarily unavailable.",
      });
    }
  }

  sessionDb.update(id, updates);
  return res.json(sessionDb.findById(id));
});

// ── Request hint ──────────────────────────────────────────────────────────────

router.post("/sessions/:id/hint", requireAuth, async (req, res) => {
  const id      = Number(req.params.id);
  const session = sessionDb.findById(id);

  if (!session)                 return res.status(404).send("Session not found");
  if (!canAccess(req, session)) return res.status(403).send("Forbidden");
  if (session.isRevealed)       return res.json(session);

  if (session.currentStep !== 4) {
    return res.status(400).send("Submit an attempt before requesting another hint");
  }

  if (session.hintCount >= MAX_GUIDED_INTERACTIONS) {
    try {
      const { finalAnswer, explanation } = await generateFinalSolution({
        question: session.question,
        hints:    session.hints.map((h) => h.content),
        attempts: session.attempts.map((a) => ({ content: a.content, feedback: a.feedback })),
      });
      sessionDb.update(id, { isRevealed: true, currentStep: 5, finalAnswer, explanation });
    } catch (err) {
      console.error("[sessions] generateFinalSolution (hint limit) error:", err?.status, err?.message);
      return res.status(502).send(
        err?.status === 429
          ? "AI quota exceeded. Please try again later."
          : "AI service is temporarily unavailable. Please try again."
      );
    }
    return res.json(sessionDb.findById(id));
  }

  const newHintNumber = session.hintCount + 1;

  let nextHint;
  try {
    nextHint = await generateNextHint({
      question:      session.question,
      previousHints: session.hints.map((h) => h.content),
      attempts:      session.attempts.map((a) => ({ content: a.content, feedback: a.feedback })),
      hintNumber:    newHintNumber,
    });
  } catch (err) {
    console.error("[sessions] generateNextHint error:", err?.status, err?.message);
    return res.status(502).send(
      err?.status === 429
        ? "AI quota exceeded. Please try again later."
        : "AI service is temporarily unavailable. Please try again."
    );
  }

  sessionDb.addHint({ sessionId: id, content: nextHint, hintNumber: newHintNumber, createdAt: now() });
  sessionDb.update(id, { hintCount: newHintNumber, currentStep: 3 });

  return res.json(sessionDb.findById(id));
});

// ── Explicit give-up ──────────────────────────────────────────────────────────

router.post("/sessions/:id/giveup", requireAuth, async (req, res) => {
  const id      = Number(req.params.id);
  const session = sessionDb.findById(id);

  if (!session)                 return res.status(404).send("Session not found");
  if (!canAccess(req, session)) return res.status(403).send("Forbidden");
  if (session.isRevealed)       return res.json(session);

  try {
    const { finalAnswer, explanation } = await generateFinalSolution({
      question: session.question,
      hints:    session.hints.map((h) => h.content),
      attempts: session.attempts.map((a) => ({ content: a.content, feedback: a.feedback })),
    });
    sessionDb.update(id, { isRevealed: true, currentStep: 5, finalAnswer, explanation });
  } catch (err) {
    console.error("[sessions] generateFinalSolution (giveup) error:", err?.status, err?.message);
    return res.status(502).send(
      err?.status === 429
        ? "AI quota exceeded. Please try again later."
        : "AI service is temporarily unavailable. Please try again."
    );
  }

  return res.json(sessionDb.findById(id));
});

export default router;
