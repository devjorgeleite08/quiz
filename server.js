'use strict';
/*
 * Quiz — Curso de Inteligência Cibernética
 * Servidor HTTP (Node.js >= 22.13). Banco: SQLite embutido ou PostgreSQL (DATABASE_URL).
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { openDatabase, isUniqueViolation } = require('./db');
const { gradeText } = require('./grader');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_DAYS = 7;
const ON_VERCEL = !!process.env.VERCEL;
const COOKIE_SECURE = process.env.COOKIE_SECURE === '1' || (ON_VERCEL && process.env.COOKIE_SECURE !== '0');

// Na Vercel a função pode ser congelada logo após a resposta; waitUntil mantém a correção rodando.
let waitUntil = p => p;
if (ON_VERCEL) {
  try { waitUntil = require('@vercel/functions').waitUntil; } catch { /* pacote ausente: segue sem ele */ }
}

let db; // definido em main()
const q1 = (sql, ...p) => db.get(sql, ...p);
const qa = (sql, ...p) => db.all(sql, ...p);
const run = (sql, ...p) => db.run(sql, ...p);
const now = () => new Date().toISOString().slice(0, 19).replace('T', ' ');

// ---------------------------------------------------------------- Senhas e sessões
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}
function checkPassword(pw, stored) {
  const [saltHex, hashHex] = String(stored).split(':');
  if (!saltHex || !hashHex) return false;
  const hash = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), 64);
  return crypto.timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
}
const sha = s => crypto.createHash('sha256').update(s).digest('hex');

async function ensureAdmin() {
  if (await q1(`SELECT id FROM users WHERE role = 'admin' LIMIT 1`)) return;
  const username = process.env.ADMIN_USER || 'admin';
  const password = process.env.ADMIN_PASSWORD || 'admin123';
  try {
    await run(`INSERT INTO users (name, username, password_hash, role, must_change_password, created_at) VALUES (?,?,?,?,1,?)`,
      'Administrador Geral', username, hashPassword(password), 'admin', now());
  } catch (e) {
    if (isUniqueViolation(e)) return; // outra instância criou a conta ao mesmo tempo
    throw e;
  }
  console.log(`Conta inicial criada → usuário: ${username} | senha: ${process.env.ADMIN_PASSWORD ? '(definida em ADMIN_PASSWORD)' : password} (troca obrigatória no 1º acesso)`);
}

// ---------------------------------------------------------------- Utilidades HTTP
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = msg => new HttpError(400, msg);

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}
function readJson(req) {
  // Na Vercel o corpo pode já ter sido lido pela plataforma e estar em req.body.
  if (req.readableEnded && req.body !== undefined) {
    try {
      const b = req.body;
      if (Buffer.isBuffer(b)) return Promise.resolve(b.length ? JSON.parse(b.toString('utf8')) : {});
      if (typeof b === 'string') return Promise.resolve(b ? JSON.parse(b) : {});
      return Promise.resolve(b && typeof b === 'object' ? b : {});
    } catch { return Promise.reject(bad('JSON inválido.')); }
  }
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > 1_000_000) { reject(new HttpError(413, 'Conteúdo muito grande.')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(bad('JSON inválido.')); }
    });
    req.on('error', reject);
  });
}
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function sessionCookie(token, maxAge) {
  return `sid=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}${COOKIE_SECURE ? '; Secure' : ''}`;
}
async function currentUser(req) {
  const token = parseCookies(req).sid;
  if (!token) return null;
  const row = await q1(`SELECT u.*, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`, sha(token));
  if (!row || Number(row.expires_at) < Date.now() || !row.active) return null;
  return row;
}
const publicUser = u => ({ id: u.id, name: u.name, username: u.username, role: u.role, active: !!u.active, mustChangePassword: !!u.must_change_password });
const str = (v, max = 5000) => String(v ?? '').trim().slice(0, max);
const lines = v => (Array.isArray(v) ? v : String(v || '').split('\n')).map(s => str(s, 500)).filter(Boolean);
const userByName = username => q1(`SELECT * FROM users WHERE lower(username) = lower(?)`, username);

// Limite simples de tentativas de login
const loginAttempts = new Map();
function checkRate(key) {
  const t = Date.now();
  const rec = loginAttempts.get(key) || { n: 0, t };
  if (t - rec.t > 15 * 60 * 1000) { rec.n = 0; rec.t = t; }
  rec.n++; loginAttempts.set(key, rec);
  if (rec.n > 10) throw new HttpError(429, 'Muitas tentativas. Aguarde alguns minutos e tente novamente.');
}

