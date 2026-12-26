const express = require('express');
const {
  getAllSeasons,
  getSeasonById,
  createSeason,
  updateSeason,
  deleteSeason,
  joinSeason,
  getSeasonLeaderboard,
} = require('../controllers/season.controller');
const { attachUser } = require('../middleware/page-auth.middleware');
const { verifyToken } = require('../middleware/auth.middleware');
const { validate, seasonRules } = require('../middleware/validate.middleware');

const router = express.Router();
router.use(attachUser);   // verejné GET: súkromné súťaže vidí len ten, kto má prístup

// Verejné routes
router.get('/', getAllSeasons);
router.get('/:id', getSeasonById);
router.get('/:id/leaderboard', getSeasonLeaderboard);

// Chránené routes (vyžadujú prihlásenie)
router.use(verifyToken);
router.post('/', seasonRules.create, validate, createSeason);
router.put('/:id', updateSeason);
router.delete('/:id', deleteSeason);
router.post('/join', joinSeason);

module.exports = router;