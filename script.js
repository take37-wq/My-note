'use strict';

/* macOS風メモアプリ。依存ライブラリ・通信・バックエンドは使用しません。 */
const DATA_KEY = 'macnotes_data_v1';
const SETTINGS_KEY = 'macnotes_settings_v1';
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `id-${Date.now()}-${Math.random().toString(36).slice(2)}`);
const now = () => new Date().toISOString();
const clone = value => JSON.parse(JSON.stringify(value));

const defaultData = () => {
  const folderId = uid();
  const stamp = now();
  return {
    version: 1,
    folders: [{ id: folderId, name: '個人', createdAt: stamp, order: 0 }],
    notes: [
      { id: uid(), title: '今日のアイデア', content: '<p>思いついたことを、ここに自由に書き留めておきましょう。</p><p>小さなアイデアも、あとから大切なヒントになるかもしれません。</p>', folderId, pinned: true, deleted: false, createdAt: stamp, updatedAt: stamp, deletedAt: null },
      { id: uid(), title: '買い物リスト', content: '<h2>今週買うもの</h2><ul><li>コーヒー豆</li><li>ノート</li><li>日用品</li></ul>', folderId, pinned: false, deleted: false, createdAt: stamp, updatedAt: stamp, deletedAt: null },
      { id: uid(), title: '今週のチェックリスト', content: '<h2>やること</h2><ul class="checklist"><li><input type="checkbox"><span>週の予定を確認する</span></li><li><input type="checkbox"><span>デスクを整理する</span></li><li><input type="checkbox"><span>読書の時間をつくる</span></li></ul>', folderId, pinned: false, deleted: false, createdAt: stamp, updatedAt: stamp, deletedAt: null },
      { id: uid(), title: 'プロジェクトメモ', content: '<h2>目的</h2><p>今月取り組むプロジェクトの概要をまとめる。</p><h2>次のステップ</h2><ol><li>必要な情報を集める</li><li>優先順位を決める</li><li>小さく始める</li></ol>', folderId, pinned: false, deleted: false, createdAt: stamp, updatedAt: stamp, deletedAt: null }
    ]
  };
};

const StorageManager = {
  load() {
    try {
      const raw = localStorage.getItem(DATA_KEY);
      if (!raw) { const data = defaultData(); this.save(data); return data; }
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.notes) || !Array.isArray(parsed.folders)) throw new Error('保存データの形式が正しくありません。');
      return normalizeData(parsed);
    } catch (error) {
      console.error(error);
      UI.toast('保存データを読み込めませんでした。バックアップを確認してください。', true);
      return defaultData();
    }
  },
  save(data) {
    try { localStorage.setItem(DATA_KEY, JSON.stringify(data)); return true; }
    catch (error) { console.error(error); UI.setSaveState('error'); UI.toast(error.name === 'QuotaExceededError' ? '保存容量が不足しています。JSONに書き出してバックアップしてください。' : '保存に失敗しました。ブラウザの保存設定を確認してください。', true); return false; }
  },
  loadSettings() {
    try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') || {}; }
    catch { return {}; }
  },
  saveSettings(settings) {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); return true; }
    catch { UI.toast('設定を保存できませんでした。', true); return false; }
  }
};
function normalizeData(data) {
  data.version = 1;
  data.folders = data.folders.map((f, i) => ({ id: String(f.id || uid()), name: String(f.name || '名称未設定').slice(0,100), createdAt: f.createdAt || now(), order: Number.isFinite(f.order) ? f.order : i }));
  const folderIds = new Set(data.folders.map(f => f.id));
  data.notes = data.notes.map(n => ({ id: String(n.id || uid()), title: String(n.title || ''), content: sanitizeHTML(String(n.content || '')), folderId: folderIds.has(n.folderId) ? n.folderId : null, pinned: !!n.pinned, deleted: !!n.deleted, createdAt: n.createdAt || now(), updatedAt: n.updatedAt || n.createdAt || now(), deletedAt: n.deletedAt || null }));
  return data;
}

const state = {
  data: StorageManager.load(), settings: StorageManager.loadSettings(),
  view: 'all', folderId: null, selectedId: null, query: '', saveTimer: null,
  dirty: false, lastSaved: null, pendingImport: null, dialogCallback: null,
  selectionRange: null, rendering: false
};

