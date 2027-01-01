// Integračné testy cez HTTP (npm test).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, Client } = require('./helpers');
const { createFixtures, PASSWORD } = require('./fixtures');

let server; let f;
const users = {};
const as = async (name) => {
  if (!users[name]) { users[name] = new Client(server.base); await users[name].login(`${name}@tiperliga.sk`); }
  return users[name];
};
const inLeague = async (name, league) => !!(await f.db.UserLeague.findOne({ where: { userId: await f.user(name), leagueId: league.id } }));
const inSeason = async (name, season) => !!(await f.db.UserSeason.findOne({ where: { userId: await f.user(name), seasonId: season.id } }));
const kick = async (name) => {
  const userId = await f.user(name);
  await f.db.UserLeague.destroy({ where: { userId } });
  await f.db.UserSeason.destroy({ where: { userId } });
};

before(async () => { server = await startServer(5091); f = await createFixtures(); });
after(async () => { if (f) await f.db.sequelize.close(); if (server) server.stop(); });

// ── appka: pripojenie do ligy zo sezóny ─────────────────────────────────────

test('appka: člen súkromnej sezóny otvorí jej ligu a pripojí sa', async () => {
  const u = await as('lucia'); await kick('lucia');
  let r = await u.api('POST', '/api/app/join', { sid: f.priv.id, password: PASSWORD });
  assert.equal(r.status, 200);
  assert.equal(r.data.redirect, `/app/sezona/${f.priv.id}`);
  r = await u.get(`/app/liga/${f.privA.id}`);
  assert.equal(r.status, 200, `presmerované na ${r.location}`);
  assert.match(r.text, /data-liga-join-now data-code="PRIVLA"/);
  r = await u.api('POST', '/api/app/join', { code: 'PRIVLA' });
  assert.equal(r.data.leagueId, f.privA.id);
  assert.ok(await inLeague('lucia', f.privA));
});

test('appka: liga s vlastným heslom v súkromnej sezóne ukáže pole na heslo', async () => {
  const u = await as('lucia'); await kick('lucia');
  await u.api('POST', '/api/app/join', { code: 'PRIVSE', password: PASSWORD });
  const r = await u.get(`/app/liga/${f.privB.id}`);
  assert.equal(r.status, 200, `presmerované na ${r.location}`);
  assert.match(r.text, /<form data-liga-join>/);
  assert.equal((await u.api('POST', '/api/app/join', { lid: f.privB.id, password: 'zle' })).status, 401);
  assert.equal((await u.api('POST', '/api/app/join', { lid: f.privB.id, password: PASSWORD })).status, 200);
  assert.ok(await inLeague('lucia', f.privB));
});

test('appka: nečlen súkromnej sezóny sa k lige ani kolu nedostane', async () => {
  const u = await as('lucia'); await kick('lucia');
  assert.equal((await u.get(`/app/liga/${f.privA.id}`)).location, `/app/sezona/${f.priv.id}`);
  const s = await u.get(`/app/sezona/${f.priv.id}`);
  assert.equal(s.status, 200);
  assert.doesNotMatch(s.text, /PRIVSE|PRIVLA|Liga bez hesla/);
});

test('appka: súkromný turnaj sa nezacyklí a dá sa doň pripojiť heslom', async () => {
  const u = await as('lucia'); await kick('lucia');
  let url = `/app/liga/${f.cupPrivLeague.id}`; let r; let hops = 0;
  do { r = await u.get(url); url = r.location; hops += 1; } while (url && hops < 6);
  assert.equal(r.status, 200, 'presmerovanie sa zacyklilo');
  r = await u.api('POST', '/api/app/join', { sid: f.cupPriv.id, password: PASSWORD });
  assert.equal(r.status, 200, r.text);
  assert.ok(await inLeague('lucia', f.cupPrivLeague));
});

