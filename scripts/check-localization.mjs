import assert from 'node:assert/strict';
import { translate } from '../plugins/codex-reader/src/localization.mjs';
assert.equal(translate('我的书架'), 'My library');
assert.equal(translate('阅读 设计心理学.pdf'), 'Read 设计心理学.pdf');
assert.equal(translate('导入完成 · 已添加 2 本 · 1 本导入失败'), 'Import complete · Added 2 · 1 failed');
assert.equal(translate('PDF · 第 3 / 20 页'), 'PDF · Page 3 / 20');
assert.equal(translate('A book title'), 'A book title');
console.log('PASS · localized UI messages preserve book names');
