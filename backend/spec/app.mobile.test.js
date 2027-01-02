// Testy v mobilnom prehliadači (npm run test:mobile). Prehliadač: npx playwright
// install chromium, alebo cesta k existujúcemu v CHROMIUM_PATH.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
// vlastná databáza, aby mohli bežať naraz s npm test
process.env.TEST_DB_NAME = process.env.TEST_DB_NAME || 'tiperliga_test_mobile';
const { startServer } = require('./helpers');
const { createFixtures, PASSWORD } = require('./fixtures');

const { chromium, devices } = require('playwright');
let server; let f; let browser;

before(async () => { server = await startServer(5092); f = await createFixtures(); browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined }); });
after(async () => { if (browser) await browser.close(); if (f) await f.db.sequelize.close(); if (server) server.stop(); });

async function phone(t, extra = {}) {
  const ctx = await browser.newContext({ ...devices['Pixel 7'], baseURL: server.base, locale: 'sk-SK', ...extra });
  t.after(() => ctx.close());
  // len náš server (písma a analytika mimo siete by test spomaľovali)
  await ctx.route((u) => u.origin !== server.base, (r) => r.abort());
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  return { ctx, page };
}
const signIn = async (page, name) => {
  await page.fill('input[name=email]', `${name}@tiperliga.sk`);
  await page.fill('input[name=password]', 'password123');
  await page.click('form[action="/login"] button[type=submit]');
};
const isApp = (page) => page.evaluate(() => document.documentElement.classList.contains('is-app'));

test('prvé spustenie appky → úvod → prihlásenie → domov v appke', async (t) => {
  const { page } = await phone(t);
  await page.addInitScript(() => localStorage.setItem('tifo-tour', '1'));   // bez uvítacej prehliadky
  await page.goto('/app?source=twa');
  await page.waitForURL('**/app/welcome');
  await page.click('.alt a');
  await page.waitForURL('**/login?source=app');
  assert.ok(await isApp(page));
  await signIn(page, 'marek');
  await page.waitForURL('**/app/home');
  const create = page.locator('a', { hasText: 'Vytvoriť sezónu' });
  await create.click();
  await page.waitForURL('**/seasons/create');
  assert.ok(await isApp(page));
});

test('sezóna s heslom → liga: pripojenie klikaním', async (t) => {
  const { page } = await phone(t);
  await page.goto(`/app/sezona/${f.priv.id}`);
  await page.goto('/login?source=app');
  await signIn(page, 'marek');
  await page.waitForURL(`**/app/sezona/${f.priv.id}`);
  await page.fill('[data-sez-join-pw] input[type=password]', PASSWORD);
  await page.click('[data-sez-join-pw] button');
  await page.click('[data-join-code="PRIVLA"]');
  await page.waitForURL(`**/app/liga/${f.privA.id}`);
  await page.goto(`/app/sezona/${f.priv.id}`);
  await page.locator('.a-row', { hasText: 'Liga s heslom' }).locator('[data-can-join]').click();
  await page.waitForURL(`**/app/liga/${f.privB.id}`);
  await page.fill('[data-liga-join] input[type=password]', PASSWORD);
  await page.click('[data-liga-join] button');
  await page.waitForSelector('[data-liga-join]', { state: 'detached' });
  const userId = await f.user('marek');
  assert.equal(await f.db.UserLeague.count({ where: { userId, leagueId: [f.privA.id, f.privB.id] } }), 2);
});

test('appka sa rozpozná aj so zakázaným sessionStorage', async (t) => {
  const { page } = await phone(t);
  await page.addInitScript(() => Object.defineProperty(window, 'sessionStorage', { get() { throw new Error('blocked'); } }));
  await page.goto('/login?source=twa');
  assert.ok(await isApp(page));
});

test('bežná karta prehliadača ostáva web', async (t) => {
  const { page } = await phone(t);
  await page.goto('/seasons');
  assert.equal(await isApp(page), false);
  await page.goto('/login');
  await signIn(page, 'marek');
  await page.waitForURL('**/my');
  assert.equal(await isApp(page), false);
});

// Skutočné ťuknutie na systémovú notifikáciu sa v headless režime nedá
// vyvolať, preto voláme priamo funkciu service workera, ktorá ho obsluhuje.
test('notifikácia: kto má appku, skončí v appke; na webe ostane web', async (t) => {
  const run = async (visit, link) => {
    const { ctx, page } = await phone(t);
    await page.goto('/login');
    await signIn(page, 'marek');
    await page.waitForURL('**/my');
    if (visit) { await page.goto('/app/home'); await page.waitForFunction(() => caches.has('tifo-app')); }
    await page.goto('about:blank');
    const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
    return sw.evaluate(async (url) => {
      let opened = null;
      self.clients.openWindow = async (u) => { opened = u; return null; };
      await openTarget(url);
      return opened;
    }, link);
  };
  assert.equal(await run(true, '/rounds/5'), '/app/kolo/5');
  assert.equal(await run(true, '/achievements'), '/achievements?source=app');
  assert.equal(await run(false, '/rounds/5'), '/rounds/5');
});
