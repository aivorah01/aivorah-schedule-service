// GET /schedule/week-at-a-glance through Supertest with the REAL route,
// loaders (services/weekData.js) and builders. Only the edges are faked:
// Firebase token checks and Supabase (an in-memory fake that applies filters).

jest.mock('../../services/supabase', () => require('../helpers/fakeSupabase').createFake());
jest.mock('../../services/notify', () => ({ notifyScheduleEvent: jest.fn() }));
jest.mock('../../services/firebaseAdmin', () => {
  const tokens = {
    'tok-student': 'asha@student.test',
    'tok-parent': 'parent@family.test',
    'tok-lonely-parent': 'nokids@family.test',
    'tok-teacher': 't@school.test',
    'tok-admin': 'admin@school.test',
    'tok-nobody': 'ghost@nowhere.test',
  };
  return {
    auth: () => ({
      verifyIdToken: async (t) => {
        if (!tokens[t]) throw new Error('bad token');
        return { email: tokens[t] };
      },
    }),
  };
});

const request = require('supertest');
const supabase = require('../../services/supabase');
const app = require('../../index');

const URL = '/schedule/week-at-a-glance';
const Q = { weekStart: '2026-11-23', today: '2026-11-26', tz: '-330' };

const users = [
  { id: 's1', name: 'Asha', email: 'asha@student.test', role: 'student', grade: 'Grade 6', section: 'A', curriculum: 'CBSE', school: 'GV', school_id: 'sch1', status: 'active' },
  { id: 's2', name: 'Ben', email: 'ben@student.test', role: 'student', grade: 'Grade 6', section: 'A', curriculum: 'CBSE', school: 'GV', school_id: 'sch1', status: 'active' },
  { id: 's9', name: 'Zed', email: 'zed@student.test', role: 'student', grade: 'Grade 7', section: 'B', curriculum: 'CBSE', school: 'GV', school_id: 'sch1', status: 'active' },
  { id: 'p1', name: 'Parent', email: 'parent@family.test', role: 'parent', status: 'active' },
  { id: 'p2', name: 'No kids', email: 'nokids@family.test', role: 'parent', status: 'active' },
  { id: 't1', name: 'Teacher', email: 't@school.test', role: 'teacher', school: 'GV', school_id: 'sch1', status: 'active' },
  { id: 'adm', name: 'Admin', email: 'admin@school.test', role: 'school_admin', school_id: 'sch1', status: 'active' },
];
const byId = Object.fromEntries(users.map((u) => [u.id, u]));

function tables() {
  return {
    users,
    schools: [{ id: 'sch1', academic_structure: { grades: [{ name: 'Grade 6', sections: [{ name: 'A', classTeacherEmail: 't@school.test' }] }] } }],
    parent_children: [{ parent_email: 'parent@family.test', child_id: 's1', users: byId.s1 }],
    teacher_student: [
      { teacher_id: 't1', student_id: 's1', subject: 'Mathematics', users: byId.s1 },
      { teacher_id: 't1', student_id: 's2', subject: 'Mathematics', users: byId.s2 },
    ],
    assignments: [
      { id: 'a1', title: 'Fractions worksheet', subject: 'Mathematics', due_date: '2026-11-26', type: 'assignment', student_id: null, created_by_id: 't1', created_by_role: 'teacher', curriculum: 'CBSE', grade: 'Grade 6' },
      { id: 'a2', title: 'Asha essay', due_date: '2026-11-27', type: 'assignment', student_id: 's1', created_by_id: 't1', created_by_role: 'teacher' },
      { id: 'a9', title: 'Zed only', due_date: '2026-11-27', type: 'assignment', student_id: 's9', created_by_id: 'tX', created_by_role: 'teacher' },
      { id: 'aOld', title: 'Last week', due_date: '2026-11-18', type: 'assignment', student_id: 's1', created_by_id: 't1', created_by_role: 'teacher' },
    ],
    assignment_submissions: [
      { assignment_id: 'a1', student_id: 's1', status: 'completed', score: 90, ai_feedback: null },
    ],
    challenge_assignments: [],
    challenges: [],
    schedule_events: [
      { id: 'e1', title: 'Fractions worksheet — Assignment due', event_date: '2026-11-26', start_time: '23:59', type: 'deadline', student_id: 'all', created_by: 'teacher', created_by_id: 't1', assignment_id: 'a1' },
      { id: 'e2', title: 'Maths lesson', event_date: '2026-11-25', start_time: '09:00', type: 'lesson', student_id: 'all', created_by: 'teacher', created_by_id: 't1' },
      { id: 'e3', title: 'Zed private', event_date: '2026-11-25', start_time: '09:00', type: 'study', student_id: 's9', created_by: 'student' },
      { id: 'e4', title: 'Other teacher broadcast', event_date: '2026-11-25', start_time: '11:00', type: 'lesson', student_id: 'all', created_by: 'teacher', created_by_id: 'tX' },
    ],
    topic_attempts: [
      { student_id: 's1', topic: 'Decimals', subject: 'Mathematics', score: 45, passed: false, created_at: '2026-11-25T05:00:00Z' },
      { student_id: 's9', topic: 'Algebra', subject: 'Mathematics', score: 10, passed: false, created_at: '2026-11-25T05:00:00Z' },
    ],
  };
}

