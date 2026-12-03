/**
 * Week at a Glance — pure aggregation rules (no database access here).
 *
 * The weekly view never stores anything of its own: services/weekData.js
 * reads the existing tables (assignments, assignment_submissions,
 * challenge_assignments/challenges, schedule_events, topic_attempts) and
 * hands the rows to the builders below, which turn them into one list of
 * week items per role. Keeping the rules pure makes them easy to unit test.
 *
 * Duplicates: an assignment or challenge with a due date is ALSO written into
 * schedule_events as a 'deadline'/'challenge' row (see assignments-service
 * POST /assignments). The assignment/challenge tables are the source of truth
 * for those, so every schedule_events row that points at one
 * (assignment_id set) is dropped here and the activity appears once.
 */

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isIsoDate(s) {
  if (!ISO_DATE.test(String(s || ''))) return false;
  const t = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === s;
}

function addDays(iso, n) {
  const t = new Date(`${iso}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

// Monday-based week containing `anyDate`.
function weekBounds(anyDate, firstDay = 1) {
  const t = new Date(`${anyDate}T00:00:00Z`);
  const dow = (t.getUTCDay() - firstDay + 7) % 7;
  const start = addDays(anyDate, -dow);
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  return { start, end: days[6], days };
}

// Timestamp → the viewer's local calendar date. tzOffsetMinutes follows JS
// Date#getTimezoneOffset (India = -330).
function localDate(ts, tzOffsetMinutes = 0) {
  if (!ts) return null;
  const s = String(ts);
  if (ISO_DATE.test(s)) return s;
  const t = new Date(s);
  if (Number.isNaN(t.getTime())) return s.slice(0, 10);
  return new Date(t.getTime() - tzOffsetMinutes * 60000).toISOString().slice(0, 10);
}

function inWeek(date, week) {
  return !!date && date >= week.start && date <= week.end;
}

// Copy of aivorah-assignments-service services/assignmentEligibility.js —
// "does this student receive this class-wide assignment". Must stay identical
// so the week view never shows an assignment the Assignments screen hides.
function isEligibleForClassAssignment(assignment, student, { studentTeacherIds, creatorSchool }) {
  const a = assignment;
  if (!a.created_by_id) return false;
  if (a.created_by_role === 'parent') return false;
  if (a.curriculum) {
    if (!student.curriculum) return false;
    if (a.curriculum !== student.curriculum) return false;
  }
  if (a.grade && a.grade !== student.grade) return false;
  if (a.created_by_role === 'teacher') {
    if (!a.created_by_id || !studentTeacherIds.has(a.created_by_id)) return false;
  }
  if (a.created_by_id && creatorSchool && student.school && creatorSchool !== student.school) return false;
  return true;
}

// Teacher feedback lives inside assignment_submissions.ai_feedback (JSON) —
// see assignments-service PUT /assignments/:id/teacher-feedback.
function hasTeacherFeedback(aiFeedback) {
  if (!aiFeedback) return false;
  let obj;
  try { obj = JSON.parse(aiFeedback); } catch { return false; }
  if (!obj || typeof obj !== 'object') return false;
  if (typeof obj.teacherFeedback === 'string' && obj.teacherFeedback.trim()) return true;
  return Array.isArray(obj.perQuestionComments) && obj.perQuestionComments.some((c) => c && String(c.comment || '').trim());
}

function dueStatus(date, today) {
  if (date < today) return 'overdue';
  if (date === today) return 'due_today';
  return 'upcoming';
}

function timeOf(v) {
  const s = String(v || '');
  return /^\d{2}:\d{2}/.test(s) ? s.slice(0, 5) : null;
}

const KIND_ORDER = { event: 0, assignment: 1, assessment: 2, learning: 3, practice: 4 };

function sortItems(items) {
  return items.sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? -1 : 1)
    || String(a.time || '99').localeCompare(String(b.time || '99'))
    || (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9)
    || String(a.title).localeCompare(String(b.title)));
}

// A schedule event the week view shows on its own (not a mirror of an
// assignment/challenge deadline).
function isStandaloneEvent(e) {
  if (e.assignment_id || e.challenge_id) return false;
  return true;
}

function eventItem(e) {
  return {
    id: `event:${e.id}`,
    kind: 'event',
    sourceType: 'schedule_event',
    sourceId: e.id,
    title: e.title || 'Event',
    subtitle: e.note || e.tag || null,
    subject: null,
    date: e.event_date,
    time: timeOf(e.start_time),
    endTime: timeOf(e.end_time),
    eventType: e.type || 'study',
    status: e.isCompleted ? 'completed' : 'scheduled',
  };
}

// ── Topic practice → learning / practice items ────────────────────────────
// One item per topic: passed at least once this week → 'learning' (done);
// only failed attempts → 'practice' (recommended), so a topic never shows twice.
function topicItems(attempts, week, tz) {
  const byTopic = new Map();
  for (const a of attempts || []) {
    const date = localDate(a.created_at, tz);
    if (!inWeek(date, week)) continue;
    const key = `${a.subject || ''}::${a.topic || ''}`;
    if (!byTopic.has(key)) byTopic.set(key, []);
    byTopic.get(key).push({ ...a, date });
  }
  const items = [];
  for (const [key, list] of byTopic) {
    list.sort((x, y) => String(x.created_at).localeCompare(String(y.created_at)));
    const latest = list[list.length - 1];
    const passed = list.some((x) => x.passed);
    const best = Math.round(Math.max(...list.map((x) => Number(x.score) || 0)));
    items.push({
      id: `topic:${key}`,
      kind: passed ? 'learning' : 'practice',
      sourceType: 'topic',
      sourceId: latest.topic,
      title: latest.topic || 'Topic',
      subtitle: [latest.subject, `best ${best}%`, `${list.length} attempt${list.length === 1 ? '' : 's'}`].filter(Boolean).join(' · '),
      subject: latest.subject || null,
      date: latest.date,
      time: null,
      status: passed ? 'completed' : 'recommended',
      score: best,
    });
  }
  return items;
}

function dayStrip(week, items, today) {
  return week.days.map((date) => {
    const mine = items.filter((i) => i.date === date);
    return {
      date,
      isToday: date === today,
      total: mine.length,
      completed: mine.filter((i) => i.status === 'completed').length,
      due: mine.filter((i) => ['due_today', 'upcoming', 'overdue', 'pending_review'].includes(i.status)).length,
      overdue: mine.filter((i) => i.status === 'overdue').length,
      events: mine.filter((i) => i.kind === 'event').length,
    };
  });
}

const FILTER_LABELS = {
  assignment: 'Assignments',
  assessment: 'Assessments',
  event: 'Events',
  learning: 'Learning',
  practice: 'Practice',
  review: 'To review',
};

// Only filters that actually have items this week (plus "All").
function filtersFor(items, extra = []) {
  const out = [{ key: 'all', label: 'All', count: items.length }];
  for (const key of ['event', 'assignment', 'assessment', 'learning', 'practice']) {
    const count = items.filter((i) => i.kind === key).length;
    if (count) out.push({ key, label: FILTER_LABELS[key], count });
  }
  for (const f of extra) if (f.count) out.push(f);
  return out;
}

/**
 * Student (and parent-of-child) week.
 *  rows.assignments          personal + class-wide assignment rows due this week
 *  rows.teacherIds           Set of teacher ids the student is linked to
 *  rows.creatorSchools       { creatorId: school }
 *  rows.submissions          this student's assignment_submissions
 *  rows.challengeAssignments this student's challenge_assignments due this week
 *  rows.challenges           { challengeId: { title, subject } }
 *  rows.events               schedule_events already scoped to this student
 *  rows.attempts             this student's topic_attempts around the week
 * viewer: 'student' | 'parent' (parents never get assignment scores — the
 * teacher's "Share progress" setting is enforced by the Assignments screen,
 * so the summary view stays on the safe side and shows status only).
 */
function buildStudentWeek({ student, rows, week, today, tz = 0, viewer = 'student' }) {
  const items = [];
  const subsByAssignment = new Map((rows.submissions || []).map((s) => [s.assignment_id, s]));
  const seen = new Set();

  for (const a of rows.assignments || []) {
    if (seen.has(a.id)) continue;
    const due = localDate(a.due_date, 0);
    if (!inWeek(due, week)) continue;
    if (a.student_id) {
      if (a.student_id !== student.id) continue;
    } else if (!isEligibleForClassAssignment(a, student, {
      studentTeacherIds: rows.teacherIds || new Set(),
      creatorSchool: a.created_by_id ? (rows.creatorSchools || {})[a.created_by_id] || null : null,
    })) continue;
    seen.add(a.id);

    const sub = subsByAssignment.get(a.id);
    const completed = (sub && sub.status === 'completed') || (!!a.student_id && (a.status === 'completed' || !!a.completed_at));
    const isQuiz = String(a.type || '').toLowerCase() === 'quiz';
    const score = sub && sub.score != null ? sub.score : (a.student_id ? a.score : null);
    items.push({
      id: `assignment:${a.id}`,
      kind: isQuiz ? 'assessment' : 'assignment',
      sourceType: 'assignment',
      sourceId: a.id,
      title: a.title || (isQuiz ? 'Quiz' : 'Assignment'),
      subtitle: [a.subject, a.chapter].filter(Boolean).join(' · ') || null,
      subject: a.subject || null,
      date: due,
      time: null,
      status: completed ? 'completed' : dueStatus(due, today),
      score: viewer === 'student' && completed && score != null ? score : null,
    });
  }

  for (const c of rows.challengeAssignments || []) {
    const due = localDate(c.due_date, 0);
    if (!inWeek(due, week) || seen.has(`c:${c.id}`)) continue;
    seen.add(`c:${c.id}`);
    const ch = (rows.challenges || {})[c.challenge_id] || {};
    const completed = c.status === 'completed';
    items.push({
      id: `challenge:${c.id}`,
      kind: 'assessment',
      sourceType: 'challenge',
      sourceId: c.challenge_id,
      title: ch.title || 'Challenge',
      subtitle: ['Challenge', ch.subject].filter(Boolean).join(' · '),
      subject: ch.subject || null,
      date: due,
      time: null,
      status: completed ? 'completed' : dueStatus(due, today),
      score: viewer === 'student' && completed && c.score != null ? c.score : null,
    });
  }

  for (const e of rows.events || []) {
    if (!inWeek(e.event_date, week) || !isStandaloneEvent(e) || seen.has(`e:${e.id}`)) continue;
    seen.add(`e:${e.id}`);
    items.push(eventItem(e));
  }

  items.push(...topicItems(rows.attempts, week, tz));
  sortItems(items);

  const work = items.filter((i) => i.kind === 'assignment' || i.kind === 'assessment');
  const scored = (rows.attempts || []).filter((a) => inWeek(localDate(a.created_at, tz), week));
  const summary = {
    total: items.length,
    tasks: work.length,
    completed: work.filter((i) => i.status === 'completed').length,
    dueToday: work.filter((i) => i.status === 'due_today').length,
    upcoming: work.filter((i) => i.status === 'upcoming').length,
    overdue: work.filter((i) => i.status === 'overdue').length,
    assignments: items.filter((i) => i.kind === 'assignment').length,
    assessments: items.filter((i) => i.kind === 'assessment').length,
    events: items.filter((i) => i.kind === 'event').length,
    topicsPractised: items.filter((i) => i.kind === 'learning' || i.kind === 'practice').length,
    recommendedPractice: items.filter((i) => i.kind === 'practice').length,
    averageScore: scored.length ? Math.round(scored.reduce((s, a) => s + (Number(a.score) || 0), 0) / scored.length) : null,
  };

  return { items, summary, days: dayStrip(week, items, today), filters: filtersFor(items) };
}

/**
 * Teacher week for ONE class (grade + section).
 *  cls                  { grade, section }
 *  rows.students        class students [{ id, name, grade, curriculum, school, linked }]
 *  rows.assignments     this teacher's assignments due this week
 *  rows.submissions     submissions for those assignments by class students
 *  rows.challengeAssignments  challenge_assignments assigned by this teacher
 *  rows.challenges      { challengeId: { title, subject } }
 *  rows.events          this teacher's schedule_events this week
 *  rows.attempts        class students' topic_attempts around the week
 */
function buildTeacherWeek({ teacher, rows, week, today, tz = 0, includeEventDetails = false }) {
  const students = rows.students || [];
  const studentIds = new Set(students.map((s) => s.id));
  const byId = new Map(students.map((s) => [s.id, s]));
  const subs = (rows.submissions || []).filter((s) => studentIds.has(s.student_id));

  // Group personal copies of the same task (one row per chosen student) into
  // one activity; a class-wide row is its own activity.
  const groups = new Map();
  for (const a of rows.assignments || []) {
    if (a.created_by_id !== teacher.id) continue;
    const due = localDate(a.due_date, 0);
    if (!inWeek(due, week)) continue;
    let recipients;
    if (a.student_id) {
      if (!studentIds.has(a.student_id)) continue;
      recipients = [a.student_id];
    } else {
      recipients = students.filter((s) => isEligibleForClassAssignment(a, s, {
        studentTeacherIds: s.linked ? new Set([teacher.id]) : new Set(),
        creatorSchool: teacher.school || null,
      })).map((s) => s.id);
      if (!recipients.length) continue;
    }
    const key = a.student_id ? `p|${a.type || ''}|${a.title}|${due}|${a.subject || ''}` : `c|${a.id}`;
    if (!groups.has(key)) groups.set(key, { first: a, due, ids: new Set(), recipients: new Set() });
    const g = groups.get(key);
    g.ids.add(a.id);
    recipients.forEach((r) => g.recipients.add(r));
  }

  const items = [];
  const submittedBy = new Map(); // studentId → Set(assignmentId)
  for (const s of subs) {
    if (s.status !== 'completed') continue;
    if (!submittedBy.has(s.student_id)) submittedBy.set(s.student_id, new Set());
    submittedBy.get(s.student_id).add(s.assignment_id);
  }
  const overdueByStudent = new Map();

  for (const [key, g] of groups) {
    const a = g.first;
    const mine = subs.filter((s) => g.ids.has(s.assignment_id) && g.recipients.has(s.student_id) && s.status === 'completed');
    const submitted = new Set(mine.map((s) => s.student_id)).size;
    const toReview = mine.filter((s) => !hasTeacherFeedback(s.ai_feedback)).length;
    const total = g.recipients.size;
    const isQuiz = String(a.type || '').toLowerCase() === 'quiz';
    let status;
    if (toReview > 0) status = 'pending_review';
    else if (total > 0 && submitted >= total) status = 'completed';
    else status = dueStatus(g.due, today);
    if (g.due < today) {
      for (const sid of g.recipients) {
        const done = [...g.ids].some((id) => submittedBy.get(sid)?.has(id));
        if (!done) overdueByStudent.set(sid, (overdueByStudent.get(sid) || 0) + 1);
      }
    }
    items.push({
      id: `assignment:${key}`,
      kind: isQuiz ? 'assessment' : 'assignment',
      sourceType: 'assignment',
      sourceId: a.id,
      title: a.title || (isQuiz ? 'Quiz' : 'Assignment'),
      subtitle: [a.subject, a.chapter].filter(Boolean).join(' · ') || null,
      subject: a.subject || null,
      date: g.due,
      time: null,
      status,
      progress: { submitted, total, toReview },
    });
  }

  // Challenges: one activity per challenge + due date.
  const chGroups = new Map();
  for (const c of rows.challengeAssignments || []) {
    if (!studentIds.has(c.student_id) || String(c.assigned_by_id || '') !== String(teacher.id)) continue;
    const due = localDate(c.due_date, 0);
    if (!inWeek(due, week)) continue;
    const key = `${c.challenge_id}|${due}`;
    if (!chGroups.has(key)) chGroups.set(key, { c, due, recipients: new Set(), done: new Set() });
    const g = chGroups.get(key);
    g.recipients.add(c.student_id);
    if (c.status === 'completed') g.done.add(c.student_id);
    else if (due < today) overdueByStudent.set(c.student_id, (overdueByStudent.get(c.student_id) || 0) + 1);
  }
  for (const [key, g] of chGroups) {
    const ch = (rows.challenges || {})[g.c.challenge_id] || {};
    const total = g.recipients.size;
    const submitted = g.done.size;
    items.push({
      id: `challenge:${key}`,
      kind: 'assessment',
      sourceType: 'challenge',
      sourceId: g.c.challenge_id,
      title: ch.title || 'Challenge',
      subtitle: ['Challenge', ch.subject].filter(Boolean).join(' · '),
      subject: ch.subject || null,
      date: g.due,
      time: null,
      status: submitted >= total ? 'completed' : dueStatus(g.due, today),
      progress: { submitted, total, toReview: 0 },
    });
  }

  const seenEvents = new Set();
  for (const e of rows.events || []) {
    if (!inWeek(e.event_date, week) || !isStandaloneEvent(e) || seenEvents.has(e.id)) continue;
    if (e.created_by_id !== teacher.id) continue;
    if (e.student_id !== 'all' && !studentIds.has(e.student_id)) continue;
    seenEvents.add(e.id);
    const item = eventItem(e);
    items.push(includeEventDetails ? {
      ...item,
      event: {
        id: e.id, title: item.title, date: e.event_date, startTime: e.start_time, endTime: e.end_time || '',
        type: item.eventType, note: e.note || '', studentId: e.student_id, studentName: byId.get(e.student_id)?.name,
        createdBy: e.created_by || 'teacher', tag: e.tag || null, createdAt: e.created_at,
      },
    } : item);
  }
  sortItems(items);

  // Students needing support: overdue work this week, or a topic they only
  // failed this week.
  const failedTopics = new Map();
  const attemptsByStudentTopic = new Map();
  for (const t of rows.attempts || []) {
    if (!studentIds.has(t.student_id) || !inWeek(localDate(t.created_at, tz), week)) continue;
    const k = `${t.student_id}|${t.subject}|${t.topic}`;
    const prev = attemptsByStudentTopic.get(k) || { passed: false, topic: t.topic };
    attemptsByStudentTopic.set(k, { passed: prev.passed || !!t.passed, topic: t.topic });
  }
  for (const [k, v] of attemptsByStudentTopic) {
    if (v.passed) continue;
    const sid = k.split('|')[0];
    if (!failedTopics.has(sid)) failedTopics.set(sid, []);
    failedTopics.get(sid).push(v.topic);
  }
  const support = [];
  for (const sid of new Set([...overdueByStudent.keys(), ...failedTopics.keys()])) {
    const s = byId.get(sid);
    if (!s) continue;
    const reasons = [];
    const od = overdueByStudent.get(sid);
    if (od) reasons.push(`${od} overdue`);
    const ft = failedTopics.get(sid) || [];
    if (ft.length) reasons.push(`struggling with ${ft.slice(0, 2).join(', ')}${ft.length > 2 ? ` +${ft.length - 2}` : ''}`);
    support.push({ studentId: sid, name: s.name || 'Student', reasons });
  }
  support.sort((a, b) => a.name.localeCompare(b.name));

  const work = items.filter((i) => i.kind === 'assignment' || i.kind === 'assessment');
  const summary = {
    studentCount: students.length,
    sessions: items.filter((i) => i.kind === 'event').length,
    assignments: items.filter((i) => i.kind === 'assignment').length,
    assessments: items.filter((i) => i.kind === 'assessment').length,
    submissions: work.reduce((s, i) => s + (i.progress?.submitted || 0), 0),
    toReview: work.reduce((s, i) => s + (i.progress?.toReview || 0), 0),
    needSupport: support.length,
    dueToday: work.filter((i) => i.date === today).length,
  };
  const reviewCount = items.filter((i) => (i.progress?.toReview || 0) > 0).length;

  return {
    items,
    summary,
    support,
    days: dayStrip(week, items, today),
    filters: filtersFor(items, [{ key: 'review', label: FILTER_LABELS.review, count: reviewCount }]),
  };
}

// ── Scope / authorization helpers ─────────────────────────────────────────
function classKey(grade, section) {
  return `${String(grade || '').trim()}|${String(section || '').trim()}`;
}

function classLabel(grade, section) {
  return [String(grade || '').trim(), String(section || '').trim()].filter(Boolean).join(' ');
}

// A teacher's own classes: sections they are homeroom teacher of, plus the
// grade/section of every student linked to them (teacher_student).
function teacherClassOptions(teacher, grades, linkedStudents) {
  const map = new Map();
  const email = String(teacher.email || '').toLowerCase().trim();
  for (const g of grades || []) {
    if (g.archived) continue;
    for (const s of g.sections || []) {
      if (s.archived || String(s.classTeacherEmail || '').toLowerCase().trim() !== email || !email) continue;
      const key = classKey(g.name, s.name);
      map.set(key, { key, grade: g.name, section: s.name, label: classLabel(g.name, s.name), homeroom: true });
    }
  }
  for (const st of linkedStudents || []) {
    if (!String(st.grade || '').trim() || st.status === 'archived') continue;
    const key = classKey(st.grade, st.section);
    if (!map.has(key)) map.set(key, { key, grade: String(st.grade).trim(), section: String(st.section || '').trim(), label: classLabel(st.grade, st.section), homeroom: false });
  }
  return [...map.values()].sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
}

// Returns the requested option, the first one when nothing was requested, or
// null when the request names something that is not in the caller's list
// (→ 403). An empty list with no request gives { none: true }.
function pickOption(options, requested, keyOf) {
  if (requested) {
    const hit = options.find((o) => keyOf(o) === String(requested));
    return hit ? { option: hit } : null;
  }
  return options.length ? { option: options[0] } : { none: true };
}

module.exports = {
  isIsoDate,
  addDays,
  weekBounds,
  localDate,
  isEligibleForClassAssignment,
  hasTeacherFeedback,
  buildStudentWeek,
  buildTeacherWeek,
  teacherClassOptions,
  classKey,
  classLabel,
  pickOption,
};