// ---------------------------------------------------------------- Regras de quiz
function rowToQuestion(r, withKey = true) {
  const q = { id: r.id, position: r.position, type: r.type, prompt: r.prompt, points: r.points, options: JSON.parse(r.options || '[]') };
  if (withKey) {
    q.answerKey = r.answer_key;
    q.concepts = JSON.parse(r.concepts || '[]');
    q.synonyms = JSON.parse(r.synonyms || '[]');
    q.correctIndex = r.correct_index;
    q.problems = questionProblems(q);
  }
  return q;
}
function questionProblems(q) {
  const p = [];
  if (!q.prompt) p.push('Informe o enunciado.');
  if (!(q.points > 0)) p.push('Informe os pontos (maior que zero).');
  if (q.type === 'text') {
    if (!q.answerKey) p.push('Informe o gabarito.');
    if (!q.concepts.length) p.push('Informe ao menos um conceito essencial.');
  } else {
    if (q.options.length < 2) p.push('Cadastre pelo menos duas alternativas.');
    if (!(Number.isInteger(q.correctIndex) && q.correctIndex >= 0 && q.correctIndex < q.options.length)) p.push('Marque exatamente uma alternativa correta.');
  }
  return p;
}
async function ownedQuiz(id, user) {
  const quiz = await q1(`SELECT * FROM quizzes WHERE id = ?`, Number(id));
  if (!quiz || quiz.owner_id !== user.id) throw new HttpError(404, 'Quiz não encontrado.');
  return quiz;
}
const getQuiz = id => q1(`SELECT * FROM quizzes WHERE id = ?`, id);
async function quizSummary(qz) {
  const nq = await q1(`SELECT COUNT(*) AS n, COALESCE(SUM(points),0) AS pts FROM questions WHERE quiz_id = ?`, qz.id);
  const np = await q1(`SELECT COUNT(*) AS n, COUNT(finished_at) AS f FROM participants WHERE quiz_id = ?`, qz.id);
  return {
    id: qz.id, title: qz.title, description: qz.description, status: qz.status, code: qz.code,
    createdAt: qz.created_at, publishedAt: qz.published_at, closedAt: qz.closed_at,
    questionCount: Number(nq.n), totalPoints: Number(nq.pts), participantCount: Number(np.n), finishedCount: Number(np.f),
  };
}
const countParticipants = async quizId => Number((await q1(`SELECT COUNT(*) AS n FROM participants WHERE quiz_id = ?`, quizId)).n);
function parseQuestionInput(b) {
  const type = b.type === 'mc' ? 'mc' : 'text';
  const points = Number(b.points);
  const q = {
    type, prompt: str(b.prompt), points: Number.isFinite(points) ? Math.round(points * 100) / 100 : 0,
    answerKey: '', concepts: [], synonyms: [], options: [], correctIndex: null,
  };
  if (!q.prompt) throw bad('Informe o enunciado da pergunta.');
  if (!(q.points > 0) || q.points > 1000) throw bad('Os pontos devem ser um número maior que zero.');
  if (type === 'text') {
    q.answerKey = str(b.answerKey);
    q.concepts = lines(b.concepts);
    q.synonyms = lines(b.synonyms);
  } else {
    q.options = (Array.isArray(b.options) ? b.options : []).map(o => str(o, 1000)).filter(Boolean);
    if (q.options.length < 2) throw bad('Cadastre pelo menos duas alternativas preenchidas.');
    const ci = b.correctIndex === null || b.correctIndex === undefined || b.correctIndex === '' ? null : Number(b.correctIndex);
    q.correctIndex = Number.isInteger(ci) && ci >= 0 && ci < q.options.length ? ci : null;
  }
  return q;
}
async function newCode() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  for (;;) {
    let c = '';
    for (const b of crypto.randomBytes(8)) c += alphabet[b % alphabet.length];
    if (!(await q1(`SELECT 1 AS x FROM quizzes WHERE code = ?`, c))) return c;
  }
}

