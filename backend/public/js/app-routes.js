// Webová adresa → obrazovka appky (null = appka vlastnú obrazovku nemá).
// JEDINÝ zdroj pravdy: vkladá sa do <head> (partials/app-detect.ejs) a používa
// ho app.js (odkazy) aj sw.js (ťuknutie na notifikáciu).
self.tifoAppUrl = function (href) {
  if (!href || href.charAt(0) !== '/') return null;
  var m = /^([^?#]*)(\?[^#]*)?/.exec(href), p = m[1], q = m[2] || '';
  if (p.length > 1) p = p.replace(/\/$/, '');
  var FIXED = { '/': '/app', '/my': '/app', '/profile': '/app/profil', '/notifications': '/app/notifikacie',
    '/moje-tipy': '/app/tipovat', '/leaderboards': '/app/rebricky', '/logout': '/logout?source=app' };
  if (Object.prototype.hasOwnProperty.call(FIXED, p)) return FIXED[p];
  // pozvánka do ligy (tifo.sk/join?code=…) → obrazovka Ligy
  if (p === '/join') return '/app/pridat' + q;
  if ((m = /^\/leagues\/(\d+)$/.exec(p))) return '/app/liga/' + m[1];
  if ((m = /^\/rounds\/(\d+)(?:\/results)?$/.exec(p))) return '/app/kolo/' + m[1];
  if ((m = /^\/seasons\/(\d+)$/.exec(p))) return '/app/sezona/' + m[1];
  if ((m = /^\/seasons\/(\d+)\/leaderboard$/.exec(p))) return '/app/sezona/' + m[1] + '#rebricek';
  if ((m = /^\/seasons\/(\d+)\/zapasy$/.exec(p))) return '/app/tipovat?sezona=' + m[1];
  return null;
};
