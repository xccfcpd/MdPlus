// 自动保存草稿（崩溃恢复）、保存前本地历史快照与历史版本对话框
const test = require('node:test');
const assert = require('node:assert');
const { withEditor } = require('./helpers/app-env.cjs');

function installMockFs(w) {
  const files = new Map();
  const dirs = new Set();
  const removed = [];
  w.TauriApi.appDataDir = async () => 'C:/appdata';
  w.TauriApi.ensureDir = async ({ path }) => { dirs.add(path); };
  w.TauriApi.writeFile = async ({ path, content }) => { files.set(path, content); };
  w.TauriApi.readFile = async ({ path }) => {
    if (!files.has(path)) throw new Error('not found: ' + path);
    return { content: files.get(path), encoding: 'utf-8', bom: false, hadErrors: false };
  };
  w.TauriApi.removePath = async ({ path }) => {
    removed.push(path);
    if (!files.has(path)) throw new Error('not found: ' + path);
    files.delete(path);
  };
  return { files, dirs, removed };
}

test('autosave: 未保存修改写入草稿文件，全部保存后清理草稿', async () => {
  await withEditor({ captureInitErr: true }, async (w, ed) => {
    const fsMock = installMockFs(w);
    ed._recoveryAllowInTests = true;
    ed.activeTab.name = '未命名1';
    ed.cm.setValue('这是一段未保存的草稿内容');
    assert.strictEqual(ed.activeTab.isModified, true);
    await ed.saveAutoSaveDraftNow();
    const draftPath = 'C:/appdata/drafts/autosave.json';
    assert.ok(fsMock.files.has(draftPath), '应写入 drafts/autosave.json');
    const data = JSON.parse(fsMock.files.get(draftPath));
    assert.strictEqual(data.version, 1);
    assert.strictEqual(data.tabs.length, 1);
    assert.strictEqual(data.tabs[0].content, '这是一段未保存的草稿内容');
    assert.strictEqual(data.tabs[0].filePath, null, '未命名标签 filePath 为 null');

    // 保存后不再 dirty → 清理草稿文件
    ed.activeTab.savedContent = ed.activeTab.content;
    await ed.saveAutoSaveDraftNow();
    assert.strictEqual(fsMock.files.has(draftPath), false, '无未保存修改时应删除草稿文件');
  });
});

test('autosave: 关闭开关时不写入草稿', async () => {
  await withEditor({ captureInitErr: true }, async (w, ed) => {
    const fsMock = installMockFs(w);
    ed._recoveryAllowInTests = true;
    ed.settings.autoSaveDrafts = false;
    ed.cm.setValue('dirty');
    await ed.saveAutoSaveDraftNow();
    assert.strictEqual(fsMock.files.size, 0, '关闭自动草稿后不应写任何文件');
    ed.settings.autoSaveDrafts = true;
  });
});

test('crash recovery: 启动时读取草稿并恢复未命名标签与已保存文件的未保存修改', async () => {
  await withEditor({ captureInitErr: true }, async (w, ed) => {
    const fsMock = installMockFs(w);
    ed._recoveryAllowInTests = true;
    const draftPath = 'C:/appdata/drafts/autosave.json';
    fsMock.files.set(draftPath, JSON.stringify({
      version: 1, ts: Date.now(), tabs: [
        { name: '草稿未命名', filePath: null, kind: 'markdown', content: '未命名草稿正文' },
        { name: 'a.md', filePath: 'D:/notes/a.md', kind: 'markdown', content: '文件草稿正文' },
      ],
    }));
    let dialogArgs = null;
    ed.readFileNormalized = async (p) => (p === 'D:/notes/a.md' ? '磁盘旧内容' : '');
    ed.showSaveDialog = async (...args) => { dialogArgs = args; return 'save'; };
    ed.updatePreview = async () => {};
    ed.showToast = () => {};
    const n = await ed.restoreDraftOnStartup();
    assert.ok(dialogArgs && dialogArgs[1].includes('2'), '应提示有 2 个未保存草稿: ' + JSON.stringify(dialogArgs));
    assert.strictEqual(n, 2, '应恢复 2 个草稿');
    const untitled = ed.tabs.find((t) => t.content === '未命名草稿正文');
    assert.ok(untitled && untitled.filePath === null, '应恢复未命名草稿');
    assert.strictEqual(untitled.name, '草稿未命名');
    const fileTab = ed.tabs.find((t) => t.filePath === 'D:/notes/a.md');
    assert.ok(fileTab, '应恢复/更新已存在文件标签');
    assert.strictEqual(fileTab.content, '文件草稿正文');
    assert.strictEqual(fileTab.savedContent, '磁盘旧内容', 'savedContent 应为磁盘内容，使恢复的草稿保持未保存状态');
    assert.strictEqual(fileTab.isModified, true);
    assert.strictEqual(ed.cm.getValue(), '未命名草稿正文', '活动标签应为第一个恢复的草稿');
    // 恢复后草稿文件仍保留（直到用户保存或正常退出）
    assert.ok(fsMock.files.has(draftPath), '恢复后应重写草稿保持可恢复性');
  });
});