// ---------------------------------------------------------------- Ranking
async function buildResults(quiz) {
  const questions = (await qa(`SELECT * FROM questions WHERE quiz_id = ? ORDER BY position`, quiz.id)).map(r => rowToQuestion(r));
  const maxTotal = questions.reduce((s, q) => s + q.points, 0);
  const participants = await qa(`SELECT * FROM participants WHERE quiz_id = ? ORDER BY started_at, id`, quiz.id);
  const answers = await qa(`SELECT a.* FROM answers a JOIN participants p ON p.id = a.participant_id WHERE p.quiz_id = ?`, quiz.id);
  const byPart = new Map();
  for (const a of answers) {
    if (!byPart.has(a.participant_id)) byPart.set(a.participant_id, {});
    byPart.get(a.participant_id)[a.question_id] = {
      id: a.id, textAnswer: a.text_answer, optionIndex: a.option_index, score: a.score, autoScore: a.auto_score,
      maxPoints: a.max_points, status: a.status, grader: a.grader, justification: a.justification,
      reviewed: !!a.reviewed, createdAt: a.created_at,
    };
  }
  const rows = participants.map(p => {
    const ans = byPart.get(p.id) || {};
    const total = Object.values(ans).reduce((s, a) => s + (a.score || 0), 0);
    return {
      participantId: p.id, name: p.name, startedAt: p.started_at, finishedAt: p.finished_at,
      answered: Object.keys(ans).length, pending: Object.values(ans).filter(a => a.status === 'pending').length,
      total: Math.round(total * 100) / 100, maxTotal, answers: ans,
    };
  });
  rows.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'pt-BR'));
  // Posição com empates: alunos com a mesma pontuação ocupam a mesma posição (1, 1, 3...)
  rows.forEach((r, i) => { r.position = i > 0 && r.total === rows[i - 1].total ? rows[i - 1].position : i + 1; });
  return { quiz: await quizSummary(quiz), questions, ranking: rows };
}

// ---------------------------------------------------------------- Fila de correção
const queue = [];
const queued = new Map(); // answerId -> promessa da correção (evita duplicar)
let workers = 0;
function enqueue(answerId) {
  if (queued.has(answerId)) return queued.get(answerId);
  let done;
  const p = new Promise(r => { done = r; });
  queued.set(answerId, p);
  queue.push({ id: answerId, done });
  pump();
  return p;
}
function pump() {
  while (workers < 3 && queue.length) {
    const { id, done } = queue.shift();
    workers++;
    gradeOne(id).catch(e => console.error('[correção]', e)).finally(() => { workers--; queued.delete(id); done(); pump(); });
  }
}
// Retoma correções que ficaram pendentes (servidor reiniciado ou função congelada no meio).
async function resumePending(quizId, olderThanMs = 0) {
  const limit = new Date(Date.now() - olderThanMs).toISOString().slice(0, 19).replace('T', ' ');
  const rows = quizId
    ? await qa(`SELECT a.id FROM answers a JOIN participants p ON p.id = a.participant_id WHERE p.quiz_id = ? AND a.status = 'pending' AND a.created_at <= ?`, quizId, limit)
    : await qa(`SELECT id FROM answers WHERE status = 'pending' AND created_at <= ?`, limit);
  return Promise.all(rows.map(r => enqueue(r.id)));
}
async function gradeOne(answerId) {
  const a = await q1(`SELECT * FROM answers WHERE id = ?`, answerId);
  if (!a || a.status !== 'pending') return;
  const qr = await q1(`SELECT * FROM questions WHERE id = ?`, a.question_id);
  if (!qr) return;
  const q = { prompt: qr.prompt, points: qr.points, answer_key: qr.answer_key, concepts: JSON.parse(qr.concepts), synonyms: JSON.parse(qr.synonyms) };
  const r = await gradeText(q, a.text_answer || '');
  await run(`UPDATE answers SET auto_score = ?, score = CASE WHEN reviewed = 1 THEN score ELSE ? END, status = 'graded', grader = ?, justification = CASE WHEN reviewed = 1 THEN justification ELSE ? END WHERE id = ?`,
    r.score, r.score, r.grader, r.justification, answerId);
}

// ---------------------------------------------------------------- Fluxo do aluno
async function studentState(p, t = db) {
  const quiz = await t.get(`SELECT * FROM quizzes WHERE id = ?`, p.quiz_id);
  const qs = await t.all(`SELECT * FROM questions WHERE quiz_id = ? ORDER BY position`, quiz.id);
  const done = new Set((await t.all(`SELECT question_id FROM answers WHERE participant_id = ?`, p.id)).map(r => r.question_id));
  const nextIdx = qs.findIndex(q => !done.has(q.id));
  const base = { quizTitle: quiz.title, name: p.name, total: qs.length };
  if (nextIdx === -1) return { ...base, finished: true };
  if (quiz.status !== 'published') return { ...base, closed: true, finished: false };
  return { ...base, finished: false, index: nextIdx + 1, question: rowToQuestion(qs[nextIdx], false) };
}

// ---------------------------------------------------------------- Rotas
const routes = [];
const route = (method, pattern, handler, auth = null) => routes.push({ method, re: new RegExp(`^${pattern}$`), handler, auth });

