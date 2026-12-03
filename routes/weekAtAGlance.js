/**
 * GET /schedule/week-at-a-glance
 *
 * One role-aware weekly summary for the Student, Teacher and Parent portals
 * (Dashboard preview card + the "Week at a Glance" tab in Schedule).
 *
 * Query (all optional):
 *   weekStart  YYYY-MM-DD  any day of the wanted week (Monday-based); default this week
 *   today      YYYY-MM-DD  the viewer's local date (for due today / overdue)
 *   tz         minutes     the viewer's Date#getTimezoneOffset(), -840..840
 *   childId    parent only: one of the parent's linked children
 *   classKey   teacher only: "<grade>|<section>" of one of the teacher's classes
 *
 * Who may see what is decided here from the signed-in user (requireUser), never
 * from ids in the request:
 *   student → only themself
 *   parent  → only children linked in parent_children (403 otherwise)
 *   teacher → only classes they are homeroom teacher of or have linked students in (403 otherwise)
 *   anyone else → 403
 */
const express = require('express');
const { requireUser } = require('../middleware/auth');
const data = require('../services/weekData');
const {
  isIsoDate, weekBounds, buildStudentWeek, buildTeacherWeek, pickOption,
} = require('../services/weekAtAGlance');

const router = express.Router();

function serverToday(tz) {
  return new Date(Date.now() - tz * 60000).toISOString().slice(0, 10);
}

function readQuery(q, teacherCalendar) {
  const tzNum = Number(q.tz);
  const tz = Number.isFinite(tzNum) && Math.abs(tzNum) <= 840 ? Math.round(tzNum) : 0;
  if (q.weekStart !== undefined && !isIsoDate(q.weekStart)) return { error: 'weekStart must be YYYY-MM-DD' };
  if (q.today !== undefined && !isIsoDate(q.today)) return { error: 'today must be YYYY-MM-DD' };
  const today = q.today || serverToday(tz);
  const week = weekBounds(q.weekStart || today, teacherCalendar ? 0 : 1);
  return { tz, today, week };
}

function studentCard(s) {
  return { id: s.id, name: s.name || 'Student', grade: s.grade || null, section: s.section || null };
}

router.get('/', requireUser, async (req, res) => {
  const teacherCalendar = req.user.role === 'teacher' && req.query.view === 'teacher-calendar';
  const parsed = readQuery(req.query, teacherCalendar);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const { tz, today, week } = parsed;
  const user = req.user;
  const base = { role: user.role, week: { start: week.start, end: week.end, today } };

  try {
    if (user.role === 'student') {
      const rows = await data.loadStudentRows(user, week);
      const built = buildStudentWeek({ student: user, rows, week, today, tz, viewer: 'student' });
      return res.json({ ...base, student: studentCard(user), ...built });
    }

    if (user.role === 'parent') {
      const children = await data.linkedChildren(user.email);
      const picked = pickOption(children, req.query.childId, (c) => c.id);
      if (!picked) return res.status(403).json({ error: 'That child is not linked to your account' });
      const options = children.map(studentCard);
      if (picked.none) return res.json({ ...base, children: options, student: null, ...emptyWeek(week, today) });
      const child = picked.option;
      const rows = await data.loadStudentRows(child, week);
      const built = buildStudentWeek({ student: child, rows, week, today, tz, viewer: 'parent' });
      return res.json({ ...base, children: options, student: studentCard(child), ...built });
    }

    if (user.role === 'teacher') {
      const { linked, classes } = await data.teacherClasses(user);
      const picked = pickOption(classes, req.query.classKey, (c) => c.key);
      if (!picked) return res.status(403).json({ error: 'That class is not one of yours' });
      const options = classes.map(({ key, grade, section, label, homeroom }) => ({ key, grade, section, label, homeroom }));
      if (picked.none) {
        const built = teacherCalendar
          ? buildTeacherWeek({ teacher: user, rows: { events: await data.standaloneTeacherEvents(user.id, week) }, week, today, tz, includeEventDetails: true })
          : emptyWeek(week, today, true);
        return res.json({ ...base, classes: options, class: null, ...built });
      }
      const cls = picked.option;
      const rows = await data.loadTeacherRows(user, cls, linked, week);
      const built = buildTeacherWeek({ teacher: user, rows, week, today, tz, includeEventDetails: teacherCalendar });
      return res.json({
        ...base,
        classes: options,
        class: { key: cls.key, grade: cls.grade, section: cls.section, label: cls.label, studentCount: rows.students.length },
        ...built,
      });
    }

    return res.status(403).json({ error: 'Week at a Glance is for students, teachers and parents' });
  } catch (err) {
    console.error('[GET /schedule/week-at-a-glance]', err.message);
    return res.status(500).json({ error: 'Could not load this week. Please try again.' });
  }
});

function emptyWeek(week, today, teacher = false) {
  const built = teacher
    ? buildTeacherWeek({ teacher: { id: null }, rows: {}, week, today })
    : buildStudentWeek({ student: { id: null }, rows: {}, week, today });
  return built;
}

module.exports = router;
