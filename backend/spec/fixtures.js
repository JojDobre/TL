// spec/fixtures.js — súkromná sezóna s viacerými ligami (seed ju nemá).
const bcrypt = require('bcrypt');

const HOUR = 3600 * 1000;
const PASSWORD = 'tajne';

async function createFixtures() {
  const db = require('../src/models');
  const user = async (name) => (await db.User.findOne({ where: { email: `${name}@tiperliga.sk` } })).id;
  const owner = await user('jana');
  const pw = await bcrypt.hash(PASSWORD, 4);
  const locked = { password: pw, hasPassword: true };
  const season = (o) => db.Season.create({ type: 'community', creatorId: owner, active: true, ...o });
  const league = (s, o) => db.League.create({ type: 'custom', seasonId: s.id, creatorId: owner, active: true, ...o });
  const round = (l, o) => db.Round.create({ name: 'Kolo', leagueId: l.id, startDate: new Date(Date.now() - HOUR), endDate: new Date(Date.now() + 48 * HOUR), active: true, ...o });
  const teams = await db.Team.findAll({ limit: 2 });
  const match = (r, o) => db.Match.create({ roundId: r.id, homeTeamId: teams[0].id, awayTeamId: teams[1].id, matchTime: new Date(Date.now() + 24 * HOUR), tipType: 'exact_score', status: 'scheduled', ...o });

  const f = { db, owner, user, season, league, round, match, teams };
  f.priv = await season({ name: 'Súkromná sezóna', inviteCode: 'PRIVSE', hidden: true, ...locked });
  f.privA = await league(f.priv, { name: 'Liga bez hesla', joinCode: 'PRIVLA' });
  f.privB = await league(f.priv, { name: 'Liga s heslom', joinCode: 'PRIVLB', ...locked });
  f.privRound = await round(f.privA);
  f.privMatch = await match(f.privRound);

  f.open = await season({ name: 'Verejná sezóna', inviteCode: 'OPENSE' });
  f.openA = await league(f.open, { name: 'Verejná A', joinCode: 'OPENLA' });
  f.openB = await league(f.open, { name: 'Verejná B', joinCode: 'OPENLB' });
  f.openEnded = await league(f.open, { name: 'Skončená', joinCode: 'OPENLX', ended: true });
  f.openRound = await round(f.openA);

  f.solo = await season({ name: 'S jedinou ligou', inviteCode: 'SOLOSE' });
  f.soloLeague = await league(f.solo, { name: 'Jediná liga', joinCode: 'SOLOLG' });

  // samostatná liga (turnaj): heslo len na lige / na sezóne aj lige
  f.cup = await season({ name: 'Turnaj', inviteCode: 'CUPSEA', mode: 'standalone' });
  f.cupLeague = await league(f.cup, { name: 'Turnaj', joinCode: 'CUPLGE', ...locked });
  f.cupPriv = await season({ name: 'Súkromný turnaj', inviteCode: 'CUPPRV', mode: 'standalone', hidden: true, ...locked });
  f.cupPrivLeague = await league(f.cupPriv, { name: 'Súkromný turnaj', joinCode: 'CUPPRL', ...locked });
  return f;
}

module.exports = { createFixtures, PASSWORD };
