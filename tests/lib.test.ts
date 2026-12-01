import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkPassword, cleanPath, configProblem, deviceOf, hashPassword, parsePalette, randomToken, safeEqual, sign, slugify, validEmail, verify, withSlugs } from '../src/lib.ts';

test('cleanPath keeps normal paths and rejects escapes', () => {
  assert.equal(cleanPath('Home.html'), 'Home.html');
  assert.equal(cleanPath('./assets//logo.svg'), 'assets/logo.svg');
  assert.equal(cleanPath('a\\b.png'), 'a/b.png');
  assert.equal(cleanPath('../secret'), null);
  assert.equal(cleanPath('a/../../b'), null);
  assert.equal(cleanPath('.env'), null);
  assert.equal(cleanPath('assets/.hidden/x'), null);
  assert.equal(cleanPath(''), null);
  assert.equal(cleanPath('x'.repeat(600)), null);
});

test('slugify', () => {
  assert.equal(slugify('Home & sign-in'), 'home-sign-in');
  assert.equal(slugify('Search · Ctrl K'), 'search-ctrl-k');
  assert.equal(slugify('Café Crème'), 'cafe-creme');
  assert.equal(slugify('***'), '');
});

test('passwords hash and verify', async () => {
  const hash = await hashPassword('correct horse');
  assert.ok(await checkPassword('correct horse', hash));
  assert.ok(!(await checkPassword('wrong', hash)));
  assert.ok(!(await checkPassword('correct horse', 'md5$x')));
});

test('signatures', async () => {
  const sig = await sign('k'.repeat(32), 'data');
  assert.ok(await verify('k'.repeat(32), 'data', sig));
  assert.ok(!(await verify('k'.repeat(32), 'other', sig)));
  assert.ok(!(await verify('k'.repeat(32), 'data', 'not-base64!')));
  assert.ok(await safeEqual('k', 'same', 'same'));
  assert.ok(!(await safeEqual('k', 'same', 'diff')));
});

test('configProblem rejects example and short secrets', () => {
  const env = (SESSION_SECRET: string, ADMIN_PASSWORD = 'pw') => ({ SESSION_SECRET, ADMIN_PASSWORD }) as any;
  assert.ok(configProblem(env('short')));
  assert.ok(configProblem(env('change-me-to-a-long-random-string-0123456789')));
  assert.ok(configProblem(env('x'.repeat(40), '')));
  assert.equal(configProblem(env('x'.repeat(40))), null);
});

test('withSlugs builds readable, unique URLs', () => {
  const m = withSlugs({
    source: 'canvas',
    entry: null,
    tabs: [
      { id: 'phone', name: 'Phone' },
      { id: 'x', name: 'V' }, // "v" is a reserved route segment
    ],
    screens: [
      { file: 'PhoneHome.html', title: 'Phone home', tab: 'phone', w: 390, h: 844 },
      { file: 'PhoneHome2.html', title: 'Phone home', tab: 'phone', w: 390, h: 844 },
      { file: 'Orphan.html', title: 'Orphan', tab: 'null', w: 390, h: 844 },
      { file: 'Untitled.dc.html', title: '', tab: 'x', w: 1440, h: 900 },
    ],
  });
  assert.deepEqual(m.tabs.map((t) => t.slug), ['phone', 'v-2']);
  assert.deepEqual(m.screens.map((s) => `${s.tab}/${s.slug}`), ['phone/home', 'phone/home-2', 'phone/orphan', 'x/untitled']);
});

test('parsePalette reads lines and stored JSON, drops bad colours', () => {
  assert.deepEqual(parsePalette('Primary #e8590c\nInk #18181B\nnot a colour\nShort #abc'), [
    { name: 'Primary', hex: '#E8590C' },
    { name: 'Ink', hex: '#18181B' },
    { name: 'Short', hex: '#ABC' },
  ]);
  assert.deepEqual(parsePalette('[{"name":"A","hex":"#000000"},{"name":"B","hex":"red"}]'), [{ name: 'A', hex: '#000000' }]);
  assert.deepEqual(parsePalette(''), []);
});

test('deviceOf keeps only the device type and browser', () => {
  assert.equal(deviceOf('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) AppleWebKit/605 Version/17.0 Mobile/15E148 Safari/604.1'), 'Phone · Safari');
  assert.equal(deviceOf('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/120 Safari/537.36 Edg/120'), 'Desktop · Edge');
  assert.equal(deviceOf('Mozilla/5.0 (iPad; CPU OS 17_0) AppleWebKit/605 Safari/604.1'), 'Tablet · Safari');
  assert.equal(deviceOf(''), 'Desktop · Other');
});

test('randomToken is url-safe and unique', () => {
  const a = randomToken();
  assert.match(a, /^[A-Za-z0-9_-]{20}$/);
  assert.notEqual(a, randomToken());
});

test('validEmail', () => {
  assert.ok(validEmail('sam@example.com'));
  assert.ok(!validEmail('sam@'));
  assert.ok(!validEmail('two words@example.com'));
});
