const {
  isIsoDate, weekBounds, localDate, hasTeacherFeedback,
  buildStudentWeek, buildTeacherWeek, teacherClassOptions, pickOption,
} = require('../../services/weekAtAGlance');

const week = weekBounds('2026-11-26'); // Thu → Mon 23 … Sun 29 Nov 2026
const today = '2026-11-26';
const student = { id: 's1', grade: 'Grade 6', curriculum: 'CBSE', school: 'Green Valley' };

describe('week helpers', () => {
  test('weekBounds is Monday-based and has 7 days', () => {
    expect(week.start).toBe('2026-11-23');
    expect(week.end).toBe('2026-11-29');
    expect(week.days).toHaveLength(7);
    expect(weekBounds('2026-11-29').start).toBe('2026-11-23'); // Sunday stays in the same week
    expect(weekBounds('2026-11-30').start).toBe('2026-11-30');
  });

  test('isIsoDate rejects impossible dates and other formats', () => {
    expect(isIsoDate('2026-02-30')).toBe(false);
    expect(isIsoDate('26-11-2026')).toBe(false);
    expect(isIsoDate('2026-11-30')).toBe(true);
  });

  test('localDate shifts a timestamp into the viewer time zone', () => {
    // 20:00 UTC on the 25th is already the 26th in India (UTC+5:30 → offset -330)
    expect(localDate('2026-11-25T20:00:00Z', -330)).toBe('2026-11-26');
    expect(localDate('2026-11-25T20:00:00Z', 0)).toBe('2026-11-25');
  });

  test('hasTeacherFeedback reads the JSON stored in ai_feedback', () => {
    expect(hasTeacherFeedback(null)).toBe(false);
    expect(hasTeacherFeedback('plain AI text')).toBe(false);
    expect(hasTeacherFeedback(JSON.stringify({ text: 'ai' }))).toBe(false);
    expect(hasTeacherFeedback(JSON.stringify({ teacherFeedback: 'Well done' }))).toBe(true);
    expect(hasTeacherFeedback(JSON.stringify({ perQuestionComments: [{ number: 1, comment: 'Check units' }] }))).toBe(true);
  });
});