test('appka: sezóna v zozname líg ponúkne pripojenie', async () => {
  const u = await as('lucia'); await kick('lucia');
  const r0 = await u.api('POST', '/api/app/join', { code: 'OPENSE' });
  assert.equal(r0.data.redirect, `/app/sezona/${f.open.id}`);
  const r = await u.get(`/app/sezona/${f.open.id}`);
  assert.equal((r.text.match(/data-can-join/g) || []).length, 2);   // skončená liga nie
});

// ── web: pripojenie ─────────────────────────────────────────────────────────

test('web: člen sezóny sa pripojí do ligy', async () => {
  const u = await as('marek'); await kick('marek');
  let r = await u.post('/seasons/join', { seasonId: f.priv.id, password: PASSWORD });
  assert.equal(r.location, `/seasons/${f.priv.id}`);
  r = await u.get(`/leagues/${f.privA.id}`);
  assert.match(r.text, /<button[^>]*data-open-join/);
  assert.equal((await u.post('/leagues/join', { joinCode: 'PRIVLA' })).location, `/leagues/${f.privA.id}`);
  assert.ok(await inLeague('marek', f.privA));
});

test('web: z verejnej ligy sa dá pripojiť aj bez členstva v sezóne', async () => {
  const u = await as('marek'); await kick('marek');
  assert.match((await u.get(`/leagues/${f.openA.id}`)).text, /<button[^>]*data-open-join/);
  await u.post('/leagues/join', { joinCode: 'OPENLA' });
  assert.ok(await inLeague('marek', f.openA));
  assert.ok(await inSeason('marek', f.open));
});

test('web: do skončenej ligy sa pripojiť nedá (všetky tri formuláre)', async () => {
  const u = await as('marek'); await kick('marek');
  for (const [url, body] of [['/leagues/join', { joinCode: 'OPENLX' }], ['/join', { code: 'OPENLX' }], ['/seasons/join', { inviteCode: 'OPENLX' }]]) {
    await u.post(url, body);
    assert.equal(await inLeague('marek', f.openEnded), false, url);
  }
});

test('web: kód šablóny nie je platný kód ligy (nie chyba 500)', async () => {
  const u = await as('marek');
  const tpl = await f.db.League.findOne({ where: { isTemplate: true } });
  await tpl.update({ joinCode: 'TPLCOD' });
  for (const [url, body] of [['/leagues/join', { joinCode: 'TPLCOD' }], ['/join', { code: 'TPLCOD' }], ['/seasons/join', { inviteCode: 'TPLCOD' }]]) {
    const r = await u.post(url, body);
    assert.notEqual(r.status, 500, url);
    assert.equal(await inLeague('marek', tpl), false, url);
  }
});

test('web: heslo turnaja sa nedá obísť kódom sezóny', async () => {
  const u = await as('marek'); await kick('marek');
  const h = { 'x-requested-with': 'fetch' };
  assert.equal((await u.post('/seasons/join', { inviteCode: 'CUPSEA' }, h)).status, 401);
  assert.equal(await inLeague('marek', f.cupLeague), false);
  assert.equal((await u.post('/seasons/join', { inviteCode: ' cupsea ', password: PASSWORD }, h)).status, 200);
  assert.ok(await inLeague('marek', f.cupLeague));
});

test('web: kód sezóny s jedinou ligou pridá aj do ligy', async () => {
  const u = await as('marek'); await kick('marek');
  await u.post('/join', { code: 'SOLOSE' });
  assert.ok(await inLeague('marek', f.soloLeague));
});

test('web: existujúci člen už heslo nezadáva', async () => {
  const u = await as('marek'); await kick('marek');
  await u.post('/leagues/join', { joinCode: 'PRIVLB', password: PASSWORD });
  assert.equal((await u.post('/leagues/join', { joinCode: 'PRIVLB' }, { 'x-requested-with': 'fetch' })).status, 200);
});

// ── prihlásenie ─────────────────────────────────────────────────────────────

test('pozvánka prežije prihlásenie (web aj appka)', async () => {
  for (const url of ['/join?code=OPENLA', '/app/pridat?code=OPENLA', `/app/liga/${f.openA.id}`]) {
    const c = new Client(server.base);
    await c.get(url);
    const r = await c.login('lucia@tiperliga.sk');
    assert.equal(r.location, url);
  }
});