// Autenticação
route('POST', '/api/auth/login', async (req, res) => {
  const b = await readJson(req);
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  checkRate(`${ip}|${str(b.username, 100).toLowerCase()}`);
  const u = await userByName(str(b.username, 100));
  if (!u || !checkPassword(String(b.password || ''), u.password_hash)) throw new HttpError(401, 'Usuário ou senha incorretos.');
  if (!u.active) throw new HttpError(403, 'Esta conta está desativada. Procure o Administrador Geral.');
  const token = crypto.randomBytes(32).toString('hex');
  await run(`DELETE FROM sessions WHERE expires_at < ?`, Date.now());
  await run(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?,?,?)`, sha(token), u.id, Date.now() + SESSION_DAYS * 864e5);
  send(res, 200, { user: publicUser(u) }, { 'Set-Cookie': sessionCookie(token, SESSION_DAYS * 86400) });
});
route('POST', '/api/auth/logout', async (req, res) => {
  const token = parseCookies(req).sid;
  if (token) await run(`DELETE FROM sessions WHERE token_hash = ?`, sha(token));
  send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
});
route('GET', '/api/auth/me', async (req, res, m, user) => send(res, 200, { user: publicUser(user) }), 'any');
route('POST', '/api/auth/password', async (req, res, m, user) => {
  const b = await readJson(req);
  if (!checkPassword(String(b.currentPassword || ''), user.password_hash)) throw bad('A senha atual está incorreta.');
  const np = String(b.newPassword || '');
  if (np.length < 8) throw bad('A nova senha deve ter pelo menos 8 caracteres.');
  if (np === String(b.currentPassword)) throw bad('A nova senha deve ser diferente da atual.');
  await run(`UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?`, hashPassword(np), user.id);
  send(res, 200, { ok: true });
}, 'any');

// Gerenciar professores (Administrador Geral)
route('GET', '/api/admin/teachers', async (req, res) => {
  const rows = await qa(`SELECT u.*, (SELECT COUNT(*) FROM quizzes q WHERE q.owner_id = u.id) AS quiz_count FROM users u WHERE role = 'teacher' ORDER BY name`);
  send(res, 200, { teachers: rows.map(u => ({ ...publicUser(u), quizCount: Number(u.quiz_count), createdAt: u.created_at })) });
}, 'admin');
route('POST', '/api/admin/teachers', async (req, res) => {
  const b = await readJson(req);
  const name = str(b.name, 120), username = str(b.username, 60), password = String(b.password || '');
  if (!name) throw bad('Informe o nome do professor.');
  if (!/^[a-zA-Z0-9._-]{3,60}$/.test(username)) throw bad('O usuário deve ter de 3 a 60 caracteres (letras, números, ponto, hífen ou sublinhado).');
  if (password.length < 8) throw bad('A senha inicial deve ter pelo menos 8 caracteres.');
  if (await userByName(username)) throw bad('Este nome de usuário já está em uso.');
  const r = await q1(`INSERT INTO users (name, username, password_hash, role, must_change_password, created_at) VALUES (?,?,?,'teacher',?,?) RETURNING id`,
    name, username, hashPassword(password), b.mustChangePassword === false ? 0 : 1, now());
  send(res, 201, { teacher: publicUser(await q1(`SELECT * FROM users WHERE id = ?`, r.id)) });
}, 'admin');
route('PUT', '/api/admin/teachers/(\\d+)', async (req, res, m) => {
  const t = await q1(`SELECT * FROM users WHERE id = ? AND role = 'teacher'`, Number(m[1]));
  if (!t) throw new HttpError(404, 'Professor não encontrado.');
  const b = await readJson(req);
  const name = b.name !== undefined ? str(b.name, 120) : t.name;
  const username = b.username !== undefined ? str(b.username, 60) : t.username;
  if (!name) throw bad('Informe o nome do professor.');
  if (!/^[a-zA-Z0-9._-]{3,60}$/.test(username)) throw bad('Usuário inválido.');
  if (await q1(`SELECT 1 AS x FROM users WHERE lower(username) = lower(?) AND id <> ?`, username, t.id)) throw bad('Este nome de usuário já está em uso.');
  if (b.password && String(b.password).length < 8) throw bad('A nova senha deve ter pelo menos 8 caracteres.');
  const active = b.active === undefined ? t.active : (b.active ? 1 : 0);
  await db.tx(async x => {
    await x.run(`UPDATE users SET name = ?, username = ?, active = ? WHERE id = ?`, name, username, active, t.id);
    if (b.password) {
      await x.run(`UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?`, hashPassword(String(b.password)), t.id);
      await x.run(`DELETE FROM sessions WHERE user_id = ?`, t.id);
    }
    if (!active) await x.run(`DELETE FROM sessions WHERE user_id = ?`, t.id);
  });
  send(res, 200, { teacher: publicUser(await q1(`SELECT * FROM users WHERE id = ?`, t.id)) });
}, 'admin');

// Quizzes do professor
route('GET', '/api/quizzes', async (req, res, m, user) => {
  const rows = await qa(`SELECT * FROM quizzes WHERE owner_id = ? ORDER BY created_at DESC, id DESC`, user.id);
  send(res, 200, { quizzes: await Promise.all(rows.map(quizSummary)) });
}, 'any');
route('POST', '/api/quizzes', async (req, res, m, user) => {
  const b = await readJson(req);
  const title = str(b.title, 200);
  if (!title) throw bad('Informe o título do quiz.');
  const r = await q1(`INSERT INTO quizzes (owner_id, title, description, code, created_at) VALUES (?,?,?,?,?) RETURNING id`,
    user.id, title, str(b.description, 1000), await newCode(), now());
  send(res, 201, { quiz: await quizSummary(await getQuiz(r.id)) });
}, 'any');
route('GET', '/api/quizzes/(\\d+)', async (req, res, m, user) => {
  const quiz = await ownedQuiz(m[1], user);
  const questions = (await qa(`SELECT * FROM questions WHERE quiz_id = ? ORDER BY position`, quiz.id)).map(r => rowToQuestion(r));
  send(res, 200, { quiz: await quizSummary(quiz), questions });
}, 'any');
route('PUT', '/api/quizzes/(\\d+)', async (req, res, m, user) => {
  const quiz = await ownedQuiz(m[1], user);
  const b = await readJson(req);
  const title = b.title !== undefined ? str(b.title, 200) : quiz.title;
  if (!title) throw bad('Informe o título do quiz.');
  const description = b.description !== undefined ? str(b.description, 1000) : quiz.description;
  await run(`UPDATE quizzes SET title = ?, description = ? WHERE id = ?`, title, description, quiz.id);
  send(res, 200, { quiz: await quizSummary(await getQuiz(quiz.id)) });
}, 'any');
route('DELETE', '/api/quizzes/(\\d+)', async (req, res, m, user) => {
  const quiz = await ownedQuiz(m[1], user);
  if (await countParticipants(quiz.id)) throw bad('Este quiz já tem respostas de alunos e não pode ser excluído. Você pode encerrá-lo.');
  await run(`DELETE FROM quizzes WHERE id = ?`, quiz.id);
  send(res, 200, { ok: true });
}, 'any');

function assertDraft(status) {
  if (status !== 'draft') throw bad('As perguntas só podem ser alteradas enquanto o quiz está em rascunho.');
}
route('POST', '/api/quizzes/(\\d+)/questions', async (req, res, m, user) => {
  const quiz = await ownedQuiz(m[1], user); assertDraft(quiz.status);
  const q = parseQuestionInput(await readJson(req));
  const pos = Number((await q1(`SELECT COALESCE(MAX(position),0)+1 AS p FROM questions WHERE quiz_id = ?`, quiz.id)).p);
  const r = await q1(`INSERT INTO questions (quiz_id, position, type, prompt, points, answer_key, concepts, synonyms, options, correct_index) VALUES (?,?,?,?,?,?,?,?,?,?) RETURNING id`,
    quiz.id, pos, q.type, q.prompt, q.points, q.answerKey, JSON.stringify(q.concepts), JSON.stringify(q.synonyms), JSON.stringify(q.options), q.correctIndex);
  send(res, 201, { question: rowToQuestion(await q1(`SELECT * FROM questions WHERE id = ?`, r.id)) });
}, 'any');
async function ownedQuestion(id, user) {
  const r = await q1(`SELECT q.*, z.owner_id, z.status AS quiz_status FROM questions q JOIN quizzes z ON z.id = q.quiz_id WHERE q.id = ?`, Number(id));
  if (!r || r.owner_id !== user.id) throw new HttpError(404, 'Pergunta não encontrada.');
  return r;
}
route('PUT', '/api/questions/(\\d+)', async (req, res, m, user) => {
  const r = await ownedQuestion(m[1], user); assertDraft(r.quiz_status);
  const q = parseQuestionInput(await readJson(req));
  await run(`UPDATE questions SET type=?, prompt=?, points=?, answer_key=?, concepts=?, synonyms=?, options=?, correct_index=? WHERE id = ?`,
    q.type, q.prompt, q.points, q.answerKey, JSON.stringify(q.concepts), JSON.stringify(q.synonyms), JSON.stringify(q.options), q.correctIndex, r.id);
  send(res, 200, { question: rowToQuestion(await q1(`SELECT * FROM questions WHERE id = ?`, r.id)) });
}, 'any');
route('DELETE', '/api/questions/(\\d+)', async (req, res, m, user) => {
  const r = await ownedQuestion(m[1], user); assertDraft(r.quiz_status);
  await db.tx(async x => {
    await x.run(`DELETE FROM questions WHERE id = ?`, r.id);
    const rest = await x.all(`SELECT id FROM questions WHERE quiz_id = ? ORDER BY position`, r.quiz_id);
    for (let i = 0; i < rest.length; i++) await x.run(`UPDATE questions SET position = ? WHERE id = ?`, i + 1, rest[i].id);
  });
  send(res, 200, { ok: true });
}, 'any');
route('POST', '/api/quizzes/(\\d+)/reorder', async (req, res, m, user) => {
  const quiz = await ownedQuiz(m[1], user); assertDraft(quiz.status);
  const b = await readJson(req);
  const ids = (await qa(`SELECT id FROM questions WHERE quiz_id = ?`, quiz.id)).map(r => r.id);
  const order = (Array.isArray(b.order) ? b.order : []).map(Number);
  if (order.length !== ids.length || !ids.every(id => order.includes(id))) throw bad('Ordem inválida.');
  await db.tx(async x => { for (let i = 0; i < order.length; i++) await x.run(`UPDATE questions SET position = ? WHERE id = ?`, i + 1, order[i]); });
  send(res, 200, { ok: true });
}, 'any');

route('POST', '/api/quizzes/(\\d+)/(publish|close|reopen|unpublish)', async (req, res, m, user) => {
  const quiz = await ownedQuiz(m[1], user);
  const action = m[2];
  if (action === 'publish') {
    if (quiz.status !== 'draft') throw bad('Este quiz já foi publicado.');
    const qs = (await qa(`SELECT * FROM questions WHERE quiz_id = ? ORDER BY position`, quiz.id)).map(r => rowToQuestion(r));
    if (!qs.length) throw bad('Adicione pelo menos uma pergunta antes de publicar.');
    const issues = qs.filter(q => q.problems.length).map(q => `Pergunta ${q.position}: ${q.problems.join(' ')}`);
    if (issues.length) throw bad(`Corrija antes de publicar — ${issues.join(' | ')}`);
    await run(`UPDATE quizzes SET status='published', published_at=?, closed_at=NULL WHERE id = ?`, now(), quiz.id);
  } else if (action === 'close') {
    if (quiz.status !== 'published') throw bad('Só é possível encerrar um quiz publicado.');
    await run(`UPDATE quizzes SET status='closed', closed_at=? WHERE id = ?`, now(), quiz.id);
  } else if (action === 'reopen') {
    if (quiz.status !== 'closed') throw bad('Só é possível reabrir um quiz encerrado.');
    await run(`UPDATE quizzes SET status='published', closed_at=NULL WHERE id = ?`, quiz.id);
  } else if (action === 'unpublish') {
    if (quiz.status === 'draft') throw bad('O quiz já está em rascunho.');
    if (await countParticipants(quiz.id)) throw bad('Já há alunos participando; não é possível voltar para rascunho.');
    await run(`UPDATE quizzes SET status='draft', published_at=NULL, closed_at=NULL WHERE id = ?`, quiz.id);
  }
  send(res, 200, { quiz: await quizSummary(await getQuiz(quiz.id)) });
}, 'any');

// Resultados, revisão de notas e ranking
route('GET', '/api/quizzes/(\\d+)/results', async (req, res, m, user) => {
  const quiz = await ownedQuiz(m[1], user);
  // Correções paradas há mais de 1 minuto são retomadas em segundo plano.
  waitUntil(resumePending(quiz.id, 60_000).catch(e => console.error('[correção]', e)));
  send(res, 200, await buildResults(quiz));
}, 'any');
async function ownedAnswer(id, user) {
  const a = await q1(`SELECT a.*, q.type, q.points, z.owner_id FROM answers a JOIN questions q ON q.id = a.question_id JOIN quizzes z ON z.id = q.quiz_id WHERE a.id = ?`, Number(id));
  if (!a || a.owner_id !== user.id) throw new HttpError(404, 'Resposta não encontrada.');
  return a;
}
route('PUT', '/api/answers/(\\d+)', async (req, res, m, user) => {
  const a = await ownedAnswer(m[1], user);
  if (a.type !== 'text') throw bad('Apenas respostas escritas podem ter a nota revisada.');
  const b = await readJson(req);
  if (b.restore) {
    if (a.auto_score === null) throw bad('Ainda não há nota automática para restaurar.');
    await run(`UPDATE answers SET score = auto_score, reviewed = 0 WHERE id = ?`, a.id);
  } else {
    const s = Number(b.score);
    if (b.score === '' || !Number.isFinite(s) || s < 0 || s > a.max_points) throw bad(`A nota deve estar entre 0 e ${a.max_points}.`);
    const just = b.justification !== undefined ? str(b.justification, 600) : a.justification;
    await run(`UPDATE answers SET score = ?, reviewed = 1, status = 'graded', justification = ? WHERE id = ?`, Math.round(s * 100) / 100, just, a.id);
  }
  send(res, 200, { ok: true });
}, 'any');
route('POST', '/api/answers/(\\d+)/regrade', async (req, res, m, user) => {
  const a = await ownedAnswer(m[1], user);
  if (a.type !== 'text') throw bad('Apenas respostas escritas são corrigidas novamente.');
  await run(`UPDATE answers SET status = 'pending', reviewed = 0 WHERE id = ?`, a.id);
  await gradeOne(a.id);
  send(res, 200, { ok: true });
}, 'any');
route('DELETE', '/api/participants/(\\d+)', async (req, res, m, user) => {
  const p = await q1(`SELECT p.*, z.owner_id FROM participants p JOIN quizzes z ON z.id = p.quiz_id WHERE p.id = ?`, Number(m[1]));
  if (!p || p.owner_id !== user.id) throw new HttpError(404, 'Participação não encontrada.');
  await run(`DELETE FROM participants WHERE id = ?`, p.id);
  send(res, 200, { ok: true });
}, 'any');

// API pública do aluno (nunca expõe gabaritos nem ranking)
route('GET', '/api/public/quiz/([a-z0-9]+)', async (req, res, m) => {
  const quiz = await q1(`SELECT * FROM quizzes WHERE code = ?`, m[1]);
  if (!quiz || quiz.status === 'draft') throw new HttpError(404, 'Quiz não encontrado. Confira o link com o professor.');
  const n = Number((await q1(`SELECT COUNT(*) AS n FROM questions WHERE quiz_id = ?`, quiz.id)).n);
  send(res, 200, { title: quiz.title, description: quiz.description, status: quiz.status, total: n });
});
route('POST', '/api/public/quiz/([a-z0-9]+)/start', async (req, res, m) => {
  const quiz = await q1(`SELECT * FROM quizzes WHERE code = ?`, m[1]);
  if (!quiz || quiz.status === 'draft') throw new HttpError(404, 'Quiz não encontrado.');
  if (quiz.status !== 'published') throw new HttpError(403, 'Este quiz foi encerrado e não aceita novas respostas.');
  const b = await readJson(req);
  const name = str(b.name, 80).replace(/\s+/g, ' ');
  if (name.length < 2) throw bad('Informe seu nome.');
  const token = crypto.randomBytes(24).toString('hex');
  const r = await q1(`INSERT INTO participants (quiz_id, name, token, started_at) VALUES (?,?,?,?) RETURNING id`, quiz.id, name, token, now());
  send(res, 201, { token, state: await studentState(await q1(`SELECT * FROM participants WHERE id = ?`, r.id)) });
});
async function participantByToken(token) {
  const p = await q1(`SELECT * FROM participants WHERE token = ?`, token);
  if (!p) throw new HttpError(404, 'Sessão não encontrada. Abra o link do quiz novamente.');
  return p;
}
route('GET', '/api/public/session/([a-f0-9]{48})', async (req, res, m) => {
  send(res, 200, await studentState(await participantByToken(m[1])));
});
route('POST', '/api/public/session/([a-f0-9]{48})/answer', async (req, res, m) => {
  const p = await participantByToken(m[1]);
  const b = await readJson(req);
  const qid = Number(b.questionId);
  let gradeLater = null;
  try {
    await db.tx(async x => {
      // Envio repetido da mesma pergunta (clique duplo, nova tentativa de rede): ignora e devolve o estado atual.
      if (await x.get(`SELECT 1 AS x FROM answers WHERE participant_id = ? AND question_id = ?`, p.id, qid)) return;
      const st = await studentState(p, x);
      if (st.finished) return;
      if (st.closed) throw new HttpError(403, 'Este quiz foi encerrado pelo professor e não aceita novas respostas.');
      if (st.question.id !== qid) return; // fora de ordem: apenas devolve a pergunta atual
      const qr = await x.get(`SELECT * FROM questions WHERE id = ?`, qid);
      if (qr.type === 'mc') {
        const opts = JSON.parse(qr.options);
        const oi = Number(b.optionIndex);
        if (b.optionIndex === null || b.optionIndex === '' || !Number.isInteger(oi) || oi < 0 || oi >= opts.length) throw bad('Selecione uma alternativa.');
        const ok = oi === qr.correct_index;
        const score = ok ? qr.points : 0;
        await x.run(`INSERT INTO answers (participant_id, question_id, option_index, max_points, auto_score, score, status, grader, justification, created_at) VALUES (?,?,?,?,?,?, 'graded', 'gabarito', ?, ?)`,
          p.id, qid, oi, qr.points, score, score, ok ? 'Alternativa correta.' : 'Alternativa incorreta.', now());
      } else {
        const text = str(b.text, 5000);
        if (!text) throw bad('Escreva sua resposta antes de enviar.');
        const r = await x.get(`INSERT INTO answers (participant_id, question_id, text_answer, max_points, created_at) VALUES (?,?,?,?,?) RETURNING id`, p.id, qid, text, qr.points, now());
        gradeLater = r.id;
      }
      if ((await studentState(p, x)).finished) await x.run(`UPDATE participants SET finished_at = ? WHERE id = ?`, now(), p.id);
    });
  } catch (e) {
    if (!isUniqueViolation(e)) throw e; // envio simultâneo duplicado: o primeiro já foi salvo
    gradeLater = null;
  }
  if (gradeLater) waitUntil(enqueue(gradeLater));
  send(res, 200, await studentState(p));
});

route('GET', '/api/health', async (req, res) => { await q1('SELECT 1 AS ok'); send(res, 200, { ok: true }); });

// ---------------------------------------------------------------- Arquivos estáticos
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png' };
function serveFile(res, file) {
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Não encontrado'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
};

// Inicialização (uma vez por processo/instância). Se falhar, tenta de novo na próxima requisição.
let readyPromise = null;
function ready() {
  if (!readyPromise) {
    readyPromise = (async () => {
      if (ON_VERCEL && !process.env.DATABASE_URL) {
        throw new Error('DATABASE_URL não definida. Na Vercel conecte um PostgreSQL (ex.: Neon em Storage) ao projeto.');
      }
      db = await openDatabase();
      await ensureAdmin();
    })().catch(e => { readyPromise = null; throw e; });
  }
  return readyPromise;
}

async function handler(req, res) {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  const url = new URL(req.url, 'http://localhost');
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch { pathname = '/'; }
  // Rewrite da Vercel: /api/qualquer/coisa → /api/index?path=qualquer/coisa
  if (pathname === '/api/index' && url.searchParams.has('path')) pathname = '/api/' + url.searchParams.get('path');
  try {
    if (pathname.startsWith('/api/')) {
      try { await ready(); } catch (e) { console.error('Falha ao iniciar:', e); throw new HttpError(503, 'Servidor indisponível: banco de dados não configurado ou inacessível.'); }
    }
    if (pathname.startsWith('/api/')) {
      if (!['GET', 'DELETE'].includes(req.method) && !String(req.headers['content-type'] || '').includes('application/json')) {
        throw new HttpError(415, 'Envie os dados em JSON.');
      }
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = pathname.match(r.re);
        if (!m) continue;
        let user = null;
        if (r.auth) {
          user = await currentUser(req);
          if (!user) throw new HttpError(401, 'Faça login para continuar.');
          if (r.auth === 'admin' && user.role !== 'admin') throw new HttpError(403, 'Acesso restrito ao Administrador Geral.');
          if (user.must_change_password && !['/api/auth/me', '/api/auth/password'].includes(pathname)) throw new HttpError(403, 'Troque sua senha para continuar.');
        }
        return await r.handler(req, res, m, user);
      }
      throw new HttpError(404, 'Rota não encontrada.');
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Método não permitido.');
    if (/^\/q\/[a-z0-9]+\/?$/.test(pathname)) return serveFile(res, path.join(PUBLIC_DIR, 'aluno.html'));
    if (pathname === '/' || pathname === '/painel') return serveFile(res, path.join(PUBLIC_DIR, 'index.html'));
    const file = path.normalize(path.join(PUBLIC_DIR, pathname));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(404, 'Não encontrado.');
    return serveFile(res, file);
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    if (!res.headersSent) send(res, status, { error: status === 500 ? 'Erro interno. Tente novamente.' : e.message });
  }
}

async function main() {
  await ready();
  // Retoma correções pendentes (ex.: servidor reiniciado no meio de uma correção)
  resumePending().catch(e => console.error('[correção]', e));
  const server = http.createServer(handler);
  server.listen(PORT, () => {
    console.log(`Quiz — Curso de Inteligência Cibernética rodando em http://localhost:${PORT}`);
    console.log(`Banco de dados: ${db.describe}`);
    console.log(`Correção de respostas escritas: ${process.env.ANTHROPIC_API_KEY ? 'IA (Claude) com heurística de reserva' : 'heurística de conceitos (defina ANTHROPIC_API_KEY para usar IA)'}`);
  });
}
module.exports = { handler, ready };

// Execução direta (npm start, Docker, Render). Na Vercel quem chama é api/index.js.
if (require.main === module) {
  main().catch(e => { console.error('Falha ao iniciar:', e); process.exit(1); });
}
