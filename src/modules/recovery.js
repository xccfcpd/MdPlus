// 自动保存草稿（崩溃恢复）与保存前本地历史快照（recovery）
//
// 存储位置：Rust 命令 app_data_dir 返回的应用数据目录：
//   <appData>/drafts/autosave.json          当前所有「有未保存修改」标签的草稿
//   <appData>/snapshots/<hash>/index.json   某文件的快照元数据（最多保留最近 20 份）
//   <appData>/snapshots/<hash>/snap-<ts>.md 快照正文
// IPC 复用既有 read_file / write_file / ensure_dir / remove_path / app_data_dir，无需新增 Rust 命令。
(function () {
  'use strict';
  // 惰性取 Tab 构造函数：本模块也可被 Node 单测直接 require（无全局 TMConst）
  const getTabCtor = () => {
    if (typeof TMConst !== 'undefined' && TMConst && TMConst.Tab) return TMConst.Tab;
    if (typeof window !== 'undefined' && window.TMConst && window.TMConst.Tab) return window.TMConst.Tab;
    throw new Error('Tab constructor unavailable');
  };

  const MAX_SNAPSHOTS_PER_FILE = 20;
  const DRAFT_DEBOUNCE_MS = 1200;

  function fnv1aHex(str) {
    const s = String(str || '').toLowerCase().replace(/\\/g, '/');
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return ('00000000' + h.toString(16)).slice(-8);
  }

  const mixin = {
      initRecovery() {
        this._autoSaveTimer = null;
        // 编辑即触发防抖草稿保存（不阻塞输入；失败静默）
        if (this.cm && !this._recoveryBound) {
          this._recoveryBound = true;
          this.cm.on('change', () => {
            if (this.scheduleAutoSaveDraft) this.scheduleAutoSaveDraft();
          });
        }
      },
      _recoveryAvailable() {
        return typeof TauriApi !== 'undefined' && TauriApi && typeof TauriApi.isAvailable === 'function' && TauriApi.isAvailable();
      },
      // 真实桌面 WebView 才自动启用草稿/快照（jsdom 单测默认不触发 IPC / 定时器；
      // 需要覆盖这些链路的单测可显式置 _recoveryAllowInTests = true）。
      _recoveryAllowed() {
        if (!this._recoveryAvailable()) return false;
        if (this._recoveryAllowInTests === true) return true;
        const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
        return !/jsdom/i.test(ua);
      },
      _joinPath(dir, name) {
        if (!dir) return name;
        const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
        return dir.replace(/[\\/]+$/, '') + sep + name;
      },
      async _getAppDataDir() {
        if (this._appDataDirCache) return this._appDataDirCache;
        const d = await TauriApi.appDataDir({});
        if (!d || typeof d !== 'string') throw new Error('app_data_dir 返回无效');
        this._appDataDirCache = d;
        return d;
      },
      async _ensureAppSubdir(sub) {
        if (!this._recoveryAvailable()) return null;
        const base = await this._getAppDataDir();
        const dir = this._joinPath(base, sub);
        try { await TauriApi.ensureDir({ path: dir }); } catch (_) { /* 已存在或并发创建 */ }
        return dir;
      },
      async _readAppText(path) {
        try {
          const res = await TauriApi.readFile({ path: path });
          if (typeof res === 'string') return res;
          if (res && typeof res.content === 'string') return res.content;
          return null;
        } catch (_) {
          return null;
        }
      },
      _draftFilePath(dir) {
        return this._joinPath(dir, 'autosave.json');
      },
      _collectDirtyDraftTabs() {
        return (this.tabs || [])
          .filter((t) => t && t.isModified && t.kind !== 'image' && typeof t.content === 'string')
          .map((t) => ({
            name: t.name || '',
            filePath: t.filePath || null,
            kind: t.kind || 'markdown',
            content: t.content,
          }));
      },
      scheduleAutoSaveDraft() {
        if (!this.settings || this.settings.autoSaveDrafts === false) return;
        if (!this._recoveryAllowed()) return;
        if (this._autoSaveTimer) clearTimeout(this._autoSaveTimer);
        this._autoSaveTimer = setTimeout(() => {
          this._autoSaveTimer = null;
          this.saveAutoSaveDraftNow().catch(() => {});
        }, DRAFT_DEBOUNCE_MS);
      },
      async saveAutoSaveDraftNow() {
        if (!this.settings || this.settings.autoSaveDrafts === false) return;
        if (!this._recoveryAllowed()) return;
        try {
          const dir = await this._ensureAppSubdir('drafts');
          if (!dir) return;
          const file = this._draftFilePath(dir);
          const tabs = this._collectDirtyDraftTabs();
          if (!tabs.length) {
            try { await TauriApi.removePath({ path: file }); } catch (_) { /* 不存在即忽略 */ }
            return;
          }
          const payload = JSON.stringify({ version: 1, ts: Date.now(), tabs: tabs });
          await TauriApi.writeFile({ path: file, content: payload });
        } catch (e) {
          // 自动保存失败不打扰写作，仅记录诊断
          console.warn('[recovery] 保存草稿失败:', e && e.message ? e.message : e);
        }
      },
      async clearAutoSaveDraft() {
        if (this._autoSaveTimer) { clearTimeout(this._autoSaveTimer); this._autoSaveTimer = null; }
        if (!this._recoveryAllowed()) return;
        try {
          const dir = await this._ensureAppSubdir('drafts');
          if (!dir) return;
          await TauriApi.removePath({ path: this._draftFilePath(dir) });
        } catch (_) { /* 文件不存在 / 无权限时忽略 */ }
      },
      // 启动时调用：读取上次异常退出遗留的草稿并询问是否恢复。
      // 返回恢复的草稿数（0 表示没有可恢复内容 / 用户放弃 / 不可用）。
      async restoreDraftOnStartup() {
        if (!this.settings || this.settings.autoSaveDrafts === false) return 0;
        if (!this._recoveryAllowed()) return 0;
        let dir = null;
        let raw = null;
        try {
          const base = await this._getAppDataDir();
          dir = this._joinPath(base, 'drafts');
          raw = await this._readAppText(this._draftFilePath(dir));
        } catch (e) {
          console.warn('[recovery] 读取草稿失败:', e && e.message ? e.message : e);
          return 0;
        }
        if (!raw) return 0;
        let data = null;
        try { data = JSON.parse(raw); } catch (_) { data = null; }
        const entries = (data && data.version === 1 && Array.isArray(data.tabs) ? data.tabs : [])
          .filter((d) => d && typeof d === 'object' && typeof d.content === 'string' &&
            ((typeof d.filePath === 'string' && d.filePath) || d.content.trim() !== ''))
          .map((d) => ({
            name: typeof d.name === 'string' ? d.name : '',
            filePath: (typeof d.filePath === 'string' && d.filePath) ? d.filePath : null,
            kind: typeof d.kind === 'string' ? d.kind : 'markdown',
            content: d.content,
          }));
        if (!entries.length) return 0;
        // 过滤掉与当前已加载内容完全一致的草稿（不是有效未保存修改）
        const meaningful = entries.filter((d) => {
          if (!d.filePath) return true;
          const existing = (this.tabs || []).find((t) => t.filePath === d.filePath);
          return !existing || existing._loaded === false || existing.content !== d.content;
        });
        if (!meaningful.length) {
          // 草稿与现状无差异：清掉陈旧草稿，避免每次启动都问
          try { await TauriApi.removePath({ path: this._draftFilePath(dir) }); } catch (_) {}
          return 0;
        }
        let result = 'cancel';
        try {
          result = await this.showSaveDialog(
            '恢复未保存的草稿',
            `检测到上次异常退出时还有 ${meaningful.length} 个文档未保存，是否恢复草稿？`,
            '恢复草稿', '丢弃草稿', '稍后'
          );
        } catch (_) { result = 'cancel'; }
        if (result === 'discard') {
          try { await TauriApi.removePath({ path: this._draftFilePath(dir) }); } catch (_) {}
          return 0;
        }
        if (result !== 'save') return 0;

        const restoredTabs = [];
        for (const d of meaningful) {
          if (d.filePath) {
            let tab = (this.tabs || []).find((t) => t.filePath === d.filePath);
            let diskContent = '';
            try { diskContent = await this.readFileNormalized(d.filePath); } catch (_) { diskContent = ''; }
            if (!tab) {
              const Tab = getTabCtor();
              tab = new Tab(d.name || d.filePath.split(/[/\\]/).pop(), d.content, d.filePath, d.kind || 'markdown');
              this.tabs.push(tab);
            }
            tab.kind = d.kind || tab.kind || 'markdown';
            tab.content = d.content;
            tab.savedContent = diskContent;
            tab._loaded = true;
            tab._loadError = false;
            restoredTabs.push(tab);
          } else {
            const name = d.name || `${this.t('untitled')}${this.untitledCounter++}`;
            const Tab = getTabCtor();
            const tab = new Tab(name, d.content, null, 'markdown');
            this.tabs.push(tab);
            restoredTabs.push(tab);
          }
        }
        if (!restoredTabs.length) return 0;
        // 激活第一个恢复的标签并加载到编辑器
        const idx = this.tabs.indexOf(restoredTabs[0]);
        if (idx >= 0) this.activeTabIndex = idx;
        const active = this.activeTab;
        if (active) {
          this._editorTab = active;
          this.cm.setValue(active.content || '');
          active._loaded = true;
          if (typeof this._syncEditorModeFor === 'function') this._syncEditorModeFor(active);
          this.cm.clearHistory();
          this.updateTabBar();
          this.updateTabDisplay();
          if (typeof this.syncViewModeToTab === 'function') this.syncViewModeToTab();
          try { await this.updatePreview(false, active.content || ''); } catch (_) {}
          if (typeof this.updateWordCount === 'function') this.updateWordCount(active.content || '');
          if (typeof this.updateOutline === 'function') this.updateOutline(active.content || '');
          if (typeof this.highlightTreeActiveFile === 'function') this.highlightTreeActiveFile();
        }
        try { if (typeof this.showToast === 'function') this.showToast(`已恢复 ${restoredTabs.length} 个未保存草稿`, 'success'); } catch (_) {}
        // 恢复后的修改仍处于未保存状态：立即重写草稿（保留可恢复性，直到用户保存或正常退出）
        try { await this.saveAutoSaveDraftNow(); } catch (_) {}
        return restoredTabs.length;
      },

      // ===== 本地历史快照 =====
      async _snapshotDir(path) {
        if (!path) return null;
        const dir = await this._ensureAppSubdir('snapshots');
        if (!dir) return null;
        const key = fnv1aHex(path);
        const sub = this._joinPath(dir, key);
        try { await TauriApi.ensureDir({ path: sub }); } catch (_) {}
        return sub;
      },
      async _readSnapshotIndex(dir, path) {
        const raw = await this._readAppText(this._joinPath(dir, 'index.json'));
        if (raw) {
          try {
            const data = JSON.parse(raw);
            if (data && Array.isArray(data.snapshots)) {
              return {
                version: 1,
                path: path || data.path || '',
                name: data.name || (path ? path.split(/[/\\]/).pop() : ''),
                snapshots: data.snapshots.filter((s) => s && typeof s.file === 'string' && s.file && Number.isFinite(s.ts)),
              };
            }
          } catch (_) { /* 损坏则重建 */ }
        }
        return { version: 1, path: path || '', name: path ? path.split(/[/\\]/).pop() : '', snapshots: [] };
      },
      // 把 content 作为 path 的一份历史快照写入；最多保留最近 20 份。
      // 返回写入的条目或 null。任何失败都不阻断保存流程。
      async saveSnapshotFor(path, content) {
        if (!this.settings || this.settings.snapshotOnSave === false) return null;
        if (!this._recoveryAllowed()) return null;
        if (!path || typeof content !== 'string' || content === '') return null;
        try {
          const dir = await this._snapshotDir(path);
          if (!dir) return null;
          const index = await this._readSnapshotIndex(dir, path);
          const ts = Date.now();
          let file = `snap-${ts}.md`;
          let seq = 0;
          while (index.snapshots.some((s) => s.file === file)) { seq++; file = `snap-${ts}-${seq}.md`; }
          await TauriApi.writeFile({ path: this._joinPath(dir, file), content: content });
          index.snapshots.unshift({ file: file, ts: ts, size: content.length });
          const removed = [];
          while (index.snapshots.length > MAX_SNAPSHOTS_PER_FILE) removed.push(index.snapshots.pop());
          for (const r of removed) {
            try { await TauriApi.removePath({ path: this._joinPath(dir, r.file) }); } catch (_) {}
          }
          index.path = path;
          index.name = path.split(/[/\\]/).pop();
          await TauriApi.writeFile({ path: this._joinPath(dir, 'index.json'), content: JSON.stringify(index) });
          return { file: file, ts: ts, size: content.length };
        } catch (e) {
          console.warn('[recovery] 保存历史快照失败:', e && e.message ? e.message : e);
          return null;
        }
      },
      async listSnapshotsFor(path) {
        if (!path || !this._recoveryAllowed()) return [];
        try {
          const dir = await this._snapshotDir(path);
          if (!dir) return [];
          const index = await this._readSnapshotIndex(dir, path);
          return index.snapshots.slice().sort((a, b) => b.ts - a.ts);
        } catch (_) {
          return [];
        }
      },
      async readSnapshotContent(path, file) {
        if (!path || !file || !this._recoveryAllowed()) return null;
        try {
          const dir = await this._snapshotDir(path);
          if (!dir) return null;
          return await this._readAppText(this._joinPath(dir, file));
        } catch (_) {
          return null;
        }
      },
      initHistoryDialog() {
        const dlg = document.getElementById('history-dialog');
        if (!dlg || dlg.dataset.bound) return;
        dlg.dataset.bound = '1';
        const close = () => this.closeLocalHistory();
        const closeBtn = document.getElementById('history-close');
        if (closeBtn) closeBtn.addEventListener('click', close);
        const cancelBtn = document.getElementById('history-cancel');
        if (cancelBtn) cancelBtn.addEventListener('click', close);
        dlg.addEventListener('mousedown', (e) => { if (e.target === dlg) close(); });
        const listEl = document.getElementById('history-list');
        if (listEl) {
          listEl.addEventListener('click', (e) => {
            const row = e.target.closest && e.target.closest('[data-history-file]');
            if (!row) return;
            this._selectHistorySnapshot(row.dataset.historyFile);
          });
        }
        const restoreBtn = document.getElementById('history-restore');
        if (restoreBtn) restoreBtn.addEventListener('click', () => this.restoreSelectedSnapshot());
        document.addEventListener('keydown', (e) => {
          if (e.key === 'Escape' && this._historyOpen) { this.closeLocalHistory(); e.preventDefault(); }
        }, true);
      },
      async showLocalHistory() {
        this.initHistoryDialog();
        const dlg = document.getElementById('history-dialog');
        if (!dlg) return;
        const tab = this.activeTab;
        if (!tab || !tab.filePath) {
          this.setStatus(this.t('needSaveFirst') || '请先保存文件');
          return;
        }
        this._historyPath = tab.filePath;
        this._historySelected = null;
        this._historySelectedContent = null;
        dlg.classList.remove('hidden');
        this._historyOpen = true;
        const nameEl = document.getElementById('history-file-name');
        if (nameEl) nameEl.textContent = tab.filePath;
        const previewEl = document.getElementById('history-preview');
        if (previewEl) previewEl.textContent = '';
        const restoreBtn = document.getElementById('history-restore');
        if (restoreBtn) restoreBtn.disabled = true;
        const listEl = document.getElementById('history-list');
        if (listEl) listEl.innerHTML = '<div class="history-empty">加载中…</div>';
        const items = await this.listSnapshotsFor(tab.filePath);
        this._historyItems = items;
        if (this._historyOpen) this._renderHistoryList();
      },
      _renderHistoryList() {
        const listEl = document.getElementById('history-list');
        if (!listEl) return;
        const items = this._historyItems || [];
        if (!items.length) {
          listEl.innerHTML = '<div class="history-empty">暂无历史版本（每次保存覆盖已有文件前会自动保留快照）</div>';
          return;
        }
        listEl.innerHTML = items.map((s) => {
          let timeText = '';
          try { timeText = new Date(s.ts).toLocaleString(); } catch (_) { timeText = String(s.ts); }
          const sizeKb = s.size >= 1024 ? (s.size / 1024).toFixed(1) + ' KB' : (s.size || 0) + ' B';
          const active = this._historySelected === s.file ? ' active' : '';
          return '<button type="button" class="history-item' + active + '" data-history-file="' + String(s.file).replace(/"/g, '&quot;') + '">' +
            '<span class="history-time">' + timeText + '</span><span class="history-size">' + sizeKb + '</span></button>';
        }).join('');
      },
      async _selectHistorySnapshot(file) {
        if (this._historySelected === file && this._historySelectedContent != null) return;
        this._historySelected = file;
        this._renderHistoryList();
        const content = await this.readSnapshotContent(this._historyPath, file);
        if (this._historySelected !== file) return;
        this._historySelectedContent = content;
        const previewEl = document.getElementById('history-preview');
        if (previewEl) previewEl.textContent = content == null ? '（快照读取失败）' : content;
        const restoreBtn = document.getElementById('history-restore');
        if (restoreBtn) restoreBtn.disabled = content == null;
      },
      closeLocalHistory() {
        const dlg = document.getElementById('history-dialog');
        if (dlg) dlg.classList.add('hidden');
        this._historyOpen = false;
        this._historySelected = null;
        this._historySelectedContent = null;
      },
      async restoreSelectedSnapshot() {
        const path = this._historyPath;
        const content = this._historySelectedContent;
        const tab = this.activeTab;
        if (!path || content == null || !tab || tab.filePath !== path) return;
        // 恢复当前未保存内容前，先为它留一份快照，避免误点丢稿
        if (tab.content !== tab.savedContent) {
          try { await this.saveSnapshotFor(path, tab.content); } catch (_) {}
        }
        tab.content = content;
        if (tab === this._editorTab || tab === this.activeTab) {
          this.cm.setValue(content);
          tab.content = content;
        }
        this.updateTabDisplay();
        try { await this.updatePreview(false, content); } catch (_) {}
        if (typeof this.updateWordCount === 'function') this.updateWordCount(content);
        if (typeof this.updateOutline === 'function') this.updateOutline(content);
        if (typeof this.scheduleAutoSaveDraft === 'function') this.scheduleAutoSaveDraft();
        this.closeLocalHistory();
        if (typeof this.showToast === 'function') this.showToast('已恢复到所选历史版本（尚未写入磁盘，按 Ctrl+S 保存）', 'success');
      },
  };

  const api = { mixin, fnv1aHex, MAX_SNAPSHOTS_PER_FILE };
  window.TMRecovery = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
