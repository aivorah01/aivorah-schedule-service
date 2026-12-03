/**
 * Week at a Glance — reads the existing tables for one week. Nothing is
 * written or copied; services/weekAtAGlance.js turns these rows into items.
 *
 * Every query is scoped to the student, the parent's linked child, or the
 * teacher's own class BEFORE it reaches the builders.
 */
const supabase = require('./supabase');
const { buildGradesSectionsView } = require('./academicStructure');
const { scopeAllEvents, filterCompleted } = require('./schedule');
const { addDays, teacherClassOptions } = require('./weekAtAGlance');

const ASSIGNMENT_COLUMNS = 'id, title, subject, chapter, due_date, type, student_id, created_by_id, created_by_role, curriculum, grade, status, score, completed_at';
// '*' like the existing schedule routes: challenge_id / start_date only exist
// after aivorah-db migration 0004, and naming them would fail without it.
const EVENT_COLUMNS = '*';
const STUDENT_COLUMNS = 'id, name, email, grade, section, curriculum, school, school_id, status';

function must({ data, error }, what) {
  if (error) {
    const err = new Error(`${what}: ${error.message}`);
    err.cause = error;
    throw err;
  }
  return data || [];
}

// A wide window for timestamp columns so every local date in the week is
// covered whatever the viewer's time zone; the builders trim to the week.
function timestampWindow(week) {
  return { from: `${addDays(week.start, -1)}T00:00:00Z`, to: `${addDays(week.end, 2)}T00:00:00Z` };
}

async function challengeTitles(ids) {
  if (!ids.length) return {};
  const rows = must(await supabase.from('challenges').select('id, title, subject').in('id', ids), 'challenges');
  return Object.fromEntries(rows.map((c) => [c.id, { title: c.title, subject: c.subject }]));
}

// ── Parent → linked children ──────────────────────────────────────────────
async function linkedChildren(parentEmail) {
  const rows = must(await supabase
    .from('parent_children')
    .select('child_id, users!parent_children_child_id_fkey(id, name, email, grade, section, curriculum, school, school_id, status)')
    .eq('parent_email', String(parentEmail || '').toLowerCase().trim()), 'parent_children');
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    const u = r.users;
    if (!u || seen.has(u.id)) continue;
    seen.add(u.id);
    out.push(u);
  }
  return out.sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

// ── Student (or a parent's child) ─────────────────────────────────────────
async function loadStudentRows(student, week) {
  const ts = timestampWindow(week);
  const eventOwners = [student.id, student.email, 'all'].filter(Boolean);
  const [assignmentsRes, linksRes, challengeRes, eventsRes, attemptsRes] = await Promise.all([
    supabase.from('assignments').select(ASSIGNMENT_COLUMNS)
      .or(`student_id.eq.${student.id},student_id.is.null`)
      .gte('due_date', week.start).lte('due_date', week.end),
    supabase.from('teacher_student').select('teacher_id').eq('student_id', student.id),
    supabase.from('challenge_assignments').select('id, challenge_id, student_id, assigned_by_id, due_date, status, score')
      .eq('student_id', student.id).gte('due_date', week.start).lte('due_date', week.end),
    supabase.from('schedule_events').select(EVENT_COLUMNS)
      .in('student_id', eventOwners).gte('event_date', week.start).lte('event_date', week.end),
    supabase.from('topic_attempts').select('topic, subject, score, passed, created_at')
      .eq('student_id', student.id).gte('created_at', ts.from).lt('created_at', ts.to),
  ]);
  const assignments = must(assignmentsRes, 'assignments');
  const teacherIds = new Set(must(linksRes, 'teacher_student').map((l) => l.teacher_id).filter(Boolean));
  const challengeAssignments = must(challengeRes, 'challenge_assignments');
  let events = must(eventsRes, 'schedule_events');
  const attempts = must(attemptsRes, 'topic_attempts');

  const creatorIds = [...new Set(assignments.filter((a) => !a.student_id && a.created_by_id).map((a) => a.created_by_id))];
  const assignmentIds = assignments.map((a) => a.id);
  const [creatorsRes, subsRes, challenges] = await Promise.all([
    creatorIds.length ? supabase.from('users').select('id, school').in('id', creatorIds) : Promise.resolve({ data: [] }),
    assignmentIds.length
      ? supabase.from('assignment_submissions').select('assignment_id, student_id, status, score').eq('student_id', student.id).in('assignment_id', assignmentIds)
      : Promise.resolve({ data: [] }),
    challengeTitles([...new Set(challengeAssignments.map((c) => c.challenge_id))]),
  ]);
  const creatorSchools = Object.fromEntries(must(creatorsRes, 'users').map((u) => [u.id, u.school || null]));

  // Same "all students" scoping and completion flags the Calendar uses.
  events = await scopeAllEvents(events, student.id);
  events = await filterCompleted(events, student.id);

  return {
    assignments,
    teacherIds,
    creatorSchools,
    submissions: must(subsRes, 'assignment_submissions'),
    challengeAssignments,
    challenges,
    events,
    attempts,
  };
}

