import { settings } from './review-config.js';

const byId = id => document.getElementById(id);
const sheet = byId('review-dialog');
const content = byId('review-content');
const status = byId('review-status');
const identity = byId('review-identity');
const targetMap = new Map([...document.querySelectorAll('.comment-target')].map(el => [el.id, el]));
const retiredTargets = new Map(Object.entries(JSON.parse(byId('retired-review-elements')?.textContent ?? '{}')));
const demo = !settings.supabaseUrl || !settings.publishableKey;
const demoComments = [];
const nameStorageKey = 'esp-review-comment-author-v2';
const visitId = globalThis.crypto?.randomUUID?.();
let db, authorSession, comments = [], marked, requestId = 0;
let currentName = localStorage.getItem(nameStorageKey) ?? '';
let deleteControls = [];

function el(tag, value) {
  const node = document.createElement(tag);
  if (value !== undefined) node.textContent = value;
  return node;
}
function action(label, click) {
  const node = el('button', label);
  node.type = 'button';
  node.addEventListener('click', click);
  return node;
}
function checked(result) {
  if (result.error) throw result.error;
  return result.data;
}
function nameFor(id) {
  return targetMap.get(id)?.dataset.label ?? retiredTargets.get(id) ?? id;
}
function when(value) {
  return new Date(value).toLocaleString('ru-RU');
}
function mark(id) {
  marked?.classList.remove('review-selected');
  marked = targetMap.get(id);
  marked?.classList.add('review-selected');
}
function jump(id) {
  if (retiredTargets.has(id)) {
    show({ mode: 'thread', id });
    return;
  }
  if (!targetMap.has(id)) return;
  if (sheet.open) sheet.close();
  mark(id);
  marked.scrollIntoView({ block: 'center', inline: 'center' });
  marked.focus({ preventScroll: true });
}
function fragment() {
  return location.hash.slice(1).split(':')[0];
}
function goToLink(event, id) {
  event.preventDefault();
  history.pushState(null, '', '#' + id);
  jump(id);
}
function anchor(id) {
  const node = el('a', retiredTargets.has(id) ? 'Открыть архивное обсуждение' : 'Показать на схеме');
  node.className = 'review-link';
  node.href = '#' + id;
  node.addEventListener('click', event => goToLink(event, id));
  return node;
}

function missingDeleteMigration(error) {
  return ['42703', 'PGRST202', 'PGRST204'].includes(error?.code);
}
async function loadComments(includeDeleted = true) {
  if (demo) return [...demoComments];
  const result = [];
  const columns = 'id,target_key,parent_id,author_name,body,created_at' + (includeDeleted ? ',deleted_at' : '');
  for (let start = 0;; start += 500) {
    const response = await db.from('esp_review_comments').select(columns)
      .order('created_at').order('id').range(start, start + 499);
    if (includeDeleted && missingDeleteMigration(response.error)) return loadComments(false);
    const rows = checked(response);
    result.push(...rows);
    if (rows.length < 500) return result;
  }
}
function sameName(left, right) {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}
function updateName(name) {
  currentName = name.trim();
  try { localStorage.setItem(nameStorageKey, currentName); } catch {}
  for (const { button, author } of deleteControls) {
    button.hidden = !currentName || !sameName(currentName, author);
  }
}
function authorField() {
  const person = el('input');
  person.maxLength = 80;
  person.required = true;
  person.autocomplete = 'name';
  person.placeholder = 'Имя, которое увидят участники';
  person.value = currentName;
  person.addEventListener('input', () => updateName(person.value));
  const label = el('label', 'Имя автора');
  label.append(person);
  return { person, label };
}
function visibleThreads(rows) {
  const byCommentId = new Map(rows.map(row => [row.id, row]));
  const visible = new Set();
  for (const row of rows) {
    if (row.deleted_at) continue;
    for (let current = row; current && !visible.has(current.id); current = byCommentId.get(current.parent_id)) {
      visible.add(current.id);
    }
  }
  return rows.filter(row => visible.has(row.id));
}
async function deleteComment(comment, button, currentView) {
  const author = currentName;
  if (!author || !sameName(author, comment.author_name)) return;
  if (!window.confirm('Удалить этот комментарий? Ответы в ветке сохранятся.')) return;
  button.disabled = true;
  try {
    if (demo) {
      const row = demoComments.find(row => row.id === comment.id);
      Object.assign(row, { deleted_at: new Date().toISOString(), author_name: 'Удалено', body: 'Комментарий удалён.' });
    } else {
      const result = await db.rpc('esp_review_delete_as', { p_id: comment.id, p_name: author });
      if (missingDeleteMigration(result.error)) {
        throw new Error('Владелец ещё не включил удаление по имени в Supabase.');
      }
      const removed = checked(result);
      if (!removed) throw new Error('Комментарий уже удалён или у тебя нет доступа к удалению.');
    }
    await show(currentView);
  } catch (error) {
    status.textContent = error.message || 'Не удалось удалить комментарий.';
  } finally { button.disabled = false; }
}
function threadList(id, currentView, parent = null, depth = 0, index) {
  const tree = index ?? comments.reduce((map, row) => {
    if (row.target_key === id) {
      const key = row.parent_id ?? null;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(row);
    }
    return map;
  }, new Map());
  const region = el('div');
  if (depth && depth <= 4) region.className = 'review-replies';
  for (const comment of tree.get(parent) ?? []) {
    const article = el('article');
    article.className = 'review-comment';
    article.id = 'review-comment-' + comment.id;
    const time = el('time', when(comment.created_at));
    time.dateTime = comment.created_at;
    if (comment.deleted_at) {
      article.append(el('p', 'Комментарий удалён.'), time);
    } else {
      article.append(el('strong', comment.author_name), time, el('p', comment.body),
        action('Ответить', () => show({ mode: 'thread', id, reply: comment })));
      const remove = action('Удалить', () => deleteComment(comment, remove, currentView));
      remove.className = 'review-delete';
      remove.hidden = !currentName || !sameName(currentName, comment.author_name);
      deleteControls.push({ button: remove, author: comment.author_name });
      article.append(remove);
    }
    article.append(threadList(id, currentView, comment.id, depth + 1, tree));
    region.append(article);
  }
  return region;
}
function commentForm(id, parent) {
  const form = el('form');
  form.className = 'review-form';
  if (parent) form.append(el('strong', 'Ответ для ' + parent.author_name));
  const { person, label: personLabel } = authorField();
  const message = el('textarea');
  message.required = true;
  message.rows = 3;
  message.maxLength = 2500;
  message.placeholder = 'Текст комментария';
  const messageLabel = el('label', 'Комментарий');
  messageLabel.append(message);
  const submit = el('button', parent ? 'Отправить ответ' : 'Оставить комментарий');
  form.append(personLabel, messageLabel, submit);
  if (parent) form.append(action('Отменить ответ', () => show({ mode: 'thread', id })));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const author = person.value.trim(), body = message.value.trim();
    if (!author || !body) { status.textContent = 'Укажи имя автора и текст комментария.'; return; }
    submit.disabled = true;
    try {
      if (demo) {
        demoComments.push({ id: crypto.randomUUID(), target_key: id, parent_id: parent?.id ?? null,
          author_name: author, body, created_at: new Date().toISOString() });
      } else {
        await prepareAuthor();
        checked(await db.rpc('esp_review_post', {
          p_target: id, p_parent: parent?.id ?? null, p_name: author, p_body: body,
        }));
      }
      updateName(author);
      await show({ mode: 'thread', id });
    } catch (error) {
      status.textContent = error.message || 'Комментарий не сохранился. Попробуй ещё раз.';
    } finally { submit.disabled = false; }
  });
  return form;
}

