// Run in a clean checkout with Node.js and Playwright + Chromium available.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const fs = require('node:fs/promises');

const start = pathToFileURL(path.resolve(__dirname, '../start.html')).href;
const quick = ['Q01', 'D73', 'Q02', 'Q08', 'Q10'];
const sample = '星星\n<img src=x onerror="alert(1)">';
const legacy = { version: 1, group: 1, answers: { Q01: sample, D02: '晚班，周二休息。' } };
const other = { version: 1, group: 0, answers: { Q03: '新草稿' } };

async function run(browser, test, width = 1260) {
  const page = await browser.newPage({ offline: true, viewport: { width, height: 800 } });
  page.setDefaultTimeout(5000);
  const events = [];
  page.on('pageerror', err => events.push(err.message));
  page.on('request', req => { if (/^https?:/.test(req.url())) events.push(req.url()); });
  page.on('websocket', socket => events.push(socket.url()));
  await page.addInitScript(() => {
    // Never use the device clipboard, even on the permission-denied path.
    const log = window.copyLog = { denied: false, attempts: [], writes: [], reads: 0 };
    const read = async () => { log.reads++; throw new Error('Unexpected clipboard read'); };
    Object.defineProperty(navigator, 'clipboard', { value: {
      read, readText: read,
      async writeText(text) {
        log.attempts.push(text);
        if (log.denied) throw new DOMException('Denied', 'NotAllowedError');
        log.writes.push(text);
      }
    } });
    document.execCommand = () => false;
  });
  let expected;
  page.on('dialog', dialog => {
    if (dialog.type() !== 'confirm' || !expected?.pattern.test(dialog.message())) {
      events.push(dialog.type() + ' ' + dialog.message());
      return dialog.dismiss();
    }
    const { accept } = expected;
    expected = null;
    return accept ? dialog.accept() : dialog.dismiss();
  });
  async function confirmAction(action, pattern, accept = true) {
    expected = { pattern, accept };
    await Promise.all([page.waitForEvent('dialog'), action()]);
    assert.equal(expected, null);
  }
  const get = id => page.locator('#' + id);
  const fields = () => get('fields').locator('textarea').evaluateAll(items => items.map(item => item.id));
  const box = id => get('choices').locator('input[value="' + id + '"]');
  async function go(button, screen) {
    await get(button).click();
    await get(screen).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      screen + ' overflows at ' + width + 'px');
  }
  async function checkSelection(n, total) {
    assert.equal(await get('selection').innerText(), '已选 ' + n + ' / ' + total + ' 题');
    assert.equal(await get('prepare').isDisabled(), n === 0);
    assert.equal(await get('clearSelection').isDisabled(), n === 0);
    assert.equal(await get('selectAll').isDisabled(), n === total);
    assert.equal(await get('choices').locator('input:checked').count(), n);
    assert.equal(await get('choices').locator('.answer').count(), total);
  }
  async function checkCleared() {
    assert.equal(await get('choices').locator('input:checked').count(), 0);
    assert.equal(await get('shareText').inputValue(), '');
  }
  async function copy(button, field, denied = false) {
    const text = await get(field).inputValue();
    assert.ok(text.trim() && await get(field).evaluate(el => el.readOnly));
    await page.evaluate(deny => {
      Object.assign(window.copyLog, { denied: deny, attempts: [], writes: [] });
    }, denied);
    await get(button).click();
    const log = await page.evaluate(() => window.copyLog);
    assert.deepEqual(log.attempts, [text]);
    assert.deepEqual(log.writes, denied ? [] : [text]);
    assert.equal(await get(field).inputValue(), text);
  }
  async function download(id) {
    const [file] = await Promise.all([page.waitForEvent('download'), get(id).click()]);
    assert.equal(file.suggestedFilename(), id === 'save' ? 'copilot-draft.json' : 'copilot-answers.md');
    return fs.readFile(await file.path(), 'utf8');
  }
  async function load(obj, button = 'load') {
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), get(button).click()]);
    await picker.setFiles({
      name: 'sample.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(obj))
    });
  }
  try {
    await page.goto(start);
    await get('home').waitFor();
    await test({ page, get, fields, box, go, checkSelection, checkCleared, copy, download, load, confirmAction });
    assert.equal(await page.evaluate(() => window.copyLog.reads), 0);
    assert.deepEqual(events, []);
    console.log('PASS: ' + test.name + ' (' + width + 'px)');
  } finally {
    await page.close();
  }
}

async function entryPoints({ get, go, copy }) {
  await go('instant', 'tryScreen');
  await copy('copyIntro', 'introText');
  await copy('copyIntro', 'introText', true);
  await go('introBack', 'home');
  await go('longTerm', 'guide');
  await go('guideBack', 'home');
  await go('begin', 'formScreen');
  assert.ok(await get('save').isDisabled());
  assert.ok(await get('review').isDisabled());
}

