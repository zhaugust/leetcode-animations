// 在项目根目录运行 node --test tests/regression.test.cjs 即可检查页面和算法。
// 本机可加载 Playwright 且装有 Chrome 时，还会执行浏览器交互检查。
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const vm = require('node:vm');

const path = file => resolve(__dirname, '..', file);
const read = file => readFileSync(path(file), 'utf8');
const catalog = JSON.parse(read('index.html').match(/const PROBLEMS = (\[[\s\S]*?\]);/)[1]);
const pages = new Map(catalog.map(p => [Number(p.id), p.file]));
const specs = new Map();

// 在 DOM 初始化前读取独立页面里的实际演示逻辑，不另存一份算法实现。
for (const [id, file] of pages) {
  const context = { window: {}, document: { readyState: 'loading', addEventListener() {} } };
  const script = read(file).match(/<script>([\s\S]*?)<\/script>/)[1];
  vm.runInNewContext(script, context, { filename: file, timeout: 1000 });
  if (context.window.LC_SPEC) specs.set(id, context.window.LC_SPEC);
}

// Python 整数没有负零。JS 中负数乘零会得到 -0，例如 LC 238。
function normalize(value) {
  if (Array.isArray(value)) return Array.from(value, normalize);
  return Object.is(value, -0) ? 0 : value;
}

function steps(id, input) {
  const spec = specs.get(id);
  const parsed = spec.parseInput(input);
  assert.ok(parsed.ok, 'LC ' + id + ' ' + input + ' ' + parsed.error);
  return spec.generateSteps(parsed.value);
}

test('目录与离线返回地址', () => {
  assert.equal(pages.size, catalog.length);
  assert.ok(pages.size >= 100);
  assert.equal(new Set(pages.values()).size, pages.size);
  for (const file of pages.values()) {
    const tag = read(file).match(/<a [^>]*id="btn-back-library"[^>]*>/)[0];
    const target = new URL(tag.match(/href="([^"]+)"/)[1], pathToFileURL(path(file)));
    assert.equal(target.href, pathToFileURL(path('index.html')).href, file);
  }
});

test('全部带预期结果的预设及可视化标签', () => {
  let checked = 0;
  for (const [id, spec] of specs) {
    for (const { input, expected } of spec.presets) {
      const frames = steps(id, input);
      if (expected !== undefined) {
        assert.deepEqual(normalize(frames.at(-1).result), normalize(expected), 'LC ' + id + ' ' + input);
        checked++;
      }
      for (const { visual } of frames) {
        assert.doesNotMatch(JSON.stringify(visual), /undefined|NaN|\[object Object\]/, 'LC ' + id);
      }
    }
  }
  assert.ok(checked >= 373);
});

test('输入不符合题意时应在构造动画前给出提示', () => {
  const bad = [
    [1, '2,3;'], [39, '2,abc,3;5'], [105, '1,2,3;3,1,2'], [136, '1,2,3'],
    [169, '1,2,3'], [230, '2,3,1;1'], [230, '5,3,7,null,6;2'], [347, '1,2;1'],
    [394, '3a'], [394, '[ab]'], [394, '3[]'], [394, '100[100[a]]'], [394, '4096[a]b']
  ];
  for (const [id, raw] of bad) {
    const result = specs.get(id).parseInput(raw);
    assert.ok(!result.ok && result.error, 'LC ' + id + ' ' + raw);
  }
});

test('整数位宽、Unicode、树、并列频率和嵌套解码', () => {
  const valid = [
    [1, '-1,1;0', [0, 1]], [76, '😀a😀b;😀b', '😀b'], [1143, '😀,😀', 1],
    [105, '1,2,3;2,1,3', [1, 2, 3]], [136, '1,1,256', 256],
    [136, '-1,4294967296,-1', 4294967296], [347, '1,1,2,2,3;2', [1, 2]],
    [394, '64[64[a]]', 'a'.repeat(4096)]
  ];
  for (const [id, raw, expected] of valid) {
    const frames = steps(id, raw);
    assert.deepEqual(normalize(frames.at(-1).result), expected, 'LC ' + id + ' ' + raw);
    assert.doesNotMatch(JSON.stringify(frames), /undefined|NaN|\ufffd/);
  }
});

let chromium;
try {
  ({ chromium } = require('playwright'));
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
}

test('真实页面的滑块、移动端代码定位和未知题号', {
  skip: chromium ? false : '可选的浏览器测试需要 Playwright 和 Chrome'
}, async t => {
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const home = pathToFileURL(path('index.html')).href;
  await page.goto(home + '?id=9999');
  assert.match(await page.locator('#toast').innerText(), /未收录/);
  for (const id of [3, 11, 42, 84, 146, 739, 105, 76, 215]) {
    await page.goto(pathToFileURL(path(pages.get(id))).href);
    const slider = page.locator('#progress-slider');
    const max = await slider.getAttribute('max');
    assert.ok(Number(max) > 0);
    await slider.press('End');
    assert.equal(await slider.inputValue(), max, 'LC ' + id);
    assert.ok(await page.locator('#btn-next').isDisabled());
    await slider.press('Home');
    assert.equal(await slider.inputValue(), '0');
    await page.locator('#btn-next').click();
    await page.waitForTimeout(500);
    const visible = await page.evaluate(() => {
      const frame = document.querySelector('.code-body').getBoundingClientRect();
      const line = document.querySelector('.code-line.active').getBoundingClientRect();
      return scrollY === 0 && line.top >= frame.top - 1 && line.bottom <= frame.bottom + 1;
    });
    assert.ok(visible, 'LC ' + id);
  }
  await page.locator('#btn-back-library').click();
  await page.waitForURL(home);
  assert.equal(await page.locator('.js-open-problem').count(), pages.size);
  assert.deepEqual(errors, []);
});
