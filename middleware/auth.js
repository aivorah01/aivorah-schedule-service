// Week at a Glance needs to know who is asking: the caller's Firebase ID token
// (Authorization: Bearer <token>) decides the user, never an id or email in
// the request. The users row (role, school, class) is loaded by the token's
// email. Same check as aivorah-attendance-service middleware/auth.js.
//
// Needs FIREBASE_SERVICE_ACCOUNT_B64 (same value as the other services).
const firebaseAdmin = require('../services/firebaseAdmin');
const supabase = require('../services/supabase');

async function requireUser(req, res, next) {
  const match = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  if (!match) return res.status(401).json({ error: 'Sign in required' });
  if (!firebaseAdmin) return res.status(500).json({ error: 'Sign-in is not configured on this server' });

  let decoded;
  try {
    decoded = await firebaseAdmin.auth().verifyIdToken(match[1]);
  } catch {
    return res.status(401).json({ error: 'Invalid or expired sign-in' });
  }
  if (!decoded.email) return res.status(401).json({ error: 'Sign-in has no email' });

  const { data: user, error } = await supabase
    .from('users')
    .select('id, role, school, school_id, email, name, grade, section, curriculum, status')
    .eq('email', decoded.email.toLowerCase())
    .maybeSingle();
  if (error) return res.status(500).json({ error: 'Could not load your account' });
  if (!user) return res.status(403).json({ error: 'No Aivorah account for this sign-in' });
  if (user.status === 'blocked') return res.status(403).json({ error: 'This account is blocked' });

  req.user = user;
  next();
}

module.exports = { requireUser };
