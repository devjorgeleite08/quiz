'use strict';
/* Teste ponta a ponta do fluxo completo via API (servidor em banco temporário). */
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const assert = require('node:assert/strict');

const PORT = 3999;
const BASE = `http://localhost:${PORT}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quiz-'));
const env = { ...process.env, PORT: String(PORT), DB_PATH: path.join(dir, 't.db'), ANTHROPIC_API_KEY: '' };
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(__dirname, '..', 'server.js')], { env, stdio: ['ignore', 'pipe', 'inherit'] });

function client() {
  let cookie = '';
  return async (method, url, body) => {
    const res = await fetch(BASE + url, {
      method, headers: { ...(body !== undefined || method !== 'GET' ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const data = await res.json().catch(() => ({}));
    return { status: res.status, ...data };
  };
}
const wait = ms => new Promise(r => setTimeout(r, ms));
let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; console.log('  ✓', msg); };

(async () => {
  for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/'); break; } catch { await wait(100); } }

  console.log('Administrador Geral');
  const admin = client();
  ok((await admin('POST', '/api/auth/login', { username: 'admin', password: 'errada' })).status === 401, 'senha errada é recusada');
  let r = await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin123' });
  ok(r.user.role === 'admin' && r.user.mustChangePassword, 'conta inicial exige troca de senha');
  ok((await admin('GET', '/api/quizzes')).status === 403, 'painel bloqueado até trocar a senha');
  ok((await admin('POST', '/api/auth/password', { currentPassword: 'admin123', newPassword: 'NovaSenha#2026' })).ok, 'troca de senha');
  r = await admin('POST', '/api/admin/teachers', { name: 'Profa. Ana Souza', username: 'ana', password: 'senhaInicial1' });
  ok(r.status === 201, 'cadastra professora Ana');
  const anaId = r.teacher.id;
  r = await admin('POST', '/api/admin/teachers', { name: 'Prof. Bruno Lima', username: 'bruno', password: 'senhaInicial2', mustChangePassword: false });
  ok(r.status === 201, 'cadastra professor Bruno');
  const brunoId = r.teacher.id;
  ok((await admin('POST', '/api/admin/teachers', { name: 'X', username: 'ana', password: '12345678' })).status === 400, 'usuário duplicado é recusado');
  ok((await admin('PUT', `/api/admin/teachers/${anaId}`, { name: 'Profa. Ana P. Souza' })).teacher.name === 'Profa. Ana P. Souza', 'edita professora');

  console.log('Professor Administrador');
  const ana = client();
  await ana('POST', '/api/auth/login', { username: 'ana', password: 'senhaInicial1' });
  await ana('POST', '/api/auth/password', { currentPassword: 'senhaInicial1', newPassword: 'AnaSegura123' });
  ok((await ana('GET', '/api/admin/teachers')).status === 403, 'professor não acessa “Gerenciar professores”');
  r = await ana('POST', '/api/quizzes', { title: 'Aula 3 — Engenharia social', description: 'Turma A' });
  const qz = r.quiz;
  ok(qz.status === 'draft', 'cria quiz em rascunho');

  const q1 = (await ana('POST', `/api/quizzes/${qz.id}/questions`, {
    type: 'text', prompt: 'O que é phishing?', points: 3,
    answerKey: 'Ataque de engenharia social que usa mensagens falsas para roubar credenciais.',
    concepts: ['engenharia social', 'mensagens falsas | e-mail falso | site falso', 'roubo de credenciais | roubar senhas | dados pessoais'],
    synonyms: ['credenciais = senhas, dados de login', 'mensagens = emails, e-mails'],
  })).question;
  const q2 = (await ana('POST', `/api/quizzes/${qz.id}/questions`, {
    type: 'mc', prompt: 'Qual destas práticas reduz o risco de invasão de contas?', points: 2,
    options: ['Reutilizar senhas', 'Autenticação em dois fatores', 'Desativar atualizações'], correctIndex: null,
  })).question;
  ok(q2.problems.includes('Marque exatamente uma alternativa correta.'), 'múltipla escolha sem correta fica pendente');
  r = await ana('POST', `/api/quizzes/${qz.id}/publish`);
  ok(r.status === 400 && /alternativa correta/.test(r.error), 'publicação bloqueada sem alternativa correta');
  ok((await ana('POST', `/api/quizzes/${qz.id}/questions`, { type: 'mc', prompt: 'x', points: 1, options: ['só uma'] })).status === 400, 'exige duas ou mais alternativas');
  await ana('PUT', `/api/questions/${q2.id}`, { ...q2, correctIndex: 1 });
  const q3 = (await ana('POST', `/api/quizzes/${qz.id}/questions`, {
    type: 'text', prompt: 'Defina ransomware.', points: 2,
    answerKey: 'Malware que criptografa os arquivos da vítima e exige resgate.',
    concepts: ['malware | software malicioso | vírus', 'criptografa arquivos | sequestra dados | bloqueia arquivos', 'resgate | extorsão'],
  })).question;
  await ana('POST', `/api/quizzes/${qz.id}/reorder`, { order: [q2.id, q1.id, q3.id] });
  r = await ana('GET', `/api/quizzes/${qz.id}`);
  ok(r.questions.map(q => q.id).join() === [q2.id, q1.id, q3.id].join(), 'reordena perguntas');
  r = await ana('POST', `/api/quizzes/${qz.id}/publish`);
  ok(r.quiz.status === 'published', 'publica quiz com os dois tipos de pergunta');
  ok((await ana('PUT', `/api/questions/${q1.id}`, { ...q1 })).status === 400, 'perguntas bloqueadas após publicar');

  const bruno = client();
  await bruno('POST', '/api/auth/login', { username: 'bruno', password: 'senhaInicial2' });
  ok((await bruno('GET', `/api/quizzes/${qz.id}/results`)).status === 404, 'outro professor não vê ranking do quiz da Ana');
  ok((await client()('GET', `/api/quizzes/${qz.id}/results`)).status === 401, 'ranking exige login');

  console.log('Alunos');
  const pub = await client()('GET', `/api/public/quiz/${qz.code}`);
  ok(pub.total === 3 && !JSON.stringify(pub).includes('credenciais'), 'link público não expõe gabarito');
  async function student(name, answers) {
    const s = client();
    const st = await s('POST', `/api/public/quiz/${qz.code}/start`, { name });
    let state = st.state;
    ok(!('correctIndex' in state.question) && !('answerKey' in state.question), `${name}: pergunta sem gabarito`);
    for (const a of answers) {
      const body = { questionId: state.question.id, ...(state.question.type === 'mc' ? { optionIndex: a } : { text: a }) };
      const [x, y] = await Promise.all([s('POST', `/api/public/session/${st.token}/answer`, body), s('POST', `/api/public/session/${st.token}/answer`, body)]);
      state = x;
      assert.equal(JSON.stringify(x.question?.id), JSON.stringify(y.question?.id));
    }
    return { state, token: st.token };
  }
  ok((await client()('POST', `/api/public/quiz/${qz.code}/start`, { name: '' })).status === 400, 'exige nome');
  const s1 = await student('Carla', [1, 'Golpe de engenharia social: o criminoso manda e-mails falsos para roubar as senhas da vítima.', 'É um software malicioso que criptografa os arquivos e exige pagamento de resgate.']);
  ok(s1.state.finished, 'Carla concluiu');
  const s2 = await student('Diego', [1, 'É engenharia social com mensagens falsas para roubar dados de login.', 'Um vírus que sequestra dados e pede resgate.']);
  const s3 = await student('Eva', [0, 'Phishing não é engenharia social, é um tipo de firewall.', 'malware que bloqueia arquivos']);
  const s4 = await student('Fábio', [1, 'Engenharia social', 'Não sei']);
  const s5 = await student('Gabi', [1]); // incompleto

  ok((await client()('POST', `/api/public/session/${s4.token}/answer`, { questionId: 1, text: 'x' })).finished, 'reenvio após concluir é ignorado');
  await wait(300);

  r = await ana('GET', `/api/quizzes/${qz.id}/results`);
  const byName = Object.fromEntries(r.ranking.map(x => [x.name, x]));
  console.log('   Ranking:', r.ranking.map(x => `${x.position}º ${x.name} ${x.total}/${x.maxTotal}`).join(' | '));
  ok(Object.keys(byName.Carla.answers).length === 3, 'sem respostas duplicadas');
  ok(byName.Carla.total === 7 && byName.Diego.total === 7, 'respostas completas e equivalentes recebem pontuação integral');
  ok(byName.Carla.position === 1 && byName.Diego.position === 1, 'empatados ocupam a mesma posição');
  ok(byName.Eva.answers[q2.id].score === 0 && byName.Eva.answers[q1.id].score === 0, 'erro na múltipla escolha e conceito negado valem zero');
  ok(byName.Eva.answers[q3.id].score > 0 && byName.Eva.answers[q3.id].score < 2, 'resposta parcial recebe pontuação parcial');
  ok(byName.Fábio.answers[q3.id].score === 0, 'resposta fora do tema vale zero');
  ok(!byName.Gabi.finishedAt && byName.Gabi.answered === 1, 'participação incompleta aparece como em andamento');
  ok(r.ranking.every((x, i, a) => i === 0 || a[i - 1].total >= x.total), 'ranking em ordem decrescente');
  ok(byName.Eva.answers[q1.id].justification.length > 0, 'justificativa nas respostas escritas');

  const fabioQ1 = byName.Fábio.answers[q1.id];
  ok((await ana('PUT', `/api/answers/${fabioQ1.id}`, { score: 99 })).status === 400, 'nota acima do máximo é recusada');
  ok((await ana('PUT', `/api/answers/${byName.Fábio.answers[q2.id].id}`, { score: 1 })).status === 400, 'nota de múltipla escolha não é editável');
  await ana('PUT', `/api/answers/${fabioQ1.id}`, { score: 3, justification: 'Aceito após revisão.' });
  r = await ana('GET', `/api/quizzes/${qz.id}/results`);
  const f = r.ranking.find(x => x.name === 'Fábio');
  ok(f.answers[q1.id].score === 3 && f.answers[q1.id].reviewed, 'professor revisa a nota');
  ok(f.total === 5 && f.position === 3, 'ranking atualizado após revisão');

  await ana('POST', `/api/quizzes/${qz.id}/close`);
  ok((await client()('POST', `/api/public/quiz/${qz.code}/start`, { name: 'Hugo' })).status === 403, 'quiz encerrado recusa novos alunos');
  ok((await client()('POST', `/api/public/session/${s5.token}/answer`, { questionId: q1.id, text: 'engenharia social' })).status === 403, 'quiz encerrado recusa novos envios');

  console.log('Desativação');
  await admin('PUT', `/api/admin/teachers/${brunoId}`, { active: false });
  ok((await bruno('GET', '/api/quizzes')).status === 401, 'sessão do professor desativado é encerrada');
  ok((await client()('POST', '/api/auth/login', { username: 'bruno', password: 'senhaInicial2' })).status === 403, 'professor desativado não entra');

  console.log(`\n${passed} verificações OK`);
  srv.kill(); process.exit(0);
})().catch(e => { console.error('\nFALHOU:', e.message); srv.kill(); process.exit(1); });
