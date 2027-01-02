// backend/src/middleware/active-user.middleware.js
//
// Zablokovaný alebo zmazaný hráč príde o prihlásenie a zmena roly platí hneď
// (nie až po vypršaní 7-dňovej session). Jeden lacný dotaz podľa PK; statické
// súbory sem nechodia.

const { User } = require('../models');

module.exports = async (req, res, next) => {
  if (!req.session || !req.session.userId) return next();
  try {
    const user = await User.findByPk(req.session.userId, { attributes: ['role', 'active'], raw: true });
    if (!user || user.active === false || user.active === 0) {
      delete req.session.userId;
      delete req.session.userRole;
      delete req.session.userName;
      delete req.session.avatarCache;
    } else if (req.session.userRole !== user.role) {
      req.session.userRole = user.role;
    }
  } catch (e) { return next(e); }
  return next();
};
