'use strict';
/* Tela de participação do aluno */

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'disabled') el.disabled = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const $app = document.getElementById('app');
const code = (location.pathname.match(/\/q\/([a-z0-9]+)/) || [])[1];
const KEY = `quiz-sessao-${code}`;
const storage = {
  get() { try { return localStorage.getItem(KEY); } catch { return null; } },
  set(v) { try { localStorage.setItem(KEY, v); } catch { /* modo privado */ } },
  del() { try { localStorage.removeItem(KEY); } catch { /* ignore */ } },
};
let token = storage.get();

async function api(method, url, body) {
  const opt = { method, headers: {} };
  if (method !== 'GET') { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body || {}); }
  let res;
  try { res = await fetch(url, opt); } catch { throw Object.assign(new Error('Sem conexão com o servidor. Verifique sua internet e tente novamente.'), { network: true }); }
  let data = {};
  try { data = await res.json(); } catch { /* vazio */ }
  if (!res.ok) throw Object.assign(new Error(data.error || `Erro ${res.status}`), { status: res.status });
  return data;
}
const show = (...n) => { $app.replaceChildren(...n); };
const card = (...n) => h('div', { class: 'card' }, ...n);
const errorBox = msg => h('div', { class: 'alert error', role: 'alert' }, msg);

async function start() {
  if (!code) return show(card(h('h1', null, 'Link inválido'), h('p', null, 'Confira o link enviado pelo professor.')));
  if (token) {
    try { return renderState(await api('GET', `/api/public/session/${token}`)); }
    catch (e) { if (e.status === 404) { storage.del(); token = null; } else return show(card(errorBox(e.message), h('button', { class: 'btn', onclick: start }, 'Tentar novamente'))); }
  }
  let info;
  try { info = await api('GET', `/api/public/quiz/${code}`); }
  catch (e) { return show(card(h('h1', null, 'Quiz indisponível'), h('p', null, e.message))); }
  renderIntro(info);
}

function renderIntro(info) {
  if (info.status !== 'published') {
    return show(card(h('h1', null, info.title), h('div', { class: 'alert warn' }, 'Este quiz foi encerrado e não aceita novas respostas.')));
  }
  const name = h('input', { type: 'text', id: 'nome', autocomplete: 'name', maxlength: '80', placeholder: 'Digite seu nome completo' });
  const btn = h('button', { class: 'btn big', type: 'submit', disabled: true }, 'Começar quiz');
  const msg = h('div');
  name.addEventListener('input', () => { btn.disabled = name.value.trim().length < 2; });
  const form = h('form', { onsubmit: async e => {
    e.preventDefault();
    if (btn.disabled) return;
    btn.disabled = true; msg.replaceChildren();
    try {
      const r = await api('POST', `/api/public/quiz/${code}/start`, { name: name.value });
      token = r.token; storage.set(token);
      renderState(r.state);
    } catch (err) { msg.replaceChildren(errorBox(err.message)); btn.disabled = false; }
  } },
    h('h1', null, info.title),
    info.description ? h('p', { class: 'muted pre' }, info.description) : null,
    h('p', null, `${info.total} pergunta(s). Uma pergunta por vez; depois de enviada, a resposta não pode ser alterada.`),
    msg,
    h('div', { class: 'field' }, h('label', { for: 'nome' }, 'Seu nome'), name),
    btn,
  );
  show(card(form));
  name.focus();
}

function renderState(st) {
  if (st.finished) {
    return show(card(h('div', { class: 'done' },
      h('div', { class: 'check', 'aria-hidden': 'true' }, '✓'),
      h('h1', null, 'Quiz concluído. Suas respostas foram enviadas.'),
      h('p', { class: 'muted' }, `${st.name} — ${st.quizTitle}`),
      h('button', { class: 'btn ghost', onclick: () => { storage.del(); token = null; start(); } }, 'Responder com outro nome neste aparelho'),
    )));
  }
  if (st.closed) {
    return show(card(h('h1', null, st.quizTitle), h('div', { class: 'alert warn' }, 'O professor encerrou este quiz. Novas respostas não são mais aceitas.')));
  }
  renderQuestion(st);
}

function renderQuestion(st) {
  const q = st.question;
  let value = null; // texto ou índice da alternativa
  const send = h('button', { class: 'btn big', type: 'submit', disabled: true }, 'Enviar resposta');
  const msg = h('div');
  const refresh = () => { send.disabled = sending || value === null || (typeof value === 'string' && !value.trim()); };
  let sending = false;

  let input;
  if (q.type === 'text') {
    input = h('textarea', { id: 'resp', maxlength: '5000', placeholder: 'Escreva sua resposta aqui', 'aria-label': 'Sua resposta' });
    input.addEventListener('input', () => { value = input.value; refresh(); });
  } else {
    const buttons = q.options.map((o, k) => h('button', { type: 'button', class: 'choice', role: 'radio', 'aria-checked': 'false', onclick: () => {
      value = k;
      buttons.forEach((b, j) => { b.classList.toggle('sel', j === k); b.setAttribute('aria-checked', String(j === k)); });
      refresh();
    } }, h('span', { class: 'dot', 'aria-hidden': 'true' }), h('span', null, h('strong', null, `${String.fromCharCode(65 + k)}) `), o)));
    input = h('div', { role: 'radiogroup', 'aria-label': 'Alternativas' }, buttons);
  }

  const form = h('form', { onsubmit: async e => {
    e.preventDefault();
    if (sending || send.disabled) return; // evita envios duplicados por cliques repetidos
    sending = true; refresh(); send.textContent = 'Enviando…'; msg.replaceChildren();
    const body = { questionId: q.id };
    if (q.type === 'text') body.text = value; else body.optionIndex = value;
    try {
      const next = await api('POST', `/api/public/session/${token}/answer`, body);
      renderState(next);
      window.scrollTo(0, 0);
    } catch (err) {
      sending = false; send.textContent = 'Enviar resposta'; refresh();
      msg.replaceChildren(errorBox(err.message));
      if (err.status === 403) setTimeout(start, 1500);
    }
  } },
    h('div', { class: 'row between' }, h('strong', null, `Pergunta ${st.index} de ${st.total}`), h('span', { class: 'small muted' }, st.name)),
    (() => { const bar = h('div'); bar.style.width = `${((st.index - 1) / st.total) * 100}%`; return h('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(st.total), 'aria-valuenow': String(st.index - 1) }, bar); })(),
    h('div', { class: 'qprompt' }, q.prompt),
    input,
    msg,
    h('div', { class: 'field' }),
    send,
  );
  show(card(form));
  if (q.type === 'text') input.focus();
}

start();
