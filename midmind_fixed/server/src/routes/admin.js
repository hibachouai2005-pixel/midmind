import { Router } from "express";
import { userDb, sessionDb } from "../data/db.js";
import { requireAuth, requireAdmin } from "../middleware/auth.js";

const router = Router();

router.get("/admin/users", requireAuth, requireAdmin, (_req, res) => {
  res.json(userDb.all().map((u) => ({
    id:        u.id,
    name:      u.name,
    email:     u.email,
    role:      u.role,
    createdAt: u.createdAt,
  })));
});

router.get("/admin/sessions", requireAuth, requireAdmin, (_req, res) => {
  res.json(sessionDb.findAll());
});

router.get("/admin/stats", requireAuth, requireAdmin, (_req, res) => {
  res.json({
    totalUsers:       userDb.count(),
    totalSessions:    sessionDb.countAll(),
    revealedSessions: sessionDb.countRevealed(),
  });
});

export default router;