const NoteManager = {
  get(id) { return state.data.notes.find(n => n.id === id) || null; },
  create(folderId = null) {
    const note = { id: uid(), title: '', content: '', folderId, pinned: false, deleted: false, createdAt: now(), updatedAt: now(), deletedAt: null };
    state.data.notes.push(note); persistNow(); state.view = 'all'; state.folderId = null; state.selectedId = note.id; state.query = ''; $('#searchInput').value = ''; UI.render(); $('#noteTitle').focus();
    return note;
  },
  update(id, patch) { const note = this.get(id); if (!note) return; Object.assign(note, patch, { updatedAt: now() }); scheduleSave(); },
  trash(id) {
    const note = this.get(id); if (!note || note.deleted) return;
    if (!confirm(`「${note.title || '名称未設定'}」を最近削除した項目に移動しますか？`)) return;
    note.deleted = true; note.deletedAt = now(); note.updatedAt = now();
    if (state.selectedId === id) state.selectedId = null;
    persistNow(); UI.render(); UI.toast('メモを最近削除した項目に移動しました。');
  },
  restore(id) {
    const note = this.get(id); if (!note) return;
    note.deleted = false; note.deletedAt = null;
    if (!state.data.folders.some(f => f.id === note.folderId)) note.folderId = null;
    note.updatedAt = now(); state.view = note.folderId ? 'folder' : 'all'; state.folderId = note.folderId; state.selectedId = id;
    persistNow(); UI.render(); UI.toast('メモを復元しました。');
  },
  permanentlyDelete(id) {
    const note = this.get(id); if (!note) return;
    if (!confirm(`「${note.title || '名称未設定'}」を完全に削除します。この操作は取り消せません。`)) return;
    state.data.notes = state.data.notes.filter(n => n.id !== id); if (state.selectedId === id) state.selectedId = null;
    persistNow(); UI.render(); UI.toast('メモを完全に削除しました。');
  },
  duplicate(id) {
    const source = this.get(id); if (!source) return;
    const stamp = now(); const copy = { ...clone(source), id: uid(), title: source.title ? `${source.title} のコピー` : '名称未設定のコピー', createdAt: stamp, updatedAt: stamp, deleted: false, deletedAt: null };
    state.data.notes.push(copy); state.view = 'folder'; state.folderId = copy.folderId; state.selectedId = copy.id; persistNow(); UI.render(); UI.toast('メモを複製しました。');
  },
  move(id, folderId) {
    const note = this.get(id); if (!note) return;
    note.folderId = folderId; note.updatedAt = now(); persistNow();
    if (state.view === 'folder' && state.folderId !== folderId) state.selectedId = null;
    UI.render(); UI.toast('フォルダを移動しました。');
  },
  togglePin(id) { const note = this.get(id); if (!note) return; note.pinned = !note.pinned; note.updatedAt = now(); persistNow(); UI.render(); }
};
const FolderManager = {
  create(name) {
    name = name.trim(); if (!name) return;
    if (state.data.folders.some(f => f.name.toLocaleLowerCase() === name.toLocaleLowerCase())) { UI.toast('同じ名前のフォルダが既にあります。', true); return; }
    state.data.folders.push({ id: uid(), name, createdAt: now(), order: state.data.folders.length });
    persistNow(); UI.render(); UI.toast('フォルダを作成しました。');
  },
  rename(id, name) {
    name = name.trim(); const folder = state.data.folders.find(f => f.id === id); if (!folder || !name) return;
    if (state.data.folders.some(f => f.id !== id && f.name.toLocaleLowerCase() === name.toLocaleLowerCase())) { UI.toast('同じ名前のフォルダが既にあります。', true); return; }
    folder.name = name; persistNow(); UI.render();
  },
  remove(id) {
    const folder = state.data.folders.find(f => f.id === id); if (!folder) return;
    if (!confirm(`フォルダ「${folder.name}」を削除しますか？所属するメモは「すべてのメモ」に残ります。`)) return;
    state.data.folders = state.data.folders.filter(f => f.id !== id);
    state.data.notes.forEach(n => { if (n.folderId === id) n.folderId = null; });
    if (state.folderId === id) { state.view = 'all'; state.folderId = null; state.selectedId = null; }
    persistNow(); UI.render(); UI.toast('フォルダを削除しました。メモは保持されています。');
  }
};
const SearchManager = {
  getResults() {
    const deleted = state.view === 'trash'; const q = state.query.trim().toLocaleLowerCase();
    let notes = state.data.notes.filter(n => n.deleted === deleted);
    if (state.view === 'folder' && !deleted) notes = notes.filter(n => n.folderId === state.folderId);
    if (q) notes = notes.filter(n => `${n.title} ${htmlToText(n.content)}`.toLocaleLowerCase().includes(q));
    return notes.sort((a,b) => Number(b.pinned)-Number(a.pinned) || new Date(b.updatedAt)-new Date(a.updatedAt));
  }
};