beforeEach(() => supabase.reset(tables()));

const get = (token, query = {}) => {
  const r = request(app).get(URL).query({ ...Q, ...query });
  return token ? r.set('Authorization', `Bearer ${token}`) : r;
};

test('teacher Calendar and Week share Sunday-based items, scoped updates and no mirrored deadlines', async () => {
  const query = { view: 'teacher-calendar', weekStart: '2026-11-22', classKey: 'Grade 6|A' };
  const teacher = { Authorization: 'Bearer tok-teacher' };
  const first = await get('tok-teacher', query);
  expect(first.status).toBe(200);
  expect(first.body.week).toMatchObject({ start: '2026-11-22', end: '2026-11-28' });
  expect(first.body.items.find(item => item.id === 'event:e2').event).toMatchObject({ title: 'Maths lesson', studentId: 'all' });
  expect(first.body.items.some(item => item.id === 'event:e1' || item.id === 'event:e4')).toBe(false);

  const post = { title: 'Sunday session', date: '2026-11-22', startTime: '09:00', endTime: '10:00', studentId: 's1', creatorEmail: 'admin@school.test' };
  expect((await request(app).post('/schedule/teacher/events').send(post)).status).toBe(401);
  expect((await request(app).post('/schedule/teacher/events').set(teacher).send({ ...post, studentId: 's9' })).status).toBe(403);
  const created = await request(app).post('/schedule/teacher/events').set(teacher).send(post);
  expect(created.status).toBe(200);
  const id = created.body.id;
  expect((await get('tok-teacher', query)).body.items.filter(item => item.sourceId === id)).toHaveLength(1);
  expect((await request(app).patch('/schedule/teacher/events/e4').set(teacher).send({ title: 'Other teacher' })).status).toBe(404);
  expect((await request(app).delete('/schedule/teacher/events/e1').set(teacher)).status).toBe(404);
  expect((await request(app).patch(`/schedule/teacher/events/${id}`).set(teacher).send({ title: 'Updated session', date: '2026-11-23' })).status).toBe(200);
  expect((await get('tok-teacher', query)).body.items.find(item => item.sourceId === id)).toMatchObject({ title: 'Updated session', date: '2026-11-23' });
  expect((await request(app).delete(`/schedule/teacher/events/${id}`).set(teacher)).status).toBe(200);
  expect((await get('tok-teacher', query)).body.items.some(item => item.sourceId === id)).toBe(false);
});

describe('sign-in and roles', () => {
  test('401 without a token', async () => {
    const res = await get(null);
    expect(res.status).toBe(401);
  });

  test('401 with an invalid token', async () => {
    const res = await get('tok-forged');
    expect(res.status).toBe(401);
  });

  test('403 for a valid sign-in with no Aivorah account', async () => {
    expect((await get('tok-nobody')).status).toBe(403);
  });

  test('403 for roles other than student, teacher and parent', async () => {
    const res = await get('tok-admin');
    expect(res.status).toBe(403);
  });

  test('400 for a malformed weekStart', async () => {
    const res = await get('tok-student', { weekStart: '23-11-2026' });
    expect(res.status).toBe(400);
  });
});