test('pozvánka prežije aj prihlásenie cez Google', async (t) => {
  process.env.GOOGLE_CLIENT_ID = 'test-id'; process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
  t.after(() => { delete process.env.GOOGLE_CLIENT_ID; delete process.env.GOOGLE_CLIENT_SECRET; });
  const profile = { iss: 'accounts.google.com', aud: 'test-id', sub: 'google-lucia', email: 'lucia@tiperliga.sk', email_verified: true };
  const idToken = `x.${Buffer.from(JSON.stringify(profile)).toString('base64url')}.x`;
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => ({ id_token: idToken }) }));
  const { callback } = require('../src/controllers/googleAuth.controller');
  const session = { googleState: 's', googleNext: '/my', returnTo: { url: '/join?code=OPENLA', at: Date.now() } };
  const req = { query: { state: 's', code: 'c' }, protocol: 'http', get: () => 'localhost', session };
  session.regenerate = (cb) => { req.session = { save: (done) => done() }; cb(); };
  const to = await new Promise((resolve, reject) => { callback(req, { redirect: resolve, status: () => ({ render: (p, d) => reject(new Error(d.error)) }) }); });
  assert.equal(to, '/join?code=OPENLA');
  assert.equal(req.session.userId, await f.user('lucia'));
});

test('kolo so súbojom sa dá zmazať', async () => {
  const u = await as('jana');
  const r = await f.round(f.openA, { name: 'So súbojom' });
  await f.db.Duel.create({ roundId: r.id, challengerId: await f.user('peter'), opponentId: await f.user('marek'), status: 'pending' });
  const d = await u.request('DELETE', `/api/rounds/${r.id}`);
  assert.equal(d.status, 200, d.text);
  assert.equal(await f.db.Duel.count({ where: { roundId: r.id } }), 0);
});

test('prihlásenie: prázdne polia nie sú chyba 500, session ID sa zmení', async () => {
  const c = new Client(server.base);
  await c.get('/login');
  assert.equal((await c.post('/login', {})).status, 400);
  const before = { ...c.cookies };
  const r = await c.post('/login', { email: ' lucia@tiperliga.sk ', password: 'password123' });
  assert.equal(r.location, '/my');
  assert.notDeepEqual(c.cookies, before);
});

test('starý odkaz PWA vedie prihláseného do appky a odhlásenie v appke tiež', async () => {
  const c = new Client(server.base);
  await c.login('lucia@tiperliga.sk');
  assert.equal((await c.get('/?src=pwa')).location, '/app/home');
  assert.equal((await c.get('/logout?source=app')).location, '/app/welcome');
});

test('zablokovaný hráč príde o prihlásenie', async () => {
  const c = new Client(server.base);
  await c.login('lucia@tiperliga.sk');
  const row = await f.db.User.findOne({ where: { email: 'lucia@tiperliga.sk' } });
  await row.update({ active: false });
  try {
    const d = new Client(server.base);
    d.cookies = { ...c.cookies };

    assert.equal((await d.get('/settings')).location, '/login');
  } finally { await row.update({ active: true }); }
});

// ── súkromie ────────────────────────────────────────────────────────────────

test('verejné API neprezradí heslá ani súkromné súťaže', async () => {
  const c = new Client(server.base);
  for (const url of ['/api/seasons', '/api/leagues', '/api/rounds', '/api/matches', `/api/seasons/${f.priv.id}`, `/api/seasons/${f.priv.id}/leaderboard`,
    `/api/leagues/${f.privA.id}`, `/api/leagues/${f.privA.id}/leaderboard`, `/api/rounds/${f.privRound.id}`, `/api/rounds/${f.privRound.id}/leaderboard`, `/api/matches/${f.privMatch.id}`,
    `/api/matches?roundId=${f.privRound.id}`]) {
    const r = await c.get(url);
    assert.ok(r.status < 500, `${url} → ${r.status}`);
    assert.doesNotMatch(r.text, /\$2[aby]\$|PRIVSE|PRIVLA|Liga bez hesla|Súkromná sezóna/, url);
    if (/\d/.test(url) && !url.includes('?')) assert.equal(r.status, 403, url);
  }
  const m = await f.db.Match.findOne({ include: [{ model: f.db.Round, required: true, include: [{ model: f.db.League, required: true, where: { seasonId: 1 } }] }] });
  assert.equal((await c.get(`/api/matches/${m.id}`)).status, 200);
});