// 保存・表示前のHTMLを許可タグ/属性だけに絞り込みます。
function sanitizeHTML(html) {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const allowed = new Set(['P','BR','DIV','SPAN','B','STRONG','I','EM','U','S','STRIKE','H2','H3','UL','OL','LI','A','BLOCKQUOTE','PRE','CODE','INPUT']);
  const walk = node => {
    [...node.childNodes].forEach(child => {
      if (child.nodeType === Node.COMMENT_NODE) { child.remove(); return; }
      if (child.nodeType !== Node.ELEMENT_NODE) return;
      if (!allowed.has(child.tagName)) {
        const fragment = doc.createDocumentFragment(); while (child.firstChild) fragment.append(child.firstChild); child.replaceWith(fragment); return;
      }
      [...child.attributes].forEach(attr => {
        const safe = (child.tagName === 'A' && attr.name === 'href') || (child.tagName === 'INPUT' && ['type','checked','disabled'].includes(attr.name)) || (child.tagName === 'UL' && attr.name === 'class' && attr.value === 'checklist');
        if (!safe) child.removeAttribute(attr.name);
      });
      if (child.tagName === 'A') {
        const href = child.getAttribute('href') || '';
        if (!/^(https?:|mailto:)/i.test(href)) child.removeAttribute('href');
        else { child.setAttribute('target','_blank'); child.setAttribute('rel','noopener noreferrer'); }
      }
      if (child.tagName === 'INPUT') {
        if (child.getAttribute('type') !== 'checkbox') { child.replaceWith(doc.createTextNode('')); return; }
        child.setAttribute('disabled','');
      }
      walk(child);
    });
  };
  walk(doc.body);
  return doc.body.innerHTML;
}
function htmlToText(html) { const doc = new DOMParser().parseFromString(html, 'text/html'); return doc.body.textContent || ''; }
function formatDate(value) {
  if (!value) return '';
  const d = new Date(value); if (Number.isNaN(d.getTime())) return '';
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return d.toLocaleTimeString('ja-JP',{hour:'2-digit',minute:'2-digit'});
  return d.toLocaleDateString('ja-JP',{month:'numeric',day:'numeric'});
}
function persistNow() {
  clearTimeout(state.saveTimer); state.dirty = false;
  const success = StorageManager.save(state.data);
  if (success) { state.lastSaved = now(); UI.setSaveState('saved'); }
  return success;
}
function scheduleSave() {
  state.dirty = true; UI.setSaveState('saving'); clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => {
    const success = StorageManager.save(state.data); state.dirty = !success;
    if (success) { state.lastSaved = now(); UI.setSaveState('saved'); $('#lastSavedAt').textContent = `保存 ${new Date(state.lastSaved).toLocaleTimeString('ja-JP',{hour:'2-digit',minute:'2-digit'})}`; }
  }, 350);
}

const EditorManager = {
  capture() {
    const note = NoteManager.get(state.selectedId); if (!note || note.deleted || $('#editorContent').hidden) return;
    note.title = $('#noteTitle').value;
    note.content = sanitizeHTML($('#noteBody').innerHTML);
    note.updatedAt = now(); state.dirty = true;
  },
  saveBeforeSwitch() { if (state.selectedId && !$('#editorContent').hidden) { this.capture(); persistNow(); } },
  updateStats() {
    const text = htmlToText($('#noteBody').innerHTML); const compact = text.replace(/\s/g,'');
    const words = text.trim() ? (text.match(/[A-Za-z0-9_]+|[^\s\x00-\xff]/g) || []).length : 0;
    $('#wordStats').textContent = `${text.length}文字 · 空白除外 ${compact.length} · ${words}単語`;
  },
  restoreChecklistState() {
    // 保存済みチェック状態を編集DOMへ反映。チェッククリック時はDOM全体を描画し直しません。
    $$('.note-body ul.checklist li', $('#noteBody')).forEach(li => {
      const input = $('input[type="checkbox"]', li); if (input) { input.disabled = false; li.classList.toggle('checked', input.checked); }
    });
  },
  focusFormat(command, value = null) {
    const editor = $('#noteBody'); editor.focus();
    try { document.execCommand(command, false, value); } catch (error) { console.warn('Formatting command unavailable', error); }
    this.onInput();
  },
  onInput() { this.capture(); scheduleSave(); this.updateStats(); },
  insertChecklist() {
    const editor = $('#noteBody'); editor.focus();
    const html = '<ul class="checklist"><li><input type="checkbox"><span>チェック項目</span></li></ul><p><br></p>';
    document.execCommand('insertHTML', false, html); this.onInput();
  },
  insertLink() {
    const url = prompt('リンク先のURLを入力してください（https:// または mailto:）'); if (!url) return;
    if (!/^(https?:\/\/|mailto:)/i.test(url.trim())) { UI.toast('https:// または mailto: で始まるURLを入力してください。', true); return; }
    this.focusFormat('createLink', url.trim());
  },
  applyBlock(tag) { this.focusFormat('formatBlock', tag); }
};