test('crash recovery: 用户选择丢弃草稿时删除草稿文件且不恢复标签', async () => {
  await withEditor({ captureInitErr: true }, async (w, ed) => {
    const fsMock = installMockFs(w);
    ed._recoveryAllowInTests = true;
    const draftPath = 'C:/appdata/drafts/autosave.json';
    fsMock.files.set(draftPath, JSON.stringify({
      version: 1, ts: Date.now(), tabs: [{ name: 'x', filePath: null, kind: 'markdown', content: 'discard me' }],
    }));
    ed.showSaveDialog = async () => 'discard';
    const beforeCount = ed.tabs.length;
    const n = await ed.restoreDraftOnStartup();
    assert.strictEqual(n, 0);
    assert.strictEqual(ed.tabs.length, beforeCount, '不应新增标签');
    assert.strictEqual(fsMock.files.has(draftPath), false, '丢弃时应删除草稿文件');
  });
});

test('snapshots: 每文件保留最近 20 份，超出淘汰最旧文件', async () => {
  await withEditor({ captureInitErr: true }, async (w, ed) => {
    const fsMock = installMockFs(w);
    ed._recoveryAllowInTests = true;
    const path = 'D:/notes/history.md';
    for (let i = 0; i < 22; i++) {
      await ed.saveSnapshotFor(path, 'version-' + i);
    }
    const key = require('../src/modules/recovery.js').fnv1aHex(path);
    const dir = 'C:/appdata/snapshots/' + key;
    const index = JSON.parse(fsMock.files.get(dir + '/index.json'));
    assert.strictEqual(index.snapshots.length, 20, '每个文件最多保留 20 份快照');
    const contentFiles = Array.from(fsMock.files.keys()).filter((k) => k.startsWith(dir + '/snap-') && k.endsWith('.md'));
    assert.strictEqual(contentFiles.length, 20, '快照正文文件也应只剩 20 个');
    assert.strictEqual(index.snapshots[0].size, 'version-21'.length);
    const newest = await ed.readSnapshotContent(path, index.snapshots[0].file);
    assert.strictEqual(newest, 'version-21', '最新快照内容应为最后一次保存的版本');
    // 列出的列表按时间倒序
    const list = await ed.listSnapshotsFor(path);
    assert.strictEqual(list.length, 20);
    assert.ok(list[0].ts >= list[19].ts);
  });
});

test('snapshots: saveFile 覆盖保存已有文件前保留旧版本快照', async () => {
  await withEditor({ captureInitErr: true }, async (w, ed) => {
    const fsMock = installMockFs(w);
    ed._recoveryAllowInTests = true;
    ed.activeTab.filePath = 'D:/notes/doc.md';
    ed.activeTab.name = 'doc.md';
    ed.activeTab.content = '旧内容';
    ed.activeTab.savedContent = '旧内容';
    ed.cm.setValue('新内容');
    ed.refreshFileMeta = async () => {};
    ed.saveSession = () => {};
    const key = require('../src/modules/recovery.js').fnv1aHex('D:/notes/doc.md');
    await ed.saveFile();
    assert.ok(fsMock.files.has('D:/notes/doc.md'), '应写入目标文件');
    assert.strictEqual(fsMock.files.get('D:/notes/doc.md'), '新内容');
    const afterIndex = JSON.parse(fsMock.files.get('C:/appdata/snapshots/' + key + '/index.json'));
    assert.strictEqual(afterIndex.snapshots.length, 1, '应新增 1 份快照');
    const snapContent = await ed.readSnapshotContent('D:/notes/doc.md', afterIndex.snapshots[0].file);
    assert.strictEqual(snapContent, '旧内容', '快照内容应为覆盖前的旧版本');
    assert.strictEqual(ed.activeTab.savedContent, '新内容');
  });
});

test('history dialog: 列出快照、预览并可恢复到编辑器（不改磁盘直到保存）', async () => {
  await withEditor({ captureInitErr: true }, async (w, ed) => {
    const fsMock = installMockFs(w);
    ed._recoveryAllowInTests = true;
    ed.activeTab.filePath = 'D:/notes/hist.md';
    ed.activeTab.name = 'hist.md';
    ed.activeTab.content = '当前内容';
    ed.activeTab.savedContent = '当前内容';
    ed.cm.setValue('当前内容');
    ed.updatePreview = async () => {};
    ed.showToast = () => {};
    await ed.saveSnapshotFor('D:/notes/hist.md', '历史版本一');
    await ed.saveSnapshotFor('D:/notes/hist.md', '历史版本二');
    await ed.showLocalHistory();
    const dlg = w.document.getElementById('history-dialog');
    assert.strictEqual(dlg.classList.contains('hidden'), false, '历史对话框应打开');
    const items = w.document.querySelectorAll('#history-list .history-item');
    assert.strictEqual(items.length, 2, '应列出 2 个快照');
    await ed._selectHistorySnapshot(ed._historyItems[0].file);
    assert.strictEqual(w.document.getElementById('history-preview').textContent, '历史版本二');
    assert.strictEqual(w.document.getElementById('history-restore').disabled, false);
    await ed.restoreSelectedSnapshot();
    assert.strictEqual(ed.cm.getValue(), '历史版本二', '编辑器应恢复为所选历史版本');
    assert.strictEqual(ed.activeTab.isModified, true, '恢复后应为未保存状态（等待 Ctrl+S）');
    assert.strictEqual(fsMock.files.get('D:/notes/hist.md'), undefined, '恢复不应立即写磁盘文件');
    assert.strictEqual(dlg.classList.contains('hidden'), true, '恢复后对话框关闭');
  });
});