test('kolo súkromnej sezóny vidí len člen', async () => {
  const c = new Client(server.base);
  for (const p of ['', '/results']) assert.equal((await c.get(`/rounds/${f.privRound.id}${p}`)).location, `/seasons/${f.priv.id}`);
  const u = await as('jana');
  assert.equal((await u.get(`/rounds/${f.privRound.id}`)).status, 200);
});

// ── kolá, zápasy, ligy ──────────────────────────────────────────────────────

test('kolo vytvorené na webe má slovenský čas', async () => {
  const u = await as('jana');
  const r = await u.post('/rounds/create', { leagueId: f.openA.id, name: 'Letné kolo', startDate: '2030-07-01T18:00', endDate: '2030-07-05T20:00' });
  assert.match(r.location, /\/matches\/create$/);
  const row = await f.db.Round.findOne({ where: { name: 'Letné kolo' } });
  assert.equal(new Date(row.startDate).toISOString(), '2030-07-01T16:00:00.000Z');
  assert.equal(new Date(row.endDate).toISOString(), '2030-07-05T18:00:00.000Z');
});

test('správca, ktorý nie je hráčom ligy, nedostane tipovacie polia', async () => {
  const u = await as('admin');
  await f.match(f.openRound);
  assert.doesNotMatch((await u.get(`/rounds/${f.openRound.id}`)).text, /id="saveTips"/);
  assert.equal((await u.api('POST', '/api/tips', { matchId: f.privMatch.id, homeScore: 1, awayScore: 0 })).status, 403);
});

test('kolá a zápasy prevzaté zo šablóny sa nedajú meniť cez API', async () => {
  const u = await as('jana');
  const tpl = await f.db.League.findOne({ where: { isTemplate: true } });
  const clone = await f.league(f.open, { name: 'Klon', joinCode: 'CLONE1', templateId: tpl.id });
  const cr = await f.round(clone);
  assert.equal((await u.api('PUT', `/api/rounds/${cr.id}`, { name: 'X' })).status, 400);
  assert.equal((await u.request('DELETE', `/api/rounds/${cr.id}`)).status, 400);
  assert.equal((await u.api('POST', '/api/rounds', { leagueId: clone.id, name: 'X', startDate: '2030-01-01T10:00', endDate: '2030-01-02T10:00' })).status, 400);
  assert.equal((await u.api('POST', '/api/matches', { roundId: cr.id, homeTeamId: f.teams[0].id, awayTeamId: f.teams[1].id, matchTime: '2030-01-01T10:00' })).status, 400);
});

test('zmazané kolo šablóny zmizne aj z klonov', async () => {
  const u = await as('admin');
  const tpl = await f.db.League.findOne({ where: { isTemplate: true } });
  const src = await f.round(tpl, { name: 'Na zmazanie' });
  const sm = await f.match(src);
  const clone = await f.league(f.open, { name: 'Klon 2', joinCode: 'CLONE2', templateId: tpl.id });
  const cr = await f.round(clone, { sourceRoundId: src.id });
  await f.match(cr, { sourceMatchId: sm.id });
  const r = await u.request('DELETE', `/api/rounds/${src.id}`);
  assert.equal(r.status, 200, r.text);
  assert.equal(await f.db.Round.count({ where: { id: [src.id, cr.id] } }), 0);
  assert.equal(await f.db.Match.count({ where: { roundId: [src.id, cr.id] } }), 0);
});