const ThemeManager = {
  apply(theme) {
    const resolved = theme === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : theme;
    document.documentElement.dataset.theme = resolved;
    $('#themeIcon').textContent = resolved === 'dark' ? '☀' : '☾';
    $('#themeLabel').textContent = resolved === 'dark' ? 'ライトモード' : 'ダークモード';
  },
  toggle() {
    const current = document.documentElement.dataset.theme || 'light';
    state.settings.theme = current === 'dark' ? 'light' : 'dark'; this.apply(state.settings.theme); StorageManager.saveSettings(state.settings);
  }
};

const UI = {
  toast(message, error = false) {
    const el = document.createElement('div'); el.className = `toast${error ? ' error' : ''}`; el.textContent = message; $('#toastRegion').append(el);
    setTimeout(() => el.remove(), 3000);
  },
  setSaveState(status) {
    const el = $('#saveStatus'); el.classList.toggle('saving', status === 'saving'); el.classList.toggle('error', status === 'error');
    const label = status === 'saving' ? '保存中...' : status === 'error' ? '保存エラー' : '保存済み'; $('span:last-child', el).textContent = label;
  },
  render() {
    this.renderSidebar(); this.renderList(); this.renderEditor();
  },
  renderSidebar() {
    $('#allCount').textContent = state.data.notes.filter(n => !n.deleted).length;
    $('#trashCount').textContent = state.data.notes.filter(n => n.deleted).length;
    $$('.nav-item[data-view]').forEach(button => button.classList.toggle('active', button.dataset.view === state.view));
    const list = $('#folderList'); list.replaceChildren();
    [...state.data.folders].sort((a,b) => a.order-b.order).forEach(folder => {
      const row = document.createElement('div'); row.className = `folder-item${state.view === 'folder' && state.folderId === folder.id ? ' active' : ''}`; row.dataset.folderId = folder.id;
      const symbol = document.createElement('span'); symbol.className = 'folder-symbol'; symbol.textContent = '▱';
      const name = document.createElement('span'); name.className = 'folder-name'; name.textContent = folder.name;
      const count = document.createElement('span'); count.className = 'folder-count'; count.textContent = state.data.notes.filter(n => !n.deleted && n.folderId === folder.id).length;
      const menu = document.createElement('button'); menu.className = 'folder-menu'; menu.textContent = '···'; menu.title = 'フォルダを管理'; menu.setAttribute('aria-label', `${folder.name}のメニュー`);
      menu.addEventListener('click', event => { event.stopPropagation(); const action = prompt(`「${folder.name}」\n1: 名前を変更\n2: フォルダを削除\n番号を入力してください`, '1'); if (action === '1') this.askText('フォルダ名を変更', folder.name, value => FolderManager.rename(folder.id, value)); else if (action === '2') FolderManager.remove(folder.id); });
      row.append(symbol,name,count,menu); row.addEventListener('click', () => { EditorManager.saveBeforeSwitch(); state.view = 'folder'; state.folderId = folder.id; state.selectedId = null; state.query = ''; $('#searchInput').value = ''; this.render(); }); list.append(row);
    });
    const collapsed = !!state.settings.sidebarCollapsed; $('#appShell').classList.toggle('sidebar-collapsed', collapsed);
    $('#sidebarToggle').title = collapsed ? 'サイドバーを展開' : 'サイドバーを折りたたむ';
  },
  renderList() {
    const notes = SearchManager.getResults(); const list = $('#noteList'); list.replaceChildren();
    const isTrash = state.view === 'trash';
    $('#listTitle').textContent = isTrash ? '最近削除した項目' : state.view === 'folder' ? (state.data.folders.find(f => f.id === state.folderId)?.name || 'フォルダ') : 'すべてのメモ';
    $('#listEyebrow').textContent = isTrash ? '削除済み' : 'メモ'; $('#resultCount').textContent = `${notes.length}件`;
    $('#clearSearch').parentElement.classList.toggle('has-value', !!state.query);
    if (!notes.length) {
      const empty = document.createElement('div'); empty.className = 'list-empty';
      const symbol = document.createElement('div'); symbol.className = 'empty-symbol'; symbol.textContent = state.query ? '⌕' : isTrash ? '⌫' : '▤';
      const heading = document.createElement('strong'); heading.textContent = state.query ? '検索結果がありません' : isTrash ? '最近削除した項目はありません' : state.view === 'folder' ? 'このフォルダは空です' : 'メモはまだありません';
      const desc = document.createElement('p'); desc.textContent = state.query ? '別のキーワードで検索してください。' : isTrash ? '削除したメモはここに表示されます。' : '＋ボタンから新しいメモを作成できます。'; empty.append(symbol,heading,desc); list.append(empty); return;
    }
    notes.forEach(note => {
      const card = document.createElement('article'); card.className = `note-card${state.selectedId === note.id ? ' selected' : ''}`; card.tabIndex = 0; card.setAttribute('role','button'); card.setAttribute('aria-label',note.title || '名称未設定');
      const title = document.createElement('h3'); title.className = 'note-card-title'; title.textContent = note.title.trim() || '名称未設定';
      const preview = document.createElement('div'); preview.className = 'note-card-preview'; preview.textContent = htmlToText(note.content).replace(/\s+/g,' ').trim() || '本文はありません';
      const meta = document.createElement('div'); meta.className = 'note-card-meta';
      if (note.pinned && !isTrash) { const pin = document.createElement('span'); pin.className = 'pin-mark'; pin.textContent = '★'; meta.append(pin); }
      const date = document.createElement('span'); date.className = 'date'; date.textContent = isTrash && note.deletedAt ? `削除 ${formatDate(note.deletedAt)}` : formatDate(note.updatedAt); meta.append(date);
      if (state.view === 'all' && note.folderId) { const folder = state.data.folders.find(f => f.id === note.folderId); if (folder) { const tag = document.createElement('span'); tag.className = 'folder-tag'; tag.textContent = `· ${folder.name}`; meta.append(tag); } }
      card.append(title,preview,meta); card.addEventListener('click', () => this.selectNote(note.id)); card.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.selectNote(note.id); } });
      if (isTrash) { card.title = 'クリックして選択。復元・完全削除は上部操作から'; }
      list.append(card);
    });
  },
  selectNote(id) {
    EditorManager.saveBeforeSwitch(); state.selectedId = id; this.renderList(); this.renderEditor();
  },
  renderEditor() {
    const note = NoteManager.get(state.selectedId); const valid = note && note.deleted === (state.view === 'trash');
    $('#editorEmpty').hidden = !!valid; $('#editorContent').hidden = !valid;
    if (!valid) return;
    $('#noteTitle').value = note.title; $('#noteBody').innerHTML = sanitizeHTML(note.content); $('#noteDate').textContent = `最終編集：${new Date(note.updatedAt).toLocaleString('ja-JP',{dateStyle:'medium',timeStyle:'short'})}`;
    const pin = $('#pinButton'); pin.textContent = note.pinned ? '★' : '☆'; pin.classList.toggle('active', note.pinned); pin.title = note.pinned ? 'ピン留めを解除' : 'ピン留め';
    const trash = note.deleted; $('#pinButton').hidden = trash; $('#duplicateButton').hidden = trash; $('#moveButton').hidden = trash; $('#deleteButton').hidden = trash;
    let restore = $('#restoreButton');
    if (trash && !restore) { restore = document.createElement('button'); restore.id = 'restoreButton'; restore.className = 'icon-button'; restore.textContent = '↶'; restore.title = '復元'; restore.setAttribute('aria-label','メモを復元'); restore.addEventListener('click', () => NoteManager.restore(state.selectedId)); $('#editorToolbarLeft')?.append(restore); $('#deleteButton').parentElement.append(restore); }
    if (restore) restore.hidden = !trash;
    let purge = $('#purgeButton');
    if (trash && !purge) { purge = document.createElement('button'); purge.id = 'purgeButton'; purge.className = 'icon-button danger-hover'; purge.textContent = '×'; purge.title = '完全削除'; purge.setAttribute('aria-label','完全削除'); purge.addEventListener('click', () => NoteManager.permanentlyDelete(state.selectedId)); $('#editorToolbarLeft')?.append(purge); $('#deleteButton').parentElement.append(purge); }
    if (purge) purge.hidden = !trash;
    EditorManager.restoreChecklistState(); EditorManager.updateStats(); $('#lastSavedAt').textContent = `更新 ${formatDate(note.updatedAt)}`; this.setSaveState('saved');
  },
  askText(title, initial, callback) {
    const dialog = $('#textDialog'); $('#textDialogTitle').textContent = title; $('#textDialogInput').value = initial || ''; state.dialogCallback = callback;
    if (dialog.showModal) dialog.showModal(); else { const value = prompt(title, initial || ''); if (value !== null) callback(value); }
    setTimeout(() => $('#textDialogInput').focus(), 0);
  }
};