// ── Teacher → own classes ─────────────────────────────────────────────────
async function linkedStudents(teacherId) {
  const rows = must(await supabase
    .from('teacher_student')
    .select(`student_id, users!teacher_student_student_id_fkey(${STUDENT_COLUMNS})`)
    .eq('teacher_id', teacherId), 'teacher_student');
  const seen = new Map();
  for (const r of rows) if (r.users && !seen.has(r.users.id)) seen.set(r.users.id, r.users);
  return [...seen.values()];
}

async function teacherClasses(teacher) {
  const [linked, grades] = await Promise.all([
    linkedStudents(teacher.id),
    teacher.school_id ? buildGradesSectionsView(teacher.school_id) : Promise.resolve([]),
  ]);
  return { linked, classes: teacherClassOptions(teacher, grades, linked) };
}

function sameClass(st, cls) {
  return String(st.grade || '').trim() === cls.grade && String(st.section || '').trim() === cls.section;
}

async function classStudents(teacher, cls, linked) {
  const map = new Map();
  for (const s of linked) if (s.status !== 'archived' && sameClass(s, cls)) map.set(s.id, { ...s, linked: true });
  if (cls.homeroom && teacher.school_id) {
    const rows = must(await supabase.from('users').select(STUDENT_COLUMNS)
      .eq('school_id', teacher.school_id).eq('role', 'student')
      .eq('grade', cls.grade).eq('section', cls.section), 'users');
    for (const s of rows) if (s.status !== 'archived' && !map.has(s.id)) map.set(s.id, { ...s, linked: false });
  }
  return [...map.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

async function loadTeacherRows(teacher, cls, linked, week) {
  const students = await classStudents(teacher, cls, linked);
  const ids = students.map((s) => s.id);
  const ts = timestampWindow(week);
  const [assignmentsRes, eventsRes, challengeRes, attemptsRes] = await Promise.all([
    supabase.from('assignments').select(ASSIGNMENT_COLUMNS)
      .eq('created_by_id', teacher.id).gte('due_date', week.start).lte('due_date', week.end),
    supabase.from('schedule_events').select(EVENT_COLUMNS)
      .eq('created_by_id', teacher.id).gte('event_date', week.start).lte('event_date', week.end),
    ids.length
      ? supabase.from('challenge_assignments').select('id, challenge_id, student_id, assigned_by_id, due_date, status, score')
        .eq('assigned_by_id', String(teacher.id)).in('student_id', ids).gte('due_date', week.start).lte('due_date', week.end)
      : Promise.resolve({ data: [] }),
    ids.length
      ? supabase.from('topic_attempts').select('student_id, topic, subject, score, passed, created_at')
        .in('student_id', ids).gte('created_at', ts.from).lt('created_at', ts.to)
      : Promise.resolve({ data: [] }),
  ]);
  const assignments = must(assignmentsRes, 'assignments');
  const challengeAssignments = must(challengeRes, 'challenge_assignments');
  const assignmentIds = assignments.map((a) => a.id);
  const [subsRes, challenges] = await Promise.all([
    assignmentIds.length && ids.length
      ? supabase.from('assignment_submissions').select('assignment_id, student_id, status, ai_feedback').in('assignment_id', assignmentIds).in('student_id', ids)
      : Promise.resolve({ data: [] }),
    challengeTitles([...new Set(challengeAssignments.map((c) => c.challenge_id))]),
  ]);
  return {
    students,
    assignments,
    submissions: must(subsRes, 'assignment_submissions'),
    challengeAssignments,
    challenges,
    events: must(eventsRes, 'schedule_events'),
    attempts: must(attemptsRes, 'topic_attempts'),
  };
}

async function standaloneTeacherEvents(teacherId, week) {
  return must(await supabase.from('schedule_events').select(EVENT_COLUMNS)
    .eq('created_by_id', teacherId).eq('student_id', 'all').gte('event_date', week.start).lte('event_date', week.end), 'schedule_events');
}

module.exports = { linkedChildren, loadStudentRows, teacherClasses, loadTeacherRows, standaloneTeacherEvents };