async function firstVisit({ page, get, go, box, checkSelection, checkCleared, download, load, confirmAction }) {
  await go('begin', 'formScreen');
  await get('Q01').fill('小满');
  await get('D73').fill('阿树');
  await get('Q02').fill('这句不分享');
  const draft = JSON.parse(await download('save'));
  await go('skip', 'tryScreen');
  assert.doesNotMatch(await get('introText').inputValue(), /小满|阿树|这句不分享/);
  await go('introBack', 'home');
  assert.match(await get('beginLabel').innerText(), /继续/);
  await confirmAction(() => get('discard').click(), /清空/);
  await load(draft, 'resume');
  await get('formScreen').waitFor();
  assert.equal(await get('Q02').inputValue(), '这句不分享');
  await go('review', 'pick');
  await checkSelection(0, 3);
  for (const id of ['Q01', 'D73']) await box(id).check();
  await go('prepare', 'ready');
  const before = await get('shareText').inputValue();
  assert.ok(await get('scrollHint').isHidden());
  assert.match(before, /我的昵称】\s+小满\s+【我给你取的名字】\s+阿树/);
  assert.doesNotMatch(before, /这句不分享/);
  await get('readyGuide').locator('summary').first().click();
  await get('readyGuide').locator('.steps').waitFor();
  assert.equal(await get('shareText').inputValue(), before);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await confirmAction(() => get('finish').click(), /清空/, false);
  assert.equal(await get('shareText').inputValue(), before);
  await confirmAction(() => get('finish').click(), /清空/);
  await get('home').waitFor();
  await checkCleared();
  assert.ok(await get('discard').isHidden());
  await page.goBack();
  await get('formScreen').waitFor();
  assert.equal(await get('Q01').inputValue(), '');
  assert.ok(await get('review').isDisabled());
  assert.deepEqual(await page.evaluate(() => window.copyLog.attempts), []);
}

async function navigation({ get, fields, go, download, load, confirmAction }) {
  await go('begin', 'formScreen');
  assert.deepEqual(await fields(), quick);
  assert.equal(await get('mobile').inputValue(), '-1');
  assert.ok(await get('prev').isHidden() && await get('next').isHidden());
  await get('D73').fill('先说重点');
  await get('Q01').fill(sample);
  const draft = JSON.parse(await download('save'));
  assert.equal(draft.version, 1);
  assert.equal(draft.group, 0);
  assert.equal(draft.quick, true);
  assert.deepEqual(draft.answers, { Q01: sample, D73: '先说重点' });
  await confirmAction(() => get('reset').click(), /清空/);
  await load(draft);
  await get('notice').filter({ hasText: /已恢复草稿/ }).waitFor();
  assert.deepEqual(await fields(), quick);
  assert.equal(await get('D73').inputValue(), draft.answers.D73);
  for (let i = 0; i <= 10; i++) {
    await get('mobile').selectOption(String(i));
    const ids = Array.from({ length: i ? 8 : 10 }, (_, j) =>
      (i ? 'D' : 'Q') + String((i ? (i - 1) * 8 : 0) + j + 1).padStart(2, '0'));
    assert.deepEqual(await fields(), ids);
    if (!i) assert.equal(await get('Q01').inputValue(), sample);
  }
  assert.ok(await get('next').isHidden());
  assert.equal(await get('D73').inputValue(), draft.answers.D73);
  await get('prev').click();
  assert.equal(await get('mobile').inputValue(), '9');
  await get('next').click();
  await get('D80').fill('最后一题');
  const full = JSON.parse(await download('save'));
  assert.equal(full.version, 1);
  assert.equal(full.group, 10);
  assert.deepEqual(full.answers, { ...draft.answers, D80: '最后一题' });
  await get('mobile').selectOption('-1');
  assert.deepEqual(await fields(), quick);
  assert.equal(await get('Q01').inputValue(), sample);
}