const ImportExportManager = {
  export() {
    EditorManager.saveBeforeSwitch();
    const payload = { app: 'macnotes', version: 1, exportedAt: now(), data: clone(state.data), settings: clone(state.settings) };
    const blob = new Blob([JSON.stringify(payload,null,2)], {type:'application/json'}); const url = URL.createObjectURL(blob); const a = document.createElement('a');
    const date = new Date().toISOString().slice(0,10); a.href = url; a.download = `notes-backup-${date}.json`; document.body.append(a); a.click(); a.remove(); URL.revokeObjectURL(url); UI.toast('JSONバックアップを書き出しました。');
  },
  validate(payload) {
    if (!payload || typeof payload !== 'object' || payload.app !== 'macnotes' || payload.version !== 1 || !payload.data || !Array.isArray(payload.data.notes) || !Array.isArray(payload.data.folders)) throw new Error('このファイルは対応したメモのバックアップではありません。');
    const ids = new Set();
    payload.data.folders.forEach(f => { if (!f || typeof f.id !== 'string' || typeof f.name !== 'string' || ids.has(f.id)) throw new Error('フォルダ情報が不正です。'); ids.add(f.id); });
    const noteIds = new Set();
    payload.data.notes.forEach(n => { if (!n || typeof n.id !== 'string' || typeof n.title !== 'string' || typeof n.content !== 'string' || noteIds.has(n.id)) throw new Error('メモ情報が不正です。'); noteIds.add(n.id); if (n.content.length > 5_000_000) throw new Error('メモ本文が大きすぎます。'); });
    return { data: normalizeData(clone(payload.data)), settings: payload.settings && typeof payload.settings === 'object' ? payload.settings : {} };
  },
  async read(file) {
    if (!file) return;
    try {
      if (file.size > 25 * 1024 * 1024) throw new Error('ファイルサイズが大きすぎます（上限25MB）。');
      const parsed = JSON.parse(await file.text()); const validated = this.validate(parsed);
      state.pendingImport = validated; $('#importSummary').textContent = `${validated.data.notes.length}件のメモ、${validated.data.folders.length}個のフォルダを検出しました。取り込み方法を選択してください。`;
      $('#importDialog').showModal();
    } catch (error) { UI.toast(`読み込みエラー：${error.message}`, true); }
    $('#importFile').value = '';
  },
  commit(mode) {
    const incoming = state.pendingImport; if (!incoming) return;
    // 検証済みデータをメモリ上で完成させてから、一度だけ保存します。
    let next;
    if (mode === 'replace') next = clone(incoming.data);
    else {
      next = clone(state.data); const folderMap = new Map(); const usedFolderIds = new Set(next.folders.map(f => f.id));
      incoming.data.folders.forEach(f => { const id = usedFolderIds.has(f.id) ? uid() : f.id; usedFolderIds.add(id); folderMap.set(f.id,id); next.folders.push({...f,id,order:next.folders.length}); });
      const usedNoteIds = new Set(next.notes.map(n => n.id)); incoming.data.notes.forEach(n => { const id = usedNoteIds.has(n.id) ? uid() : n.id; usedNoteIds.add(id); next.notes.push({...n,id,folderId:folderMap.get(n.folderId) || (next.folders.some(f=>f.id===n.folderId)?n.folderId:null)}); });
    }
    if (!StorageManager.save(next)) return;
    state.data = next; if (mode === 'replace') state.settings = {...incoming.settings}; state.pendingImport = null;
    StorageManager.saveSettings(state.settings); state.selectedId = null; state.view = 'all'; state.folderId = null; state.query = ''; $('#searchInput').value = ''; ThemeManager.apply(state.settings.theme || 'system'); UI.render(); UI.toast('バックアップを読み込みました。');
  }
};