async function show(next) {
  const currentRequest = ++requestId;
  status.textContent = 'Загрузка…';
  content.replaceChildren();
  deleteControls = [];
  byId('review-title').textContent = next.mode === 'all' ? 'Все комментарии' : nameFor(next.id);
  if (!sheet.open) sheet.showModal();
  try {
    const allRows = await loadComments();
    if (currentRequest !== requestId) return;
    const rows = visibleThreads(allRows);
    comments = rows;
    if (next.mode === 'all') {
      const user = el('div');
      user.className = 'review-form';
      user.append(authorField().label);
      content.append(user);
      const ids = [...new Set(rows.map(row => row.target_key))];
      if (!ids.length) content.append(el('p', 'Комментариев пока нет.'));
      for (const id of ids) {
        const section = el('section');
        section.className = 'review-thread';
        section.append(el('h3', nameFor(id)), anchor(id), threadList(id, next));
        if (!retiredTargets.has(id)) section.append(action('Открыть обсуждение', () => show({ mode:'thread', id })));
        content.append(section);
      }
    } else {
      mark(next.id);
      const nav = el('div');
      nav.className = 'review-nav';
      if (!retiredTargets.has(next.id)) nav.append(anchor(next.id));
      nav.append(action('Все комментарии', () => show({ mode:'all' })));
      content.append(nav);
      if (retiredTargets.has(next.id)) content.append(el('p', 'Элемент убран из текущей схемы. Обсуждение сохранено.'));
      content.append(commentForm(next.id, next.reply), threadList(next.id, { mode: 'thread', id: next.id }));
      if (!comments.some(row => row.target_key === next.id)) content.append(el('p', 'Комментариев пока нет.'));
    }
    status.textContent = '';
  } catch (error) {
    if (currentRequest === requestId) status.textContent = error.message || 'Не удалось загрузить данные.';
  }
}
async function prepareAuthor() {
  if (authorSession) return;
  const result = await db.auth.signInAnonymously();
  if (result.error?.code === 'anonymous_provider_disabled') {
    throw new Error('Возможность писать комментарии пока не включена владельцем.');
  }
  authorSession = checked(result).session;
  if (!authorSession) throw new Error('Не удалось открыть сессию для комментария.');
}
function recordVisit() {
  if (!visitId) return;
  db.rpc('esp_review_record_visit', { p_visit: visitId }).then(result => {
    if (result.error) console.error(result.error);
  });
}
for (const [id, target] of targetMap) {
  const open = () => {
    history.replaceState(null, '', '#' + id);
    show({ mode: 'thread', id });
  };
  target.addEventListener('click', open);
  target.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); }
  });
}
byId('review-all').addEventListener('click', () => show({ mode: 'all' }));

try {
  if (demo) {
    identity.textContent = 'Демо: комментарии доступны в этой вкладке до её закрытия или обновления.';
  } else {
    identity.textContent = 'Подключение…';
    const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.4/+esm');
    db = createClient(settings.supabaseUrl, settings.publishableKey);
    authorSession = checked(await db.auth.getSession()).session;
    db.auth.onAuthStateChange((_event, session) => { authorSession = session; });
    identity.textContent = 'Для комментария укажи имя. Все комментарии видны участникам по ссылке.';
    recordVisit();
  }
  const openFragment = () => { const id = fragment(); if (targetMap.has(id) || retiredTargets.has(id)) jump(id); };
  addEventListener('hashchange', openFragment);
  addEventListener('popstate', openFragment);
  requestAnimationFrame(openFragment);
} catch (error) {
  identity.textContent = 'Хранилище комментариев недоступно. Проверь подключение.';
  console.error(error);
}
