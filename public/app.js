'use strict';
/* Painel do professor — SPA sem dependências */

// ------------------------------------------------------------ utilidades
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
const $app = document.getElementById('app');
const $nav = document.getElementById('nav');
const fmt = n => (Math.round(Number(n || 0) * 100) / 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 });
const fmtDate = s => s ? new Date(s.replace(' ', 'T') + 'Z').toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—';
const STATUS = { draft: 'Rascunho', published: 'Publicado', closed: 'Encerrado' };
const TYPE = { text: 'Resposta escrita', mc: 'Múltipla escolha' };

async function api(method, url, body) {
  const opt = { method, headers: {} };
  if (method !== 'GET') { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body || {}); }
  const res = await fetch(url, opt);
  let data = {};
  try { data = await res.json(); } catch { /* vazio */ }
  if (res.status === 401 && !url.includes('/auth/login')) { state.user = null; go('#/login'); throw new Error(data.error || 'Sessão expirada.'); }
  if (!res.ok) throw new Error(data.error || `Erro ${res.status}`);
  return data;
}
function toast(msg) {
  document.querySelectorAll('.toast').forEach(x => x.remove());
  const t = h('div', { class: 'toast', role: 'status' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), 2800);
}
function errorBox(msg) { return h('div', { class: 'alert error', role: 'alert' }, msg); }
function setPage(...nodes) { $app.replaceChildren(...nodes.flat().filter(Boolean)); window.scrollTo(0, 0); }
function go(hash) { if (location.hash === hash) render(); else location.hash = hash; }
function modal(title, body, actions) {
  const bg = h('div', { class: 'modal-bg', onclick: e => { if (e.target === bg) close(); } });
  const close = () => bg.remove();
  bg.append(h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' }, h('h2', null, title), body, h('div', { class: 'row', }, actions(close))));
  document.body.append(bg);
  const first = bg.querySelector('input, textarea, select, button');
  if (first) first.focus();
  return close;
}
function confirmBox(title, text, okLabel, danger) {
  return new Promise(resolve => {
    modal(title, h('p', null, text), close => [
      h('button', { class: `btn ${danger ? 'danger' : ''}`, onclick: () => { close(); resolve(true); } }, okLabel),
      h('button', { class: 'btn secondary', onclick: () => { close(); resolve(false); } }, 'Cancelar'),
    ]);
  });
}
function busy(btn, fn) {
  return async (...a) => {
    if (btn.disabled) return;
    btn.disabled = true;
    try { await fn(...a); } finally { btn.disabled = false; }
  };
}

const state = { user: null };
let pollTimer = null;

// ------------------------------------------------------------ navegação
function renderNav() {
  if (!state.user || state.user.mustChangePassword) { $nav.classList.add('hidden'); return; }
  const cur = location.hash;
  const link = (href, label) => h('a', { href, class: cur.startsWith(href) ? 'active' : '' }, label);
  $nav.replaceChildren(...[
    link('#/quizzes', 'Meus quizzes'),
    state.user.role === 'admin' ? link('#/professores', 'Gerenciar professores') : null,
    link('#/conta', 'Minha conta'),
    h('button', { onclick: logout }, 'Sair'),
    h('span', { class: 'who' }, `${state.user.name} · ${state.user.role === 'admin' ? 'Administrador Geral' : 'Professor Administrador'}`),
  ].filter(Boolean));
  $nav.classList.remove('hidden');
}
async function logout() {
  await api('POST', '/api/auth/logout').catch(() => {});
  state.user = null;
  go('#/login');
}

async function render() {
  clearInterval(pollTimer);
  const hash = location.hash || '#/quizzes';
  if (!state.user && hash !== '#/login') {
    try { state.user = (await api('GET', '/api/auth/me')).user; } catch { return; }
  }
  if (state.user && state.user.mustChangePassword && hash !== '#/login') { renderNav(); return pageChangePassword(true); }
  renderNav();
  let m;
  if (hash === '#/login') return pageLogin();
  if (hash === '#/quizzes') return pageQuizzes();
  if (hash === '#/conta') return pageChangePassword(false);
  if (hash === '#/professores') return state.user.role === 'admin' ? pageTeachers() : go('#/quizzes');
  if ((m = hash.match(/^#\/quiz\/(\d+)\/resultados$/))) return pageResults(m[1]);
  if ((m = hash.match(/^#\/quiz\/(\d+)$/))) return pageQuiz(m[1]);
  go('#/quizzes');
}
window.addEventListener('hashchange', render);

// ------------------------------------------------------------ login e senha
function pageLogin() {
  $nav.classList.add('hidden');
  const user = h('input', { type: 'text', id: 'u', autocomplete: 'username', autocapitalize: 'none', required: true });
  const pass = h('input', { type: 'password', id: 'p', autocomplete: 'current-password', required: true });
  const msg = h('div');
  const btn = h('button', { class: 'btn big', type: 'submit' }, 'Entrar');
  const form = h('form', { class: 'card', onsubmit: async e => {
    e.preventDefault(); msg.replaceChildren();
    btn.disabled = true;
    try {
      state.user = (await api('POST', '/api/auth/login', { username: user.value, password: pass.value })).user;
      go('#/quizzes');
    } catch (err) { msg.replaceChildren(errorBox(err.message)); btn.disabled = false; }
  } },
    h('h1', null, 'Painel do professor'),
    h('p', { class: 'muted' }, 'Entre com seu usuário e senha.'),
    msg,
    h('div', { class: 'field' }, h('label', { for: 'u' }, 'Usuário'), user),
    h('div', { class: 'field' }, h('label', { for: 'p' }, 'Senha'), pass),
    btn,
  );
  setPage(h('div', { class: 'narrow' }, form));
  user.focus();
}

function pageChangePassword(forced) {
  const cur = h('input', { type: 'password', id: 'c', autocomplete: 'current-password' });
  const np = h('input', { type: 'password', id: 'n', autocomplete: 'new-password' });
  const np2 = h('input', { type: 'password', id: 'n2', autocomplete: 'new-password' });
  const msg = h('div');
  const btn = h('button', { class: 'btn', type: 'submit' }, 'Salvar nova senha');
  const form = h('form', { class: 'card', onsubmit: async e => {
    e.preventDefault(); msg.replaceChildren();
    if (np.value !== np2.value) return msg.replaceChildren(errorBox('A confirmação não confere com a nova senha.'));
    btn.disabled = true;
    try {
      await api('POST', '/api/auth/password', { currentPassword: cur.value, newPassword: np.value });
      state.user.mustChangePassword = false;
      toast('Senha alterada.');
      go('#/quizzes');
    } catch (err) { msg.replaceChildren(errorBox(err.message)); } finally { btn.disabled = false; }
  } },
    h('h1', null, forced ? 'Defina uma nova senha' : 'Minha conta'),
    forced ? h('div', { class: 'alert info' }, 'Por segurança, troque a senha inicial antes de continuar.') :
      h('p', { class: 'muted' }, `${state.user.name} — usuário “${state.user.username}”`),
    msg,
    h('div', { class: 'field' }, h('label', { for: 'c' }, 'Senha atual'), cur),
    h('div', { class: 'field' }, h('label', { for: 'n' }, 'Nova senha', h('span', { class: 'hint' }, 'Mínimo de 8 caracteres.')), np),
    h('div', { class: 'field' }, h('label', { for: 'n2' }, 'Confirme a nova senha'), np2),
    h('div', { class: 'row' }, btn, forced ? h('button', { type: 'button', class: 'btn secondary', onclick: logout }, 'Sair') : null),
  );
  setPage(h('div', { class: 'narrow' }, form));
  cur.focus();
}

// ------------------------------------------------------------ gerenciar professores
async function pageTeachers() {
  setPage(h('p', { class: 'muted' }, 'Carregando…'));
  let data;
  try { data = await api('GET', '/api/admin/teachers'); } catch (e) { return setPage(errorBox(e.message)); }

  const name = h('input', { type: 'text', id: 'tn' });
  const uname = h('input', { type: 'text', id: 'tu', autocapitalize: 'none' });
  const pw = h('input', { type: 'text', id: 'tp', autocomplete: 'off' });
  const msg = h('div');
  const addBtn = h('button', { class: 'btn', type: 'submit' }, 'Cadastrar professor');
  const form = h('form', { class: 'card', onsubmit: async e => {
    e.preventDefault(); msg.replaceChildren(); addBtn.disabled = true;
    try {
      await api('POST', '/api/admin/teachers', { name: name.value, username: uname.value, password: pw.value });
      toast('Professor cadastrado.');
      pageTeachers();
    } catch (err) { msg.replaceChildren(errorBox(err.message)); addBtn.disabled = false; }
  } },
    h('h2', null, 'Cadastrar Professor Administrador'),
    msg,
    h('div', { class: 'grid' },
      h('div', { class: 'field' }, h('label', { for: 'tn' }, 'Nome completo'), name),
      h('div', { class: 'field' }, h('label', { for: 'tu' }, 'Usuário de acesso', h('span', { class: 'hint' }, 'Ex.: maria.silva')), uname),
      h('div', { class: 'field' }, h('label', { for: 'tp' }, 'Senha inicial', h('span', { class: 'hint' }, 'Mín. 8 caracteres; o professor troca no 1º acesso.')), pw),
    ),
    addBtn,
  );

  const rows = data.teachers.map(t => h('tr', null,
    h('td', null, h('strong', null, t.name)),
    h('td', null, t.username),
    h('td', null, h('span', { class: `badge ${t.active ? 'published' : 'closed'}` }, t.active ? 'Ativo' : 'Desativado')),
    h('td', { class: 'num' }, t.quizCount),
    h('td', null, h('div', { class: 'row' },
      h('button', { class: 'btn sm secondary', onclick: () => editTeacher(t) }, 'Editar'),
      h('button', { class: `btn sm ${t.active ? 'danger' : 'ok'}`, onclick: async () => {
        const ok = t.active ? await confirmBox('Desativar professor', `${t.name} não conseguirá mais acessar o painel. Os quizzes já publicados continuam acessíveis aos alunos.`, 'Desativar', true) : true;
        if (!ok) return;
        try { await api('PUT', `/api/admin/teachers/${t.id}`, { active: !t.active }); toast(t.active ? 'Professor desativado.' : 'Professor reativado.'); pageTeachers(); } catch (e) { toast(e.message); }
      } }, t.active ? 'Desativar' : 'Reativar'),
    )),
  ));

  setPage(
    h('h1', null, 'Gerenciar professores'),
    form,
    h('div', { class: 'card' },
      h('h2', null, `Professores cadastrados (${data.teachers.length})`),
      data.teachers.length ? h('div', { class: 'tablewrap' }, h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Nome'), h('th', null, 'Usuário'), h('th', null, 'Situação'), h('th', { class: 'num' }, 'Quizzes'), h('th', null, 'Ações'))),
        h('tbody', null, rows))) : h('p', { class: 'muted' }, 'Nenhum professor cadastrado ainda.'),
    ),
  );
}
function editTeacher(t) {
  const name = h('input', { type: 'text', id: 'en', value: t.name });
  const uname = h('input', { type: 'text', id: 'eu', value: t.username, autocapitalize: 'none' });
  const pw = h('input', { type: 'text', id: 'ep', autocomplete: 'off', placeholder: 'Deixe em branco para manter' });
  const msg = h('div');
  modal('Editar professor', h('div', null, msg,
    h('div', { class: 'field' }, h('label', { for: 'en' }, 'Nome completo'), name),
    h('div', { class: 'field' }, h('label', { for: 'eu' }, 'Usuário de acesso'), uname),
    h('div', { class: 'field' }, h('label', { for: 'ep' }, 'Redefinir senha', h('span', { class: 'hint' }, 'Opcional. O professor deverá trocá-la no próximo acesso.')), pw),
  ), close => {
    const save = h('button', { class: 'btn' }, 'Salvar');
    save.addEventListener('click', busy(save, async () => {
      try {
        const body = { name: name.value, username: uname.value };
        if (pw.value) body.password = pw.value;
        await api('PUT', `/api/admin/teachers/${t.id}`, body);
        close(); toast('Dados atualizados.'); pageTeachers();
      } catch (e) { msg.replaceChildren(errorBox(e.message)); }
    }));
    return [save, h('button', { class: 'btn secondary', onclick: close }, 'Cancelar')];
  });
}

// ------------------------------------------------------------ lista de quizzes
async function pageQuizzes() {
  setPage(h('p', { class: 'muted' }, 'Carregando…'));
  let data;
  try { data = await api('GET', '/api/quizzes'); } catch (e) { return setPage(errorBox(e.message)); }
  const cards = data.quizzes.map(q => h('a', { class: 'card cardlink', href: `#/quiz/${q.id}` },
    h('div', { class: 'row between' }, h('span', { class: `badge ${q.status}` }, STATUS[q.status]), h('span', { class: 'small muted' }, fmtDate(q.createdAt))),
    h('h3', null, q.title),
    q.description ? h('p', { class: 'muted small' }, q.description) : null,
    h('p', { class: 'small muted' }, `${q.questionCount} pergunta(s) · ${fmt(q.totalPoints)} ponto(s) · ${q.participantCount} participante(s)`),
  ));
  setPage(
    h('div', { class: 'row between' }, h('h1', null, 'Meus quizzes'), h('button', { class: 'btn', onclick: newQuiz }, '+ Novo quiz')),
    data.quizzes.length ? h('div', { class: 'grid' }, cards) :
      h('div', { class: 'card' }, h('p', null, 'Você ainda não criou nenhum quiz.'), h('p', { class: 'muted' }, 'Crie um quiz por tema, aula ou turma, adicione as perguntas e publique para gerar o link dos alunos.'), h('button', { class: 'btn', onclick: newQuiz }, 'Criar meu primeiro quiz')),
  );
}
function newQuiz() {
  const title = h('input', { type: 'text', id: 'qt', placeholder: 'Ex.: Aula 3 — Engenharia social' });
  const desc = h('textarea', { id: 'qd', placeholder: 'Turma, aula ou orientações para os alunos (opcional)' });
  const msg = h('div');
  modal('Novo quiz', h('div', null, msg,
    h('div', { class: 'field' }, h('label', { for: 'qt' }, 'Título'), title),
    h('div', { class: 'field' }, h('label', { for: 'qd' }, 'Descrição'), desc),
  ), close => {
    const save = h('button', { class: 'btn' }, 'Criar quiz');
    save.addEventListener('click', busy(save, async () => {
      try {
        const { quiz } = await api('POST', '/api/quizzes', { title: title.value, description: desc.value });
        close(); go(`#/quiz/${quiz.id}`);
      } catch (e) { msg.replaceChildren(errorBox(e.message)); }
    }));
    return [save, h('button', { class: 'btn secondary', onclick: close }, 'Cancelar')];
  });
}

// ------------------------------------------------------------ editor do quiz
async function pageQuiz(id) {
  let data;
  try { data = await api('GET', `/api/quizzes/${id}`); } catch (e) { return setPage(errorBox(e.message)); }
  const { quiz, questions } = data;
  const draft = quiz.status === 'draft';
  const link = `${location.origin}/q/${quiz.code}`;
  const reload = () => pageQuiz(id);

  const action = (label, path, cls, confirmText) => {
    const b = h('button', { class: `btn ${cls || ''}` }, label);
    b.addEventListener('click', busy(b, async () => {
      if (confirmText && !(await confirmBox(label, confirmText, label, cls === 'danger'))) return;
      try { await api('POST', `/api/quizzes/${id}/${path}`); toast('Pronto!'); reload(); } catch (e) { toast(e.message); }
    }));
    return b;
  };

  const header = h('div', { class: 'card' },
    h('div', { class: 'row between' },
      h('div', null,
        h('span', { class: `badge ${quiz.status}` }, STATUS[quiz.status]),
        h('h1', null, quiz.title),
        quiz.description ? h('p', { class: 'muted pre' }, quiz.description) : null,
        h('p', { class: 'small muted' }, `${quiz.questionCount} pergunta(s) · total de ${fmt(quiz.totalPoints)} ponto(s) · ${quiz.participantCount} participante(s)`),
      ),
      h('div', { class: 'row' },
        h('button', { class: 'btn secondary', onclick: () => editQuizInfo(quiz, reload) }, 'Editar título'),
        h('a', { class: 'btn secondary', href: `#/quiz/${id}/resultados` }, 'Respostas e ranking'),
      ),
    ),
    quiz.status !== 'draft' ? h('div', { class: 'stack' },
      h('label', null, 'Link para os alunos'),
      h('div', { class: 'linkbox' }, h('code', null, link),
        h('button', { class: 'btn sm', onclick: () => copy(link) }, 'Copiar link'),
        h('a', { class: 'btn sm secondary', href: link, target: '_blank', rel: 'noopener' }, 'Abrir'),
      ),
      quiz.status === 'closed' ? h('div', { class: 'alert warn' }, 'Quiz encerrado: o link não aceita novos envios.') : null,
    ) : null,
    h('div', { class: 'row' },
      draft ? action('Publicar quiz', 'publish', 'ok') : null,
      quiz.status === 'published' ? action('Encerrar quiz', 'close', 'danger', 'Os alunos não poderão mais enviar respostas por este link. Você pode reabrir depois.') : null,
      quiz.status === 'closed' ? action('Reabrir quiz', 'reopen', 'ok') : null,
      !draft && quiz.participantCount === 0 ? action('Voltar para rascunho', 'unpublish', 'secondary', 'O link deixa de funcionar até você publicar de novo. Use para corrigir perguntas antes que alguém responda.') : null,
      draft && quiz.participantCount === 0 ? (() => {
        const b = h('button', { class: 'btn ghost' }, 'Excluir quiz');
        b.addEventListener('click', async () => {
          if (!(await confirmBox('Excluir quiz', `Excluir “${quiz.title}” e todas as suas perguntas?`, 'Excluir', true))) return;
          try { await api('DELETE', `/api/quizzes/${id}`); toast('Quiz excluído.'); go('#/quizzes'); } catch (e) { toast(e.message); }
        });
        return b;
      })() : null,
    ),
  );

  const pending = questions.filter(q => q.problems.length);
  const list = h('div', { class: 'card' },
    h('div', { class: 'row between' }, h('h2', null, 'Perguntas'),
      draft ? h('button', { class: 'btn', onclick: () => openEditor(null) }, '+ Adicionar pergunta') : null),
    !draft ? h('div', { class: 'alert info' }, 'O quiz foi publicado; as perguntas ficam bloqueadas para edição.') : null,
    draft && pending.length ? h('div', { class: 'alert warn' }, `${pending.length} pergunta(s) precisam de ajustes antes da publicação.`) : null,
    questions.length ? questions.map((q, i) => questionItem(q, i, questions, draft, id, reload)) :
      h('p', { class: 'muted' }, 'Nenhuma pergunta ainda. Clique em “Adicionar pergunta”.'),
  );
  const editorSlot = h('div', { id: 'editor' });

  function openEditor(q) {
    editorSlot.replaceChildren(questionEditor(q, id, () => { editorSlot.replaceChildren(); reload(); }, () => editorSlot.replaceChildren()));
    editorSlot.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  list.addEventListener('edit-question', e => openEditor(e.detail));

  setPage(h('p', null, h('a', { href: '#/quizzes' }, '← Meus quizzes')), header, editorSlot, list);
}
function copy(text) {
  (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(() => toast('Link copiado!'), () => {
    modal('Copie o link', h('input', { type: 'text', value: text, readonly: true }), close => [h('button', { class: 'btn', onclick: close }, 'Fechar')]);
  });
}
function editQuizInfo(quiz, reload) {
  const title = h('input', { type: 'text', id: 'et', value: quiz.title });
  const desc = h('textarea', { id: 'ed', value: quiz.description });
  const msg = h('div');
  modal('Editar quiz', h('div', null, msg,
    h('div', { class: 'field' }, h('label', { for: 'et' }, 'Título'), title),
    h('div', { class: 'field' }, h('label', { for: 'ed' }, 'Descrição'), desc),
  ), close => {
    const save = h('button', { class: 'btn' }, 'Salvar');
    save.addEventListener('click', busy(save, async () => {
      try { await api('PUT', `/api/quizzes/${quiz.id}`, { title: title.value, description: desc.value }); close(); reload(); }
      catch (e) { msg.replaceChildren(errorBox(e.message)); }
    }));
    return [save, h('button', { class: 'btn secondary', onclick: close }, 'Cancelar')];
  });
}
function questionItem(q, i, all, draft, quizId, reload) {
  const move = async dir => {
    const order = all.map(x => x.id);
    const j = i + dir;
    [order[i], order[j]] = [order[j], order[i]];
    try { await api('POST', `/api/quizzes/${quizId}/reorder`, { order }); reload(); } catch (e) { toast(e.message); }
  };
  const item = h('div', { class: 'qitem' },
    h('div', { class: 'qnum' }, i + 1),
    h('div', { class: 'qbody' },
      h('div', { class: 'row' }, h('span', { class: 'badge type' }, TYPE[q.type]), h('span', { class: 'small muted' }, `${fmt(q.points)} ponto(s)`),
        q.problems.length ? h('span', { class: 'badge warn' }, 'Incompleta') : null),
      h('p', { class: 'pre' }, h('strong', null, q.prompt)),
      q.type === 'mc' ? h('ul', { class: 'opts' }, q.options.map((o, k) => h('li', { class: k === q.correctIndex ? 'correct' : '' }, `${String.fromCharCode(65 + k)}) ${o}`, k === q.correctIndex ? '  ✓ correta' : ''))) :
        h('div', { class: 'small' },
          h('div', null, h('strong', null, 'Gabarito: '), q.answerKey || '—'),
          h('div', null, h('strong', null, 'Conceitos essenciais: '), q.concepts.length ? q.concepts.join(' • ') : '—'),
          q.synonyms.length ? h('div', null, h('strong', null, 'Sinônimos/equivalentes: '), q.synonyms.join(' • ')) : null),
      q.problems.length ? h('div', { class: 'alert warn small' }, q.problems.join(' ')) : null,
    ),
    draft ? h('div', { class: 'qactions' },
      h('button', { class: 'btn sm secondary iconbtn', title: 'Mover para cima', 'aria-label': 'Mover para cima', disabled: i === 0, onclick: () => move(-1) }, '↑'),
      h('button', { class: 'btn sm secondary iconbtn', title: 'Mover para baixo', 'aria-label': 'Mover para baixo', disabled: i === all.length - 1, onclick: () => move(1) }, '↓'),
      h('button', { class: 'btn sm secondary', onclick: e => e.target.dispatchEvent(new CustomEvent('edit-question', { detail: q, bubbles: true })) }, 'Editar'),
      h('button', { class: 'btn sm ghost', onclick: async () => {
        if (!(await confirmBox('Excluir pergunta', 'Excluir esta pergunta?', 'Excluir', true))) return;
        try { await api('DELETE', `/api/questions/${q.id}`); reload(); } catch (e) { toast(e.message); }
      } }, 'Excluir'),
    ) : null,
  );
  return item;
}

function questionEditor(q, quizId, onSaved, onCancel) {
  const s = q ? JSON.parse(JSON.stringify(q)) : { type: 'text', prompt: '', points: 1, answerKey: '', concepts: [], synonyms: [], options: ['', ''], correctIndex: null };
  if (!s.options || s.options.length < 2) s.options = ['', ''];
  const box = h('div', { class: 'card' });

  function draw() {
    const msg = h('div');
    const prompt = h('textarea', { id: 'qp', value: s.prompt, oninput: e => { s.prompt = e.target.value; } });
    const points = h('input', { type: 'number', id: 'qpts', min: '0.25', step: '0.25', value: s.points, oninput: e => { s.points = e.target.value; } });
    const pick = h('div', { class: 'typepick', role: 'radiogroup', 'aria-label': 'Tipo de pergunta' },
      ['text', 'mc'].map(t => h('button', { type: 'button', role: 'radio', 'aria-checked': String(s.type === t), class: s.type === t ? 'sel' : '', onclick: () => { s.type = t; draw(); } },
        h('strong', null, TYPE[t]),
        h('span', { class: 'small muted' }, t === 'text' ? 'O aluno escreve uma resposta curta.' : 'O aluno escolhe uma alternativa.'))));

    let specific;
    if (s.type === 'text') {
      specific = h('div', null,
        h('div', { class: 'field' }, h('label', { for: 'qk' }, 'Gabarito (resposta esperada)'),
          h('textarea', { id: 'qk', value: s.answerKey, oninput: e => { s.answerKey = e.target.value; } })),
        h('div', { class: 'field' }, h('label', { for: 'qc' }, 'Conceitos essenciais esperados',
          h('span', { class: 'hint' }, 'Um por linha. A nota é proporcional aos conceitos usados corretamente. Use “|” para formas alternativas do mesmo conceito, ex.: autenticação em dois fatores | 2FA')),
          h('textarea', { id: 'qc', value: s.concepts.join('\n'), oninput: e => { s.concepts = e.target.value.split('\n'); } })),
        h('div', { class: 'field' }, h('label', { for: 'qs' }, 'Sinônimos e respostas equivalentes aceitas (opcional)',
          h('span', { class: 'hint' }, 'Um por linha. Sinônimos no formato “termo = sinônimo1, sinônimo2”. Linhas sem “=” são respostas completas aceitas como equivalentes.')),
          h('textarea', { id: 'qs', value: s.synonyms.join('\n'), oninput: e => { s.synonyms = e.target.value.split('\n'); } })),
      );
    } else {
      const name = 'correct-' + Math.random().toString(36).slice(2);
      specific = h('div', { class: 'field' },
        h('label', null, 'Alternativas', h('span', { class: 'hint' }, 'Marque exatamente uma alternativa correta (bolinha à esquerda).')),
        s.options.map((o, k) => h('div', { class: 'optrow' },
          h('input', { type: 'radio', name, checked: s.correctIndex === k, 'aria-label': `Marcar alternativa ${String.fromCharCode(65 + k)} como correta`, onchange: () => { s.correctIndex = k; } }),
          h('strong', null, String.fromCharCode(65 + k) + ')'),
          h('input', { type: 'text', value: o, placeholder: `Alternativa ${String.fromCharCode(65 + k)}`, oninput: e => { s.options[k] = e.target.value; } }),
          s.options.length > 2 ? h('button', { type: 'button', class: 'btn sm ghost', 'aria-label': 'Remover alternativa', onclick: () => {
            s.options.splice(k, 1);
            if (s.correctIndex === k) s.correctIndex = null; else if (s.correctIndex > k) s.correctIndex--;
            draw();
          } }, '✕') : null,
        )),
        h('button', { type: 'button', class: 'btn sm secondary', onclick: () => { s.options.push(''); draw(); } }, '+ Alternativa'),
      );
    }

    const save = h('button', { class: 'btn' }, q ? 'Salvar alterações' : 'Adicionar pergunta');
    save.addEventListener('click', busy(save, async () => {
      msg.replaceChildren();
      if (s.type === 'mc' && s.correctIndex === null) return msg.replaceChildren(errorBox('Marque a alternativa correta.'));
      if (s.type === 'mc' && !String(s.options[s.correctIndex] || '').trim()) return msg.replaceChildren(errorBox('A alternativa marcada como correta está vazia.'));
      // ajusta índice da correta caso existam alternativas vazias antes dela
      let correctIndex = s.correctIndex;
      const filled = [];
      s.options.forEach((o, k) => { if (String(o).trim()) filled.push(o); else if (k < s.correctIndex) correctIndex--; });
      const body = { type: s.type, prompt: s.prompt, points: s.points, answerKey: s.answerKey, concepts: s.concepts, synonyms: s.synonyms, options: filled, correctIndex };
      try {
        if (q) await api('PUT', `/api/questions/${q.id}`, body); else await api('POST', `/api/quizzes/${quizId}/questions`, body);
        toast(q ? 'Pergunta atualizada.' : 'Pergunta adicionada.');
        onSaved();
      } catch (e) { msg.replaceChildren(errorBox(e.message)); msg.scrollIntoView({ block: 'center' }); }
    }));

    box.replaceChildren(
      h('h2', null, q ? 'Editar pergunta' : 'Nova pergunta'),
      msg,
      h('div', { class: 'field' }, h('label', null, 'Tipo de pergunta'), pick),
      h('div', { class: 'field' }, h('label', { for: 'qp' }, 'Enunciado'), prompt),
      h('div', { class: 'field' }, h('label', { for: 'qpts' }, 'Pontos da pergunta'), points),
      specific,
      h('div', { class: 'row' }, save, h('button', { class: 'btn secondary', onclick: onCancel }, 'Cancelar')),
    );
  }
  draw();
  return box;
}

// ------------------------------------------------------------ respostas e ranking
async function pageResults(id, selected) {
  let data;
  try { data = await api('GET', `/api/quizzes/${id}/results`); } catch (e) { return setPage(errorBox(e.message)); }
  const { quiz, questions, ranking } = data;
  let sel = selected ?? (pageResults.sel && pageResults.sel.quiz === id ? pageResults.sel.pid : null);
  const scrollY = window.scrollY;

  const finished = ranking.filter(r => r.finishedAt).length;
  const avg = ranking.length ? ranking.reduce((s, r) => s + r.total, 0) / ranking.length : 0;
  const pendingAny = ranking.some(r => r.pending > 0);

  const cls = (score, max) => score === null || score === undefined ? '' : score >= max ? 'full' : score <= 0 ? 'zero' : 'part';
  const table = h('table', null,
    h('thead', null, h('tr', null,
      h('th', null, 'Posição'), h('th', null, 'Aluno'),
      questions.map((q, i) => h('th', { class: 'num', title: q.prompt }, `P${i + 1}`)),
      h('th', { class: 'num' }, 'Pontuação'), h('th', { class: 'num' }, 'Total possível'), h('th', null, 'Situação'))),
    h('tbody', null, ranking.map(r => h('tr', { class: `click ${sel === r.participantId ? 'sel' : ''}`, tabindex: '0',
      onclick: () => showDetail(r.participantId), onkeydown: e => { if (e.key === 'Enter') showDetail(r.participantId); } },
      h('td', { class: 'pos' }, `${r.position}º`),
      h('td', null, h('strong', null, r.name)),
      questions.map(q => { const a = r.answers[q.id]; return h('td', { class: 'num' }, !a ? '—' : a.status === 'pending' ? '…' : fmt(a.score)); }),
      h('td', { class: 'num' }, h('strong', null, fmt(r.total))),
      h('td', { class: 'num' }, fmt(r.maxTotal)),
      h('td', null, r.finishedAt ? h('span', { class: 'badge published' }, 'Concluído') : h('span', { class: 'badge draft' }, `Em andamento (${r.answered}/${questions.length})`)),
    ))),
  );

  const detail = h('div', { id: 'detail' });
  function showDetail(pid) {
    sel = pid; pageResults.sel = { quiz: id, pid };
    table.querySelectorAll('tbody tr').forEach((tr, i) => tr.classList.toggle('sel', ranking[i].participantId === pid));
    const r = ranking.find(x => x.participantId === pid);
    if (!r) return detail.replaceChildren();
    detail.replaceChildren(h('div', { class: 'card' },
      h('div', { class: 'row between' },
        h('div', null, h('h2', null, `${r.position}º — ${r.name}`), h('p', { class: 'muted small' }, `Início: ${fmtDate(r.startedAt)} · Conclusão: ${fmtDate(r.finishedAt)}`)),
        h('div', { class: 'row' }, h('span', { class: 'scorepill' }, `${fmt(r.total)} de ${fmt(r.maxTotal)} pontos`),
          h('button', { class: 'btn sm ghost', onclick: async () => {
            if (!(await confirmBox('Excluir participação', `Excluir as respostas de ${r.name}? Isso não pode ser desfeito.`, 'Excluir', true))) return;
            try { await api('DELETE', `/api/participants/${r.participantId}`); pageResults.sel = null; toast('Participação excluída.'); pageResults(id); } catch (e) { toast(e.message); }
          } }, 'Excluir participação')),
      ),
      questions.map((q, i) => answerCard(q, i, r.answers[q.id], id)),
    ));
  }

  function answerCard(q, i, a, quizId) {
    const head = h('div', { class: 'row between' },
      h('div', null, h('strong', null, `Pergunta ${i + 1}`), ' ', h('span', { class: 'badge type' }, TYPE[q.type])),
      a ? h('span', { class: `scorepill ${a.status === 'pending' ? '' : cls(a.score, a.maxPoints)}` },
        a.status === 'pending' ? 'Corrigindo…' : `${fmt(a.score)} / ${fmt(a.maxPoints)}`) : h('span', { class: 'scorepill' }, 'Sem resposta'));
    const parts = [head, h('div', { class: 'v pre' }, q.prompt)];
    if (q.type === 'mc') {
      parts.push(h('div', { class: 'k' }, 'Alternativa selecionada'),
        h('div', { class: 'v' }, a ? `${String.fromCharCode(65 + a.optionIndex)}) ${q.options[a.optionIndex]}` : '—'),
        h('div', { class: 'k' }, 'Gabarito'),
        h('div', { class: 'v' }, `${String.fromCharCode(65 + q.correctIndex)}) ${q.options[q.correctIndex]}`));
    } else {
      parts.push(h('div', { class: 'k' }, 'Resposta enviada'), h('div', { class: 'v pre' }, a ? a.textAnswer : '—'),
        h('div', { class: 'k' }, 'Gabarito'), h('div', { class: 'v pre' }, q.answerKey),
        h('div', { class: 'k' }, 'Conceitos essenciais'), h('div', { class: 'v' }, q.concepts.join(' • ')));
      if (a) {
        parts.push(h('div', { class: 'k' }, 'Justificativa'),
          h('div', { class: 'v' }, a.status === 'pending' ? 'Correção em andamento…' : a.justification || '—',
            a.reviewed ? h('span', { class: 'badge warn' }, ' Nota revisada pelo professor') :
              a.grader ? h('span', { class: 'small muted' }, ` (correção automática: ${a.grader === 'ia' ? 'IA' : 'conceitos'})`) : null));
        const score = h('input', { type: 'number', min: '0', max: String(a.maxPoints), step: '0.25', value: a.score ?? '', 'aria-label': 'Nova nota' });
        const just = h('input', { type: 'text', value: a.justification || '', 'aria-label': 'Justificativa' });
        const save = h('button', { class: 'btn sm' }, 'Salvar nota');
        save.addEventListener('click', busy(save, async () => {
          try { await api('PUT', `/api/answers/${a.id}`, { score: score.value, justification: just.value }); toast('Nota revisada. Ranking atualizado.'); pageResults(quizId, sel); }
          catch (e) { toast(e.message); }
        }));
        const extra = [];
        if (a.reviewed && a.autoScore !== null) {
          const rb = h('button', { class: 'btn sm secondary' }, `Restaurar nota automática (${fmt(a.autoScore)})`);
          rb.addEventListener('click', busy(rb, async () => {
            try { await api('PUT', `/api/answers/${a.id}`, { restore: true }); pageResults(quizId, sel); } catch (e) { toast(e.message); }
          }));
          extra.push(rb);
        }
        const rg = h('button', { class: 'btn sm ghost' }, 'Corrigir novamente');
        rg.addEventListener('click', busy(rg, async () => {
          try { await api('POST', `/api/answers/${a.id}/regrade`); toast('Correção refeita.'); pageResults(quizId, sel); } catch (e) { toast(e.message); }
        }));
        extra.push(rg);
        parts.push(h('div', { class: 'review' },
          h('div', { class: 'f' }, h('label', { class: 'small' }, `Nota (0 a ${fmt(a.maxPoints)})`), score),
          h('div', { class: 'j' }, h('label', { class: 'small' }, 'Justificativa'), just),
          save, ...extra));
      }
    }
    return h('div', { class: 'answer' }, parts);
  }

  function exportCsv() {
    const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const header = ['Posição', 'Aluno', ...questions.map((_, i) => `P${i + 1}`), 'Pontuação', 'Total possível', 'Situação'];
    const lines = [header.map(esc).join(';')];
    for (const r of ranking) {
      lines.push([r.position, r.name, ...questions.map(q => { const a = r.answers[q.id]; return a && a.score !== null ? fmt(a.score) : ''; }),
        fmt(r.total), fmt(r.maxTotal), r.finishedAt ? 'Concluído' : 'Em andamento'].map(esc).join(';'));
    }
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = h('a', { href: URL.createObjectURL(blob), download: `ranking-${quiz.title.replace(/[^\p{L}\p{N}]+/gu, '-').toLowerCase()}.csv` });
    document.body.append(a); a.click(); a.remove();
  }

  setPage(
    h('p', null, h('a', { href: `#/quiz/${id}` }, `← ${quiz.title}`)),
    h('div', { class: 'row between' }, h('h1', null, 'Respostas e ranking'),
      h('div', { class: 'row' },
        h('span', { class: `badge ${quiz.status}` }, STATUS[quiz.status]),
        h('button', { class: 'btn sm secondary', onclick: () => pageResults(id, sel) }, 'Atualizar'),
        ranking.length ? h('button', { class: 'btn sm secondary', onclick: exportCsv }, 'Baixar CSV') : null)),
    h('div', { class: 'stats' },
      h('div', { class: 'stat' }, h('span', { class: 'small muted' }, 'Participantes'), h('b', null, ranking.length)),
      h('div', { class: 'stat' }, h('span', { class: 'small muted' }, 'Concluíram'), h('b', null, finished)),
      h('div', { class: 'stat' }, h('span', { class: 'small muted' }, 'Média'), h('b', null, fmt(avg))),
      h('div', { class: 'stat' }, h('span', { class: 'small muted' }, 'Total possível'), h('b', null, fmt(quiz.totalPoints))),
    ),
    h('div', { class: 'card' },
      h('h2', null, 'Ranking'),
      h('p', { class: 'small muted' }, 'Ordenado da maior para a menor pontuação; alunos empatados ocupam a mesma posição. Clique em um aluno para ver as respostas e revisar notas. A lista se atualiza sozinha a cada 15 segundos.'),
      ranking.length ? h('div', { class: 'tablewrap' }, table) : h('p', { class: 'muted' }, quiz.status === 'draft' ? 'Publique o quiz e compartilhe o link para receber respostas.' : 'Nenhum aluno respondeu ainda.'),
      pendingAny ? h('p', { class: 'small muted' }, '“…” indica resposta escrita em correção.') : null,
    ),
    detail,
  );
  if (sel && ranking.some(r => r.participantId === sel)) showDetail(sel);
  if (selected !== undefined) window.scrollTo(0, scrollY);
  // Atualização automática (pausada enquanto o professor edita uma nota)
  clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    const active = document.activeElement;
    if (active && detail.contains(active) && active.tagName === 'INPUT') return;
    if (document.querySelector('.modal-bg')) return;
    if (location.hash === `#/quiz/${id}/resultados`) pageResults(id, sel);
  }, 15000);
}

render();