async function legacyDrafts({ get, go, box, checkSelection, checkCleared, download, load, confirmAction }) {
  await go('begin', 'formScreen');
  await load(legacy);
  await get('D02').waitFor();
  const reset = () => get('reset').click();
  await confirmAction(reset, /清空/, false);
  assert.equal(await get('D02').inputValue(), legacy.answers.D02);
  await confirmAction(() => load(other), /替换/, false);
  assert.equal(await get('D02').inputValue(), legacy.answers.D02);
  await load({ version: 1, group: 0, answers: { bad: {} } });
  await get('notice').filter({ hasText: /无法读取/ }).waitFor();
  assert.equal(await get('D02').inputValue(), legacy.answers.D02);
  await go('review', 'pick');
  await checkSelection(0, 2);
  assert.equal(await get('choices').locator('img').count(), 0);
  assert.equal(await get('choices').locator('.answer').first().textContent(), sample);
  await get('selectAll').click();
  await checkSelection(2, 2);
  await get('clearSelection').click();
  await checkSelection(0, 2);
  await get('selectAll').click();
  await go('prepare', 'ready');
  const md = await download('export');
  assert.ok(md.includes('    星星\n    <img') && md.includes('晚班') && !md.includes('Q02'));
  assert.equal((md.match(/^## /gm) || []).length, 2);
  await go('revise', 'formScreen');
  await checkCleared();
  const mixed = { version: 1, group: 0, answers: { Q01: '甲\r\r## 乙\r\n丙\n丁' } };
  await confirmAction(() => load(mixed), /替换/);
  await get('Q03').waitFor();
  assert.equal(await get('Q01').inputValue(), '甲\n\n## 乙\n丙\n丁');
  await go('review', 'pick');
  await checkSelection(0, 1);
  await box('Q01').check();
  await go('prepare', 'ready');
  const normalized = await download('export');
  assert.ok(normalized.endsWith('    甲\n    \n    ## 乙\n    丙\n    丁\n'));
  assert.equal((normalized.match(/^## /gm) || []).length, 1);
}

async function selectiveSharing({ page, get, go, box, checkSelection, checkCleared, copy, download }) {
  const bottom = () => page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }));
  async function feedback(pattern) {
    await get('feedback').filter({ hasText: pattern }).waitFor();
    // Playwright's click can auto-scroll. Check the result without scrolling it into view.
    await page.waitForFunction(() => {
      const rect = document.getElementById('feedback').getBoundingClientRect();
      return rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight;
    });
  }
  await go('begin', 'formScreen');
  await get('Q01').fill(sample);
  await get('Q02').fill('私下保留' + '长'.repeat(1996));
  await get('D73').fill('只留在草稿');
  await get('mobile').selectOption('10');
  await get('D80').fill('只分享最后一题');
  await bottom();
  await go('review', 'pick');
  await checkSelection(0, 4);
  assert.ok(await get('choices').evaluate(c => c.scrollWidth <= c.clientWidth));
  await box('Q02').check();
  await checkSelection(1, 4);
  await go('close', 'formScreen');
  await checkCleared();
  await bottom();
  await go('review', 'pick');
  await checkSelection(0, 4);
  await box('D80').check();
  await checkSelection(1, 4);
  await bottom();
  await go('prepare', 'ready');
  const share = await get('shareText').inputValue();
  const excluded = /Q01|Q02|D73|星星|私下保留|只留在草稿|<img/;
  assert.match(share, /只分享最后一题/);
  assert.doesNotMatch(share, excluded);
  await bottom();
  await copy('copyShare', 'shareText');
  await feedback(/已复制|复制成功/);
  await bottom();
  await copy('copyShare', 'shareText', true);
  await feedback(/手动|无法|失败/);
  await bottom();
  const one = await download('export');
  await feedback(/下载/);
  assert.match(one, /^## D80 .+\n\n    只分享最后一题\n$/m);
  assert.doesNotMatch(one, excluded);
  assert.equal((one.match(/^## /gm) || []).length, 1);
  await go('revise', 'formScreen');
  await checkCleared();
  const full = JSON.parse(await download('save'));
  assert.deepEqual(full.answers, {
    Q01: sample, Q02: '私下保留' + '长'.repeat(1996), D73: '只留在草稿', D80: '只分享最后一题'
  });
  await go('review', 'pick');
  await checkSelection(0, 4);
  await get('selectAll').click();
  await go('prepare', 'ready');
  const md = await download('export');
  assert.deepEqual(Array.from(md.matchAll(/^## (\w+) /gm), m => m[1]), ['Q01', 'D73', 'Q02', 'D80']);
  assert.ok(await get('scrollHint').isVisible());
}

async function staleReads({ page, get, go, confirmAction, load }) {
  // Hold one file read until a reset or a newer import has completed.
  async function holdRead(obj) {
    await page.evaluate(draft => {
      const pending = new Promise(resolve => { window.releaseRead = resolve; });
      const file = { size: 500, text: () => pending.then(() => JSON.stringify(draft)) };
      window.readDone = document.getElementById('file').onchange({ target: { files: [file] } });
    }, obj);
  }
  async function releaseRead() {
    await page.evaluate(() => { window.releaseRead(); return window.readDone; });
  }
  await go('begin', 'formScreen');
  await get('Q01').fill(sample);
  await holdRead(legacy);
  await confirmAction(() => get('reset').click(), /清空/);
  await releaseRead();
  assert.equal(await get('Q01').inputValue(), '');
  assert.ok(await get('review').isDisabled() && await get('save').isDisabled());
  await holdRead(legacy);
  await load(other);
  await get('Q03').waitFor();
  await get('notice').filter({ hasText: /已恢复草稿/ }).waitFor();
  await releaseRead();
  assert.equal(await get('Q03').inputValue(), '新草稿');
  assert.equal(await get('Q01').inputValue(), '');
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    for (const test of [entryPoints, navigation, legacyDrafts, staleReads]) await run(browser, test);
    for (const width of [1260, 320]) await run(browser, firstVisit, width);
    for (const width of [1260, 768, 390, 320]) await run(browser, selectiveSharing, width);
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