test('chybný formulár ligy vráti hlášku, nie chybu 500', async () => {
  const u = await as('jana');
  let r = await u.post(`/leagues/${f.openA.id}/edit`, { name: '' });
  assert.equal(r.status, 400, r.text.slice(0, 300));
  assert.match(r.text, /Názov ligy je povinný/);
  r = await u.post('/leagues/create', { seasonId: f.open.id, name: '' });
  assert.equal(r.status, 400);
  assert.match(r.text, /name="templateId"/);
});

test('zmazanie ligy cez API uprace aj kolá a členstvá', async () => {
  const u = await as('jana');
  const l = await f.league(f.open, { name: 'Na zmazanie', joinCode: 'DELLGE' });
  await f.match(await f.round(l));
  await f.db.UserLeague.create({ userId: await f.user('marek'), leagueId: l.id, role: 'player' });
  const r = await u.request('DELETE', `/api/leagues/${l.id}`);
  assert.equal(r.status, 200, r.text);
  assert.equal(await f.db.Round.count({ where: { leagueId: l.id } }), 0);
});

test('admin ligy spravuje aj súpisku tímov', async () => {
  const u = await as('peter');
  await f.db.UserLeague.findOrCreate({ where: { userId: await f.user('peter'), leagueId: f.openB.id }, defaults: { role: 'admin' } });
  assert.equal((await u.api('POST', `/api/leagues/${f.openB.id}/teams`, { teamId: f.teams[0].id })).status, 201);
});

test('tip: uloženie, zmena a cudzí tip', async () => {
  const u = await as('peter');
  await f.db.UserLeague.findOrCreate({ where: { userId: await f.user('peter'), leagueId: f.openA.id }, defaults: { role: 'player' } });
  const m = await f.match(f.openRound);
  assert.equal((await u.api('POST', '/api/tips', { matchId: m.id, homeScore: 2, awayScore: 1 })).status, 200);
  assert.equal((await u.api('POST', '/api/tips', { matchId: m.id, homeScore: 3, awayScore: 1 })).status, 200);
  const rows = await f.db.Tip.findAll({ where: { matchId: m.id } });
  assert.deepEqual(rows.map((t) => [t.homeScore, t.awayScore]), [[3, 1]]);
  const owner = await as('jana');
  const ev = await owner.api('POST', `/api/matches/${m.id}/evaluate`, { homeScore: 3, awayScore: 1 });
  assert.equal(ev.status, 200, ev.text);
  await rows[0].reload();
  assert.equal(rows[0].points, 10);
});

test('porovnanie bez vybraného hráča vedie na rebríček', async () => {
  const u = await as('peter');
  assert.equal((await u.get('/compare')).location, '/leaderboards');
});

test('stránky sa vykreslia bez chyby 500', async () => {
  const u = await as('admin');
  for (const url of ['/', '/my', '/seasons', '/discover', '/leaderboards', '/moje-tipy', '/tip-history', '/stats', '/profile', '/settings', '/achievements', '/notifications',
    '/blog', '/navody', '/admin', '/admin/users', '/admin/competitions', '/admin/teams', '/admin/templates', '/seasons/create', `/leagues/create?season=${f.open.id}`,
    `/leagues/${f.openA.id}/manage`, `/leagues/${f.openA.id}/edit`, `/seasons/${f.open.id}/manage`, `/seasons/${f.cup.id}`, `/seasons/${f.cup.id}/manage`, `/seasons/${f.open.id}/leaderboard`,
    `/rounds/${f.openRound.id}`, `/rounds/${f.openRound.id}/results`, `/rounds/${f.openRound.id}/evaluate`, `/rounds/${f.openRound.id}/edit`,
    '/app/home', '/app/tipovat', '/app/rebricky', '/app/rebricky/celkovo', '/app/notifikacie', '/app/profil', '/app/pridat', '/app/suboje', `/app/kolo/${f.openRound.id}`]) {
    const r = await u.get(url);
    assert.equal(r.status, 200, `${url} → ${r.status} ${r.location || ''}`);
  }
});
