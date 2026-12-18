// Run: NODE_DISABLE_COMPILE_CACHE=1 node tests/nju-ppt-html.mjs. No external engine, downloads or browser needed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { args, prepareHtml, renameRuntime } from '../skills/ppt/nju-ppt/scripts/prepare_html.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const childEnv = { ...process.env, NODE_DISABLE_COMPILE_CACHE: '1' };
const skill = path.join(root, 'skills/ppt/nju-ppt');
const templates = JSON.parse(fs.readFileSync(path.join(skill, 'assets/html/templates.json'), 'utf8'));
const blueTemplates = JSON.parse(fs.readFileSync(path.join(skill, 'assets/html/blue/templates.json'), 'utf8'));
const names = ['cover', 'points3', 'toc', 'chapter', 'pillars4', 'two_col', 'timeline', 'chart_column', 'chart_combo', 'table', 'ending'];
for (const [theme, assetFolder, assetUrl, pages] of [
  ['nju', 'nju-academic-ginkgo', 'nju', templates],
  ['nju_blue', 'nju-academic-blue', 'nju-blue', blueTemplates],
]) {
  assert.deepEqual(pages.map(page => page.name), names);
  for (const page of pages) {
    assert.equal(page.themeKey, theme);
    assert.ok(page.fields.some(field => field.key === 'PAGE_TITLE'));
    assert.ok(!page.backgroundSvg.includes('{{'));
    const assets = [...page.backgroundSvg.matchAll(/href="assets\/([^/]+)\/([^"]+)"/g)];
    assert.ok(assets.length, `${page.name} has template assets`);
    for (const [, folder, asset] of assets) {
      assert.equal(folder, assetUrl, `${theme}/${page.name} has foreign media`);
      assert.ok(fs.existsSync(path.join(skill, 'assets', assetFolder, asset)), `${theme}/${page.name} missing ${asset}`);
    }
  }
}
assert.equal(templates.filter(page => page.fields.some(field => field.key === 'SECTION_NUM')).length, 0);
const bluePage = name => blueTemplates.find(page => page.name === name);
assert.deepEqual(blueTemplates.filter(page => page.fields.some(field => field.key === 'SECTION_NUM')).map(page => page.name), names.filter(name => !['cover', 'chapter', 'ending'].includes(name)));
assert.deepEqual(bluePage('chart_column').slots.chart, [63, 155, 1153, 414]);
assert.deepEqual(bluePage('chart_column').palette.chart, ['#515983', '#9CB7E4', '#5C7DB8']);
assert.deepEqual(bluePage('chart_combo').slots.chart, [63, 179, 1153, 390]);
assert.deepEqual(bluePage('table').slots.table, [63, 190, 1153, 380]);
assert.equal(bluePage('table').palette.bandFill, '#F4F6FA');
assert.deepEqual(bluePage('two_col').slots.figure, [818, 208, 398, 357]);
const parent = path.join(os.tmpdir(), 'opencode');
fs.mkdirSync(parent, { recursive: true });
const temp = fs.mkdtempSync(path.join(parent, 'nju-html-check-'));
try {
  const from = path.join(temp, 'staged'), to = path.join(temp, 'published');
  fs.mkdirSync(from);
  fs.writeFileSync(path.join(from, 'keep.txt'), 'runtime');
  const rename = fs.renameSync;
  let calls = 0;
  try {
    fs.renameSync = (...args) => {
      calls++;
      if (calls < 3) throw Object.assign(new Error('busy'), { code: 'EPERM' });
      return rename(...args);
    };
    if (process.platform === 'win32') {
      renameRuntime(from, to);
      assert.equal(calls, 3);
      assert.equal(fs.readFileSync(path.join(to, 'keep.txt'), 'utf8'), 'runtime');
    } else {
      assert.throws(() => renameRuntime(from, to), /busy/);
      assert.equal(calls, 1, 'Other platforms must not retry Windows errors');
    }
    for (const code of ['EPERM', 'EBUSY', 'EACCES']) {
      calls = 0;
      const error = Object.assign(new Error(code), { code });
      fs.renameSync = () => { calls++; throw error; };
      assert.throws(() => renameRuntime(from, to), caught => caught === error);
      assert.equal(calls, process.platform === 'win32' && code !== 'EACCES' ? 6 : 1);
    }
  } finally {
    fs.renameSync = rename;
  }
  assert.deepEqual(args(['--home', temp, '--install']), { home: temp, install: true });
  const dashi = path.join(temp, '.agents/skills/dashi-ppt');
  const source = path.join(dashi, 'project');
  assert.throws(() => prepareHtml({ dashi, home: temp }), /Dashi is missing/);
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({ version: '0.4.14' }));
  const isolated = path.join(temp, 'html-cache');
  assert.throws(() => prepareHtml({ dashi, home: temp, workDir: isolated }), /dependencies are missing/);
  assert.equal(fs.existsSync(isolated), false, 'A check must not create an unusable cache');
  const envKeys = ["HOME", "USERPROFILE", "XDG_CACHE_HOME", "npm_config_cache", "npm_config_userconfig", "npm_config_update_notifier", "npm_config_offline", "npm_config_audit", "npm_config_fund"];
  const savedEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
  Object.assign(process.env, {
    HOME: temp, USERPROFILE: temp, XDG_CACHE_HOME: path.join(temp, 'cache'),
    npm_config_cache: path.join(temp, 'npm-cache'), npm_config_userconfig: path.join(temp, 'empty.npmrc'),
    npm_config_update_notifier: 'false', npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false',
  });
  try {
    assert.throws(() => prepareHtml({ dashi, home: temp, workDir: isolated, install: true }), /ci|npm|ENOENT/);
    assert.equal(fs.existsSync(isolated), false, 'A failed install must be retryable');
    assert.ok(!fs.readdirSync(temp).some(name => name.startsWith('html-cache.new-')));
    assert.equal(fs.existsSync(path.join(source, 'node_modules')), false, 'Shared Dashi must stay unchanged');
  } finally {
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  }
  fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({ version: '0.4.15' }));
  assert.throws(() => prepareHtml({ dashi, home: temp, install: true }), /verified only with Dashi/);
  const fixture = JSON.parse(fs.readFileSync(path.join(skill, 'references/examples/html-pilot.json'), 'utf8'));
  const input = path.join(temp, 'input.json'), out = path.join(temp, 'out');
  function rejects(change, message, extra = []) {
    const spec = structuredClone(fixture);
    change(spec);
    fs.writeFileSync(input, JSON.stringify(spec));
    const result = spawnSync(process.execPath, [path.join(skill, 'scripts/render_html.mjs'), '--input', input, '--out', out, ...extra], { encoding: 'utf8', timeout: 10000, env: childEnv });
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, message);
    assert.equal(fs.existsSync(out), false);
  }
  rejects(spec => { spec.slides[0].id = '../escape'; }, /Page id must/);
  rejects(spec => { spec.slides[1].id = 'cover'; }, /Duplicate page id/);
  rejects(spec => { spec.slides[0].fields.UNKNOWN = 'not a template field'; }, /Invalid text field/);
  rejects(spec => { spec.slides[2].chart.series[0].values[0] = null; }, /finite numeric values/);
  rejects(spec => { spec.slides[2].chart.categories.push('mismatch'); }, /aligned finite numeric values/);
  rejects(spec => { spec.slides[3].table.rows[0].push('extra'); }, /Invalid table row/);
  rejects(spec => { spec.slides.shift(); }, /exactly one cover/);
  rejects(() => {}, /Unknown NJU template/, ['--template', 'unknown']);
  for (const value of ['blue', 'constructor', null, ['nju-blue']]) {
    rejects(spec => { spec.template = value; }, /Unknown NJU deck template/);
  }
  rejects(spec => { spec.template = 'nju-blue'; }, /CLI template conflicts/, ['--template', 'ginkgo']);
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, 'user-edit.txt'), 'preserve me');
  fs.writeFileSync(input, JSON.stringify(fixture));
  const result = spawnSync(process.execPath, [path.join(skill, 'scripts/render_html.mjs'), '--input', input, '--out', out], { encoding: 'utf8', timeout: 10000, env: childEnv });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Output already exists/);
  assert.equal(fs.readFileSync(path.join(out, 'user-edit.txt'), 'utf8'), 'preserve me');
  if (process.argv[2]) {
    const dashi = path.resolve(process.argv[2]);
    const workDir = path.join(temp, 'dashi-real');
    const image = path.join(skill, 'assets/nju-academic-ginkgo/images/nju-logo.png');
    for (const [theme, pages, own, foreign, layoutPrefix] of [
      ['ginkgo', templates, 'nju', 'nju-blue', 'NJU-'],
      ['blue', blueTemplates, 'nju-blue', 'nju', 'NJU-blue-'],
    ]) {
      const deck = path.join(temp, theme);
      const chart = fixture.slides.find(slide => slide.chart).chart;
      const slides = pages.map(page => ({
        type: page.name,
        fields: Object.fromEntries(page.fields.map(({ key }) => [key, key === 'SECTION_NUM' ? '01' : '测试'])),
        ...(page.name === 'two_col' ? { image } : {}),
        ...(page.name === 'chart_column' ? { chart: { ...chart, series: [chart.series[0], chart.series[0], chart.series[0]] } } : {}),
        ...(page.name === 'chart_combo' ? { chart: { ...chart, series: [chart.series[0], chart.series[0]] } } : {}),
        ...(page.name === 'table' ? { table: fixture.slides.find(slide => slide.table).table } : {}),
      }));
      fs.writeFileSync(input, JSON.stringify({ title: fixture.title, slides, ...(theme === 'blue' ? { template: 'nju-blue' } : {}) }));
      const render = spawnSync(process.execPath, [path.join(skill, 'scripts/render_html.mjs'), '--input', input, '--out', deck, '--work-dir', workDir, '--dashi', dashi], { encoding: 'utf8', timeout: 120000 });
      assert.equal(render.status, 0, render.stderr || render.error?.message);
      const { version, fingerprint } = JSON.parse(fs.readFileSync(path.join(workDir, 'nju-runtime.json'), 'utf8'));
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(deck, 'runtime.json'), 'utf8')), { version, fingerprint });
      assert.ok(render.stdout.includes('start-preview-server.mjs'));
      const ppt = path.join(deck, 'ppt');
      const html = fs.readFileSync(path.join(ppt, 'index.html'), 'utf8');
      assert.deepEqual([...html.matchAll(/data-layout="([^"]+)"/g)].map(match => match[1]), names.map(name => layoutPrefix + name));
      const runtime = fs.readFileSync(path.join(ppt, 'assets/imported-theme-runtime.js'), 'utf8');
      assert.ok(runtime.includes('data-editable-path'));
      assert.ok(!runtime.includes(`assets/${foreign}/`));
      assert.ok(!fs.existsSync(path.join(ppt, 'assets', foreign)));
      const media = [...runtime.matchAll(/assets\/(nju(?:-blue)?)\/([^"\\\s]+)/g)];
      assert.ok(media.length);
      for (const [, themeFolder, file] of media) {
        assert.equal(themeFolder, own);
        assert.ok(fs.existsSync(path.join(ppt, 'assets', themeFolder, file)), `Missing delivered ${file}`);
      }
      assert.ok(fs.existsSync(path.join(ppt, 'assets/user-media/page-6.png')));
    }
  }
  console.log('PASS: both NJU templates, isolated media, validation, preserved output');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