describe('student', () => {
  test('gets only their own week, each activity once', async () => {
    const res = await get('tok-student');
    expect(res.status).toBe(200);
    expect(res.body.role).toBe('student');
    expect(res.body.week).toEqual({ start: '2026-11-23', end: '2026-11-29', today: '2026-11-26' });
    const ids = res.body.items.map((i) => i.id);
    expect(ids).toEqual(expect.arrayContaining(['assignment:a1', 'assignment:a2', 'event:e2']));
    expect(ids).not.toContain('event:e1'); // deadline mirror
    expect(ids).not.toContain('assignment:a9'); // someone else's
    expect(ids).not.toContain('event:e3');
    expect(ids).not.toContain('event:e4'); // broadcast from a teacher this student is not linked to
    expect(ids).not.toContain('assignment:aOld');
    expect(res.body.items.find((i) => i.id === 'assignment:a1')).toMatchObject({ status: 'completed', score: 90 });
    expect(res.body.items.find((i) => i.kind === 'practice').title).toBe('Decimals');
  });

  test('a childId or classKey in the request is ignored', async () => {
    const res = await get('tok-student', { childId: 's9', classKey: 'Grade 7|B' });
    expect(res.status).toBe(200);
    expect(res.body.student.id).toBe('s1');
    expect(res.body.items.some((i) => i.id === 'assignment:a9')).toBe(false);
  });
});

describe('parent', () => {
  test('defaults to the linked child and lists only linked children', async () => {
    const res = await get('tok-parent');
    expect(res.status).toBe(200);
    expect(res.body.children).toEqual([{ id: 's1', name: 'Asha', grade: 'Grade 6', section: 'A' }]);
    expect(res.body.student.id).toBe('s1');
    expect(res.body.items.find((i) => i.id === 'assignment:a1').score).toBeNull(); // no scores for parents
  });

  test('403 for a child that is not linked to them', async () => {
    const res = await get('tok-parent', { childId: 's9' });
    expect(res.status).toBe(403);
  });

  test('no linked child → empty week, no data from anyone', async () => {
    const res = await get('tok-lonely-parent');
    expect(res.status).toBe(200);
    expect(res.body.children).toEqual([]);
    expect(res.body.student).toBeNull();
    expect(res.body.items).toEqual([]);
    expect(supabase.callsFor('assignments')).toHaveLength(0);
  });
});

describe('teacher', () => {
  test('defaults to their own class and aggregates it', async () => {
    const res = await get('tok-teacher');
    expect(res.status).toBe(200);
    expect(res.body.classes.map((c) => c.key)).toEqual(['Grade 6|A']);
    expect(res.body.class).toMatchObject({ key: 'Grade 6|A', studentCount: 2 });
    const a1 = res.body.items.find((i) => i.sourceId === 'a1');
    expect(a1.progress).toEqual({ submitted: 1, total: 2, toReview: 1 });
    expect(res.body.items.some((i) => i.id === 'event:e1')).toBe(false);
    expect(res.body.items.some((i) => i.id === 'event:e2')).toBe(true);
    expect(res.body.items.some((i) => i.title === 'Zed only')).toBe(false);
    expect(res.body.support.map((s) => s.name)).toEqual(['Asha']); // failed Decimals
  });

  test('403 for a class that is not theirs', async () => {
    const res = await get('tok-teacher', { classKey: 'Grade 7|B' });
    expect(res.status).toBe(403);
  });
});

test('a database error gives a 500 with a friendly message', async () => {
  const realFrom = supabase.from;
  supabase.from = (table) => {
    if (table !== 'assignments') return realFrom(table);
    const chain = realFrom(table);
    chain.then = (resolve) => Promise.resolve({ data: null, error: { message: 'boom' } }).then(resolve);
    return chain;
  };
  try {
    const res = await get('tok-student');
    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/try again/i);
  } finally {
    supabase.from = realFrom;
  }
});
