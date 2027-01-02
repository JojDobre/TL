// backend/src/utils/access.util.js
//
// Kto smie vidieť obsah ligy a sezóny — jedno pravidlo pre web, appku aj API.
//
//   sezóna: verejná (bez hesla, neskrytá) → každý; inak člen sezóny,
//           zakladateľ alebo admin webu
//   liga:   člen/zakladateľ ligy, inak platí pravidlo jej sezóny
// (vlastné heslo ligy chráni PRIPOJENIE; appka navyše skryje aj jej obsah)

const { League, Season, User, UserLeague, UserSeason } = require('../models');

const isPrivate = (season) => !!(season && (season.hasPassword || season.hidden));

// Načíta raz všetko, čo treba vedieť o pozerajúcom sa (aj pre zoznamy).
async function loadViewer(userId) {
  const id = Number(userId) || null;
  if (!id) return { id: null, admin: false, leagues: new Set(), seasons: new Set() };
  const [me, ul, us] = await Promise.all([
    User.findByPk(id, { attributes: ['role'], raw: true }),
    UserLeague.findAll({ where: { userId: id }, attributes: ['leagueId'], raw: true }),
    UserSeason.findAll({ where: { userId: id }, attributes: ['seasonId'], raw: true }),
  ]);
  return {
    id,
    admin: !!(me && me.role === 'admin'),
    leagues: new Set(ul.map((x) => x.leagueId)),
    seasons: new Set(us.map((x) => x.seasonId)),
  };
}

function canViewSeason(season, viewer) {
  if (!isPrivate(season) || viewer.admin) return true;
  return !!viewer.id && (season.creatorId === viewer.id || viewer.seasons.has(season.id));
}

// league.Season musí byť načítaná aspoň s id, creatorId, hasPassword, hidden
function canViewLeague(league, viewer) {
  if (viewer.admin) return true;
  if (viewer.id && (league.creatorId === viewer.id || viewer.leagues.has(league.id))) return true;
  return canViewSeason(league.Season, viewer);
}

const SEASON_ACCESS_ATTRS = ['id', 'creatorId', 'hasPassword', 'hidden'];

// Pre jednotlivé stránky a API: smie používateľ vidieť ligu s týmto id?
async function canViewLeagueId(leagueId, userId) {
  const league = await League.findByPk(leagueId, {
    attributes: ['id', 'creatorId', 'seasonId'],
    include: [{ model: Season, attributes: SEASON_ACCESS_ATTRS }],
  });
  return !!league && canViewLeague(league, await loadViewer(userId));
}

module.exports = { isPrivate, loadViewer, canViewSeason, canViewLeague, canViewLeagueId, SEASON_ACCESS_ATTRS };
