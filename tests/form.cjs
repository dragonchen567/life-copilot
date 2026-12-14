// Run in a clean checkout with Node.js and Playwright + Chromium available.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const fs = require('node:fs/promises');

async function run(browser) {
  const page = await browser.newPage({ viewport: { width: 1260, height: 870 } });
  const events = [];
  page.on('pageerror', err => events.push(err.message));
  page.on('request', req => { if (/^https?:/.test(req.url())) events.push(req.url()); });
  page.on('dialog', dialog => dialog.accept());
  const get = id => page.locator('#' + id);
  async function download(id) {
    const [file] = await Promise.all([page.waitForEvent('download'), get(id).click()]);
    return fs.readFile(await file.path(), 'utf8');
  }
  async function load(obj) {
    await get('file').setInputFiles({
      name: 'sample.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(obj))
    });
  }
  await page.goto(pathToFileURL(path.resolve(__dirname, '../start.html')).href);
  assert.equal(await page.locator('textarea').count(), 10);
  assert.ok(await get('save').isDisabled());
  const sample = '星星\n<img src=x onerror="alert(1)">';
  await get('Q01').fill(sample);
  await get('next').click();
  await get('D02').fill('晚班，周二休息。');
  const draft = JSON.parse(await download('save'));
  assert.equal(draft.group, 1);
  assert.deepEqual(Object.keys(draft.answers), ['Q01','D02']);
  await get('reset').click();
  assert.equal(await get('Q01').inputValue(), '');
  await load(draft);
  await get('D02').waitFor();
  assert.equal(await get('D02').inputValue(), draft.answers.D02);
  await load({ version: 1, group: 0, answers: { bad: {} } });
  await page.getByText(/无法读取/).waitFor();
  assert.equal(await get('D02').inputValue(), draft.answers.D02);
  await get('preview').click();
  assert.equal(await page.locator('pre img').count(), 0);
  const md = await download('export');
  assert.ok(md.includes('星星') && md.includes('晚班') && !md.includes('Q02'));
  assert.equal((md.match(/^## /gm)||[]).length, 2);
  await get('prev').click();
  assert.equal(await get('Q01').inputValue(), sample);
  for (const width of [1260, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  for(let i=1;i<=10;i++) {
    await get('mobile').selectOption(String(i));
    assert.equal(await page.locator('textarea').count(),8);
  }
  assert.ok(await get('next').isDisabled());
  await get('D80').fill('只分享最后一题');
  await get('review').click();
  assert.ok((await page.locator('pre').innerText()).includes('D80'));
  await get('close').click();
  await get('reset').click();
  assert.ok(await get('preview').isDisabled());
  assert.deepEqual(events, []);
  console.log('PASS: offline use, drafts, safe rendering, export, reset, navigation, 4 viewport widths');
}
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try { await run(browser); } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
