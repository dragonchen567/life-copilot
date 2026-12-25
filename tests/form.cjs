// Run in a clean checkout with Node.js and Playwright + Chromium available.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const fs = require('node:fs/promises');

async function run(browser) {
  const page = await browser.newPage({ offline: true, viewport: { width: 1260, height: 870 } });
  page.setDefaultTimeout(5000);
  const events = [];
  page.on('pageerror', err => events.push(err.message));
  page.on('request', req => { if (/^https?:/.test(req.url())) events.push(req.url()); });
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
  const box = id => get('choices').locator('input[value="' + id + '"]');
  const reset = () => get('reset').click();
  async function checkSelection(n, total) {
    assert.equal(await get('selection').innerText(), '已选 ' + n + ' / ' + total + ' 题');
    assert.equal(await get('export').isDisabled(), n === 0);
    assert.equal(await get('clearSelection').isDisabled(), n === 0);
    assert.equal(await get('selectAll').isDisabled(), n === total);
    assert.equal(await get('choices').locator('input:checked').count(), n);
  }
  async function checkCleared() {
    await get('choices').locator('label').first().waitFor({ state: 'detached' });
    assert.equal(await get('choices').textContent(), '');
    assert.ok(await get('export').isDisabled());
  }
  async function download(id) {
    const [file] = await Promise.all([page.waitForEvent('download'), get(id).click()]);
    assert.equal(file.suggestedFilename(), id === 'save' ? 'copilot-draft.json' : 'copilot-answers.md');
    return fs.readFile(await file.path(), 'utf8');
  }
  async function load(obj) {
    await get('file').setInputFiles({
      name: 'sample.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(obj))
    });
  }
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
  await page.goto(pathToFileURL(path.resolve(__dirname, '../start.html')).href);
  assert.equal(await page.locator('textarea').count(), 10);
  assert.ok(await get('save').isDisabled());
  const sample = '星星\n<img src=x onerror="alert(1)">';
  await get('Q01').fill(sample);
  await get('next').click();
  await get('D02').fill('晚班，周二休息。');
  const draft = JSON.parse(await download('save'));
  assert.equal(draft.version, 1);
  assert.equal(draft.group, 1);
  assert.deepEqual(Object.keys(draft.answers), ['Q01','D02']);
  await confirmAction(reset, /清空/, false);
  assert.equal(await get('D02').inputValue(), draft.answers.D02);
  await confirmAction(reset, /清空/);
  assert.equal(await get('Q01').inputValue(), '');
  await load(draft);
  await get('D02').waitFor();
  assert.equal(await get('D02').inputValue(), draft.answers.D02);
  const other = { version: 1, group: 0, answers: { Q03: '新草稿' } };
  await confirmAction(() => load(other), /替换/, false);
  assert.equal(await get('D02').inputValue(), draft.answers.D02);
  await load({ version: 1, group: 0, answers: { bad: {} } });
  await page.getByText(/无法读取/).waitFor();
  assert.equal(await get('D02').inputValue(), draft.answers.D02);
  await get('preview').click();
  await checkSelection(0, 2);
  assert.equal(await get('choices').locator('img').count(), 0);
  assert.equal(await get('choices').locator('.answer').first().textContent(), sample);
  await get('selectAll').click();
  await checkSelection(2, 2);
  await get('clearSelection').click();
  await checkSelection(0, 2);
  await get('selectAll').click();
  const md = await download('export');
  assert.ok(md.includes('    星星\n    <img') && md.includes('晚班') && !md.includes('Q02'));
  assert.equal((md.match(/^## /gm)||[]).length, 2);
  await checkCleared();
  await get('prev').click();
  assert.equal(await get('Q01').inputValue(), sample);
  await get('Q02').fill('长'.repeat(2000));
  for (const width of [1260, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await get('preview').click();
    await checkSelection(0, 3);
    assert.ok(await page.locator('dialog').evaluate(d => d.scrollWidth <= d.clientWidth && d.scrollHeight <= d.clientHeight));
    assert.ok(await get('choices').evaluate(c => c.scrollWidth <= c.clientWidth));
    await box('Q02').check();
    await checkSelection(1, 3);
    await get('close').click();
    await checkCleared();
  }
  await get('Q02').fill('私下保留');
  for(let i=1;i<=10;i++) {
    await get('mobile').selectOption(String(i));
    assert.equal(await page.locator('textarea').count(),8);
  }
  assert.ok(await get('next').isDisabled());
  await get('D80').fill('只分享最后一题');
  await get('review').click();
  await checkSelection(0, 4);
  await box('D80').check();
  await checkSelection(1, 4);
  const one = await download('export');
  assert.match(one, /^## D80 .+\n\n    只分享最后一题\n$/m);
  assert.doesNotMatch(one, /Q01|Q02|D02|星星|私下保留|晚班/);
  assert.equal((one.match(/^## /gm)||[]).length, 1);
  await checkCleared();
  assert.deepEqual(JSON.parse(await download('save')), {
    version: 1, group: 10, answers: { ...draft.answers, Q02: '私下保留', D80: '只分享最后一题' }
  });
  const mixed = { version: 1, group: 0, answers: { Q01: '甲\r\r## 乙\r\n丙\n丁' } };
  await confirmAction(() => load(mixed), /替换/);
  await get('Q01').waitFor();
  assert.equal(await get('Q01').inputValue(), '甲\n\n## 乙\n丙\n丁');
  await get('preview').click();
  await checkSelection(0, 1);
  await box('Q01').check();
  const normalized = await download('export');
  assert.ok(normalized.endsWith('    甲\n    \n    ## 乙\n    丙\n    丁\n'));
  assert.equal((normalized.match(/^## /gm)||[]).length, 1);
  await get('preview').click();
  await checkSelection(0, 1);
  await box('Q01').check();
  await page.keyboard.press('Escape');
  await checkCleared();
  await holdRead(draft);
  await confirmAction(reset, /清空/);
  await releaseRead();
  assert.equal(await get('Q01').inputValue(), '');
  assert.ok(await get('preview').isDisabled());
  await holdRead(draft);
  await load(other);
  await page.getByText('已恢复草稿。').waitFor();
  await releaseRead();
  assert.equal(await get('Q03').inputValue(), '新草稿');
  assert.equal(await get('Q01').inputValue(), '');
  assert.deepEqual(events, []);
  console.log('PASS: offline, v1 drafts, selective export, safe text, stale reads, reset, navigation, 4 viewport widths');
}
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try { await run(browser); } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