describe('buildStudentWeek', () => {
  const baseRows = () => ({
    assignments: [
      { id: 'a1', title: 'Fractions worksheet', subject: 'Mathematics', due_date: '2026-11-26', type: 'assignment', student_id: null, created_by_id: 't1', created_by_role: 'teacher', curriculum: 'CBSE', grade: 'Grade 6' },
      { id: 'a2', title: 'Chapter 4 quiz', subject: 'Science', due_date: '2026-11-28', type: 'quiz', student_id: null, created_by_id: 't1', created_by_role: 'teacher', curriculum: 'CBSE', grade: 'Grade 6' },
      { id: 'a3', title: 'Reading log', due_date: '2026-11-24', type: 'assignment', student_id: 's1', created_by_id: 'p1', created_by_role: 'parent' },
      // another teacher's broadcast this student is NOT linked to
      { id: 'a4', title: 'Other class task', due_date: '2026-11-25', type: 'assignment', student_id: null, created_by_id: 't9', created_by_role: 'teacher', curriculum: 'CBSE', grade: 'Grade 6' },
      // wrong grade
      { id: 'a5', title: 'Grade 7 task', due_date: '2026-11-25', type: 'assignment', student_id: null, created_by_id: 't1', created_by_role: 'teacher', curriculum: 'CBSE', grade: 'Grade 7' },
    ],
    teacherIds: new Set(['t1']),
    creatorSchools: { t1: 'Green Valley', t9: 'Green Valley' },
    submissions: [{ assignment_id: 'a2', student_id: 's1', status: 'completed', score: 80 }],
    challengeAssignments: [{ id: 'ca1', challenge_id: 'ch1', student_id: 's1', due_date: '2026-11-27', status: 'assigned' }],
    challenges: { ch1: { title: 'Decimals sprint', subject: 'Mathematics' } },
    events: [
      // mirrors of a1 and ca1 — must NOT show a second time
      { id: 'e1', title: 'Fractions worksheet — Assignment due', event_date: '2026-11-26', start_time: '23:59', type: 'deadline', student_id: 'all', assignment_id: 'a1' },
      { id: 'e2', title: 'Decimals sprint', event_date: '2026-11-27', start_time: '23:59', type: 'challenge', student_id: 's1', assignment_id: 'ca1' },
      { id: 'e3', title: 'Science test revision', event_date: '2026-11-25', start_time: '16:00', end_time: '17:00', type: 'study', student_id: 's1' },
      { id: 'e4', title: 'Last week thing', event_date: '2026-11-20', start_time: '10:00', type: 'study', student_id: 's1' },
    ],
    attempts: [
      { topic: 'Decimals', subject: 'Mathematics', score: 40, passed: false, created_at: '2026-11-24T10:00:00Z' },
      { topic: 'Decimals', subject: 'Mathematics', score: 85, passed: true, created_at: '2026-11-25T10:00:00Z' },
      { topic: 'Photosynthesis', subject: 'Science', score: 30, passed: false, created_at: '2026-11-26T09:00:00Z' },
      { topic: 'Old topic', subject: 'Science', score: 90, passed: true, created_at: '2026-11-10T09:00:00Z' },
    ],
  });

  test('shows each activity once and only what this student receives', () => {
    const { items } = buildStudentWeek({ student, rows: baseRows(), week, today });
    const ids = items.map((i) => i.id);
    expect(ids).toEqual(expect.arrayContaining(['assignment:a1', 'assignment:a2', 'assignment:a3', 'challenge:ca1', 'event:e3']));
    expect(ids).not.toContain('assignment:a4'); // not this student's teacher
    expect(ids).not.toContain('assignment:a5'); // other grade
    expect(ids).not.toContain('event:e1'); // deadline mirror of a1
    expect(ids).not.toContain('event:e2'); // deadline mirror of the challenge
    expect(ids).not.toContain('event:e4'); // outside the week
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('statuses: completed, due today, overdue, upcoming; quizzes and challenges are assessments', () => {
    const { items } = buildStudentWeek({ student, rows: baseRows(), week, today });
    const by = Object.fromEntries(items.map((i) => [i.id, i]));
    expect(by['assignment:a1']).toMatchObject({ kind: 'assignment', status: 'due_today' });
    expect(by['assignment:a2']).toMatchObject({ kind: 'assessment', status: 'completed', score: 80 });
    expect(by['assignment:a3']).toMatchObject({ status: 'overdue' });
    expect(by['challenge:ca1']).toMatchObject({ kind: 'assessment', status: 'upcoming', title: 'Decimals sprint' });
    expect(by['event:e3']).toMatchObject({ kind: 'event', time: '16:00', endTime: '17:00', status: 'scheduled' });
  });

  test('one item per practised topic: passed → learning, only failed → practice', () => {
    const { items, summary } = buildStudentWeek({ student, rows: baseRows(), week, today });
    const topics = items.filter((i) => i.sourceType === 'topic');
    expect(topics).toHaveLength(2);
    expect(topics.find((t) => t.title === 'Decimals')).toMatchObject({ kind: 'learning', status: 'completed', score: 85 });
    expect(topics.find((t) => t.title === 'Photosynthesis')).toMatchObject({ kind: 'practice', status: 'recommended' });
    expect(summary.recommendedPractice).toBe(1);
    expect(summary.averageScore).toBe(52); // (40 + 85 + 30) / 3
  });

  test('summary, day strip and filters only count real items', () => {
    const { summary, days, filters } = buildStudentWeek({ student, rows: baseRows(), week, today });
    expect(summary).toMatchObject({ tasks: 4, completed: 1, dueToday: 1, overdue: 1, upcoming: 1, events: 1 });
    expect(days).toHaveLength(7);
    expect(days.find((d) => d.date === today)).toMatchObject({ isToday: true });
    expect(days.find((d) => d.date === '2026-11-24').overdue).toBe(1);
    expect(filters.map((f) => f.key)).toEqual(['all', 'event', 'assignment', 'assessment', 'learning', 'practice']);
  });

  test('parents never get assignment scores', () => {
    const { items } = buildStudentWeek({ student, rows: baseRows(), week, today, viewer: 'parent' });
    expect(items.find((i) => i.id === 'assignment:a2').score).toBeNull();
  });

  test('an empty week has only the "All" filter and zero counts', () => {
    const out = buildStudentWeek({ student, rows: {}, week, today });
    expect(out.items).toEqual([]);
    expect(out.filters).toEqual([{ key: 'all', label: 'All', count: 0 }]);
    expect(out.summary.tasks).toBe(0);
    expect(out.summary.averageScore).toBeNull();
  });
});

describe('buildTeacherWeek', () => {
  const teacher = { id: 't1', school: 'Green Valley' };
  const students = [
    { id: 's1', name: 'Asha', grade: 'Grade 6', curriculum: 'CBSE', school: 'Green Valley', linked: true },
    { id: 's2', name: 'Ben', grade: 'Grade 6', curriculum: 'CBSE', school: 'Green Valley', linked: true },
    { id: 's3', name: 'Chen', grade: 'Grade 6', curriculum: 'CBSE', school: 'Green Valley', linked: false }, // homeroom only
  ];
  const rows = () => ({
    students,
    assignments: [
      { id: 'a1', title: 'Fractions worksheet', subject: 'Mathematics', due_date: '2026-11-24', type: 'assignment', student_id: null, created_by_id: 't1', created_by_role: 'teacher', curriculum: 'CBSE', grade: 'Grade 6' },
      // the same task given to two chosen students → one activity
      { id: 'a2', title: 'Essay', due_date: '2026-11-27', type: 'assignment', student_id: 's1', created_by_id: 't1', created_by_role: 'teacher' },
      { id: 'a3', title: 'Essay', due_date: '2026-11-27', type: 'assignment', student_id: 's2', created_by_id: 't1', created_by_role: 'teacher' },
      // a student from another class
      { id: 'a4', title: 'Other class essay', due_date: '2026-11-27', type: 'assignment', student_id: 'sX', created_by_id: 't1', created_by_role: 'teacher' },
      { id: 'a5', title: 'Chapter 4 quiz', due_date: '2026-11-28', type: 'quiz', student_id: null, created_by_id: 't1', created_by_role: 'teacher', curriculum: 'CBSE', grade: 'Grade 6' },
    ],
    submissions: [
      { assignment_id: 'a1', student_id: 's1', status: 'completed', ai_feedback: JSON.stringify({ teacherFeedback: 'Nice' }) },
      { assignment_id: 'a1', student_id: 's2', status: 'completed', ai_feedback: null },
      { assignment_id: 'a2', student_id: 's1', status: 'completed', ai_feedback: null },
    ],
    challengeAssignments: [
      { id: 'c1', challenge_id: 'ch1', student_id: 's1', assigned_by_id: 't1', due_date: '2026-11-25', status: 'completed' },
      { id: 'c2', challenge_id: 'ch1', student_id: 's2', assigned_by_id: 't1', due_date: '2026-11-25', status: 'assigned' },
    ],
    challenges: { ch1: { title: 'Decimals sprint', subject: 'Mathematics' } },
    events: [
      { id: 'e1', title: 'Science lesson', event_date: '2026-11-26', start_time: '10:00', type: 'lesson', student_id: 'all', created_by_id: 't1' },
      { id: 'e2', title: 'Fractions worksheet due', event_date: '2026-11-24', start_time: '23:59', type: 'deadline', student_id: 'all', created_by_id: 't1', assignment_id: 'a1' },
      { id: 'e3', title: 'Private session', event_date: '2026-11-26', start_time: '12:00', type: 'study', student_id: 'sX', created_by_id: 't1' },
    ],
    attempts: [
      { student_id: 's3', topic: 'Ratios', subject: 'Mathematics', score: 20, passed: false, created_at: '2026-11-25T08:00:00Z' },
    ],
  });

  test('class-wide work only counts students the broadcast reaches', () => {
    const { items } = buildTeacherWeek({ teacher, rows: rows(), week, today });
    const a1 = items.find((i) => i.sourceId === 'a1');
    // s3 is in the homeroom but not linked to t1, so a teacher broadcast does not reach them
    expect(a1.progress).toEqual({ submitted: 2, total: 2, toReview: 1 });
    expect(a1.status).toBe('pending_review');
  });

  test('personal copies of one task become one activity; other classes and deadline mirrors are left out', () => {
    const { items } = buildTeacherWeek({ teacher, rows: rows(), week, today });
    const essays = items.filter((i) => i.title === 'Essay');
    expect(essays).toHaveLength(1);
    expect(essays[0].progress).toEqual({ submitted: 1, total: 2, toReview: 1 });
    expect(items.some((i) => i.title === 'Other class essay')).toBe(false);
    expect(items.some((i) => i.id === 'event:e2')).toBe(false);
    expect(items.some((i) => i.id === 'event:e3')).toBe(false);
    expect(items.find((i) => i.id === 'event:e1')).toMatchObject({ kind: 'event', time: '10:00' });
    const ids = items.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('challenges are grouped per challenge and due date', () => {
    const { items } = buildTeacherWeek({ teacher, rows: rows(), week, today });
    const ch = items.filter((i) => i.sourceType === 'challenge');
    expect(ch).toHaveLength(1);
    expect(ch[0]).toMatchObject({ kind: 'assessment', title: 'Decimals sprint', status: 'overdue', progress: { submitted: 1, total: 2, toReview: 0 } });
  });

  test('students needing support: overdue work or a topic only failed this week', () => {
    const { support, summary } = buildTeacherWeek({ teacher, rows: rows(), week, today });
    expect(support.map((s) => s.name)).toEqual(['Ben', 'Chen']);
    expect(support.find((s) => s.name === 'Ben').reasons[0]).toBe('1 overdue'); // the challenge
    expect(support.find((s) => s.name === 'Chen').reasons[0]).toMatch(/Ratios/);
    expect(summary).toMatchObject({ studentCount: 3, sessions: 1, assignments: 2, assessments: 2, toReview: 2, needSupport: 2 });
  });

  test('a "To review" filter appears only when something needs review', () => {
    const { filters } = buildTeacherWeek({ teacher, rows: rows(), week, today });
    expect(filters.find((f) => f.key === 'review')).toEqual({ key: 'review', label: 'To review', count: 2 });
    const none = buildTeacherWeek({ teacher, rows: { students }, week, today });
    expect(none.filters.find((f) => f.key === 'review')).toBeUndefined();
  });
});

describe('scope helpers', () => {
  test('teacher classes = homeroom sections + grade/section of linked students', () => {
    const grades = [
      { name: 'Grade 6', sections: [{ name: 'A', classTeacherEmail: 'T@School.org' }, { name: 'B', classTeacherEmail: 'other@school.org' }] },
      { name: 'Grade 5', archived: true, sections: [{ name: 'A', classTeacherEmail: 't@school.org' }] },
    ];
    const linked = [
      { id: 's1', grade: 'Grade 6', section: 'A' },
      { id: 's2', grade: 'Grade 7', section: 'C' },
      { id: 's3', grade: '', section: '' },
      { id: 's4', grade: 'Grade 8', section: 'A', status: 'archived' },
    ];
    const out = teacherClassOptions({ email: 't@school.org' }, grades, linked);
    expect(out.map((c) => c.key)).toEqual(['Grade 6|A', 'Grade 7|C']);
    expect(out[0].homeroom).toBe(true);
    expect(out[1].homeroom).toBe(false);
  });

  test('pickOption: first by default, null for something not in the list', () => {
    const opts = [{ id: 'c1' }, { id: 'c2' }];
    expect(pickOption(opts, undefined, (o) => o.id)).toEqual({ option: { id: 'c1' } });
    expect(pickOption(opts, 'c2', (o) => o.id)).toEqual({ option: { id: 'c2' } });
    expect(pickOption(opts, 'someone-else', (o) => o.id)).toBeNull();
    expect(pickOption([], undefined, (o) => o.id)).toEqual({ none: true });
    expect(pickOption([], 'c1', (o) => o.id)).toBeNull();
  });
});