const ShortcutManager = {
  init() {
    document.addEventListener('keydown', event => {
      const mac = /Mac|iPhone|iPad/.test(navigator.platform); const mod = mac ? event.metaKey : event.ctrlKey;
      const target = event.target; const tag = target?.tagName; const typing = target?.isContentEditable || ['INPUT','TEXTAREA','SELECT'].includes(tag);
      if (mod && event.key.toLowerCase() === 'n') { event.preventDefault(); EditorManager.saveBeforeSwitch(); NoteManager.create(state.view === 'folder' ? state.folderId : null); return; }
      if (mod && event.key.toLowerCase() === 'f') { event.preventDefault(); $('#searchInput').focus(); $('#searchInput').select(); return; }
      if (mod && event.shiftKey && event.key.toLowerCase() === 's') { event.preventDefault(); toggleSidebar(); return; }
      if (mod && event.key.toLowerCase() === 's') { event.preventDefault(); if (state.selectedId) { EditorManager.capture(); persistNow(); UI.toast('保存しました。'); } return; }
      if (mod && event.key.toLowerCase() === 'd' && !typing) { event.preventDefault(); if (state.selectedId && state.view !== 'trash') NoteManager.duplicate(state.selectedId); return; }
      if (mod && ['b','i','u'].includes(event.key.toLowerCase()) && target === $('#noteBody')) { event.preventDefault(); EditorManager.focusFormat(({b:'bold',i:'italic',u:'underline'})[event.key.toLowerCase()]); return; }
      if ((event.key === 'Backspace' || event.key === 'Delete') && !typing && !event.metaKey && !event.ctrlKey && !event.altKey) {
        const active = document.activeElement; if (active?.closest('.note-card') || active === document.body || active === $('#noteList')) {
          if (state.selectedId && state.view !== 'trash') { event.preventDefault(); NoteManager.trash(state.selectedId); }
        }
      }
    });
  }
};
function toggleSidebar() { state.settings.sidebarCollapsed = !state.settings.sidebarCollapsed; StorageManager.saveSettings(state.settings); UI.renderSidebar(); }

function bindEvents() {
  $('#sidebarNewNote').addEventListener('click', () => NoteManager.create(state.view === 'folder' ? state.folderId : null));
  $('#listNewNote').addEventListener('click', () => NoteManager.create(state.view === 'folder' ? state.folderId : null));
  $('#editorNewNote').addEventListener('click', () => NoteManager.create(state.view === 'folder' ? state.folderId : null));
  $('#emptyNewNote').addEventListener('click', () => NoteManager.create(state.view === 'folder' ? state.folderId : null));
  $('#newFolderButton').addEventListener('click', () => UI.askText('新しいフォルダ', '', value => FolderManager.create(value)));
  $('#folderAddInline').addEventListener('click', () => UI.askText('新しいフォルダ', '', value => FolderManager.create(value)));
  $('#sidebarToggle').addEventListener('click', toggleSidebar);
  $$('.nav-item[data-view]').forEach(button => button.addEventListener('click', () => { EditorManager.saveBeforeSwitch(); state.view = button.dataset.view; state.folderId = null; state.selectedId = null; state.query = ''; $('#searchInput').value = ''; UI.render(); }));
  $('#searchInput').addEventListener('input', event => { state.query = event.target.value; UI.renderList(); });
  $('#clearSearch').addEventListener('click', () => { state.query = ''; $('#searchInput').value = ''; UI.renderList(); $('#searchInput').focus(); });
  $('#noteTitle').addEventListener('input', () => { EditorManager.onInput(); });
  $('#noteBody').addEventListener('input', () => EditorManager.onInput());
  $('#noteBody').addEventListener('blur', () => { if (state.selectedId) { EditorManager.capture(); persistNow(); } });
  $('#noteBody').addEventListener('paste', event => {
    const clipboard = event.clipboardData; if (!clipboard) return;
    const html = clipboard.getData('text/html'); const text = clipboard.getData('text/plain');
    if (html) { event.preventDefault(); document.execCommand('insertHTML', false, sanitizeHTML(html)); }
    else if (text) { event.preventDefault(); document.execCommand('insertText', false, text); }
    EditorManager.onInput();
  });
  $('#noteBody').addEventListener('click', event => {
    if (event.target.matches('input[type="checkbox"]')) {
      const li = event.target.closest('li'); if (li) { li.classList.toggle('checked', event.target.checked); if (event.target.checked) event.target.setAttribute('checked',''); else event.target.removeAttribute('checked'); }
      EditorManager.onInput(); event.stopPropagation();
    }
  });
  $$('.format-button[data-command]').forEach(button => button.addEventListener('mousedown', e => e.preventDefault()));
  $$('.format-button[data-command]').forEach(button => button.addEventListener('click', () => EditorManager.focusFormat(button.dataset.command)));
  $$('.format-button[data-block]').forEach(button => button.addEventListener('mousedown', e => e.preventDefault()));
  $$('.format-button[data-block]').forEach(button => button.addEventListener('click', () => EditorManager.applyBlock(button.dataset.block)));
  $('#checklistButton').addEventListener('mousedown', e => e.preventDefault()); $('#checklistButton').addEventListener('click', () => EditorManager.insertChecklist());
  $('#linkButton').addEventListener('mousedown', e => e.preventDefault()); $('#linkButton').addEventListener('click', () => EditorManager.insertLink());
  $('#removeFormatButton').addEventListener('mousedown', e => e.preventDefault()); $('#removeFormatButton').addEventListener('click', () => EditorManager.focusFormat('removeFormat'));
  $('#pinButton').addEventListener('click', () => NoteManager.togglePin(state.selectedId));
  $('#duplicateButton').addEventListener('click', () => NoteManager.duplicate(state.selectedId));
  $('#moveButton').addEventListener('click', () => {
    const note = NoteManager.get(state.selectedId); if (!note) return;
    const options = state.data.folders.map((f,i) => `${i+1}: ${f.name}`).join('\n');
    const answer = prompt(`移動先のフォルダ番号を入力してください。\n0: すべてのメモ（フォルダなし）\n${options}`, '0');
    if (answer === null) return; const index = Number(answer); if (index === 0) NoteManager.move(note.id,null); else if (Number.isInteger(index) && index > 0 && index <= state.data.folders.length) NoteManager.move(note.id,state.data.folders[index-1].id); else UI.toast('有効な番号を入力してください。',true);
  });
  $('#deleteButton').addEventListener('click', () => NoteManager.trash(state.selectedId));
  $('#themeToggle').addEventListener('click', () => ThemeManager.toggle());
  $('#exportButton').addEventListener('click', () => ImportExportManager.export());
  $('#importButton').addEventListener('click', () => $('#importFile').click());
  $('#importFile').addEventListener('change', e => ImportExportManager.read(e.target.files[0]));
  $('#confirmImport').addEventListener('click', event => { event.preventDefault(); const mode = $('input[name="importMode"]:checked').value; if (confirm(mode === 'replace' ? '現在のデータを置き換えます。続行しますか？' : 'バックアップの内容を追加します。続行しますか？')) { $('#importDialog').close(); ImportExportManager.commit(mode); } });
  $('#textDialogConfirm').addEventListener('click', event => { event.preventDefault(); const value = $('#textDialogInput').value; if (!value.trim()) { UI.toast('フォルダ名を入力してください。',true); return; } $('#textDialog').close(); state.dialogCallback?.(value); state.dialogCallback = null; });
  $('#textDialogForm').addEventListener('submit', event => { event.preventDefault(); $('#textDialogConfirm').click(); });
  window.addEventListener('beforeunload', () => { if (state.selectedId && !$('#editorContent').hidden) EditorManager.capture(); if (state.dirty) StorageManager.save(state.data); });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => { if (!state.settings.theme || state.settings.theme === 'system') ThemeManager.apply('system'); });
}

function init() {
  if (!state.settings.theme) state.settings.theme = 'system';
  ThemeManager.apply(state.settings.theme);
  if (state.settings.sidebarCollapsed == null) state.settings.sidebarCollapsed = false;
  bindEvents(); ShortcutManager.init(); UI.render();
}
init();
