require('dotenv').config();
// monitoring chýb (Sentry) — čo najskôr, aby zachytil aj chyby pri štarte
const monitoring = require('./src/config/monitoring');
monitoring.init();
monitoring.installProcessHandlers();
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const morgan = require('morgan');
const compression = require('compression');
const path = require('path');
const syncDatabase = require('./src/config/db.sync');

const { errorHandler, notFoundHandler } = require('./src/middleware/error.middleware');
const { createSessionStore } = require('./src/config/session-store');
const { provideCsrfToken, verifyCsrf } = require('./src/middleware/csrf.middleware');
const dt = require('./src/utils/datetime.util');
const scheduler = require('./src/utils/scheduler');

// API routes (vracajú JSON — pre akcie cez fetch z prehliadača)
const authApi = require('./src/routes/auth.routes');
const userApi = require('./src/routes/user.routes');
const seasonApi = require('./src/routes/season.routes');
const leagueApi = require('./src/routes/league.routes');
const roundApi = require('./src/routes/round.routes');
const matchApi = require('./src/routes/match.routes');
const teamApi = require('./src/routes/team.routes');
const tipApi = require('./src/routes/tip.routes');
const pushApi = require('./src/routes/push.routes');

// Page routes (vracajú HTML cez EJS render)
const pageRoutes = require('./src/routes/page.routes');

const app = express();
const PORT = process.env.PORT || 5000;
const isProd = process.env.NODE_ENV === 'production';

// ---- kontrola SESSION_SECRET ----
// V produkcii MUSÍ byť nastavený silný tajný kľúč — inak by sa session cookie
// podpisovala verejne známym fallbackom a dala by sa sfalšovať. Radšej spadnúť
// pri štarte s jasnou hláškou než tíško bežať nebezpečne.
if (isProd && (!process.env.SESSION_SECRET || process.env.SESSION_SECRET === 'zmen-ma')) {
  console.error('FATALNE: SESSION_SECRET nie je nastaveny (alebo ma predvolenu hodnotu). '
    + 'Nastav ho v .env, napr.: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"');
  process.exit(1);
}
const SESSION_SECRET = process.env.SESSION_SECRET || 'zmen-ma';

// za nginx reverse proxy — aby secure cookie a req.protocol fungovali správne
app.set('trust proxy', 1);

// heslá (ani zahashované) nikdy neposielame v JSON odpovediach
app.set('json replacer', (key, value) => (key === 'password' ? undefined : value));

// ---- EJS view engine ----
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
// Cache skompilovaných šablón. Express ju zapína len pri NODE_ENV=production —
// ak produkcia beží s NODE_ENV=development (napr. skopírovaný .env.example),
// každá stránka by sa pri každom requeste kompilovala nanovo. Preto ju
// zapíname vždy, okrem `npm run dev` (nodemon) alebo VIEW_CACHE=false.
app.set('view cache', process.env.VIEW_CACHE
  ? process.env.VIEW_CACHE !== 'false'
  : process.env.npm_lifecycle_event !== 'dev');

// ---- health check (pre deploy a uptime monitoring, napr. UptimeRobot) ----
// Odpovie 200, keď beží aplikácia aj databáza; inak 503. Bez session/DB zápisov.
app.get('/health', async (req, res) => {
  try {
    const { sequelize } = require('./src/models');
    await sequelize.query('SELECT 1', { type: sequelize.QueryTypes.SELECT });
    res.set('Cache-Control', 'no-store').json({ status: 'ok', version: app.locals.assetV, uptime: Math.round(process.uptime()) });
  } catch (e) {
    res.status(503).set('Cache-Control', 'no-store').json({ status: 'error', message: 'databáza nedostupná' });
  }
});

// ---- Digital Asset Links pre Android appku (TWA z Google Play) ----
// Google ním overí, že appka sk.tifo.app patrí k tejto doméne — bez neho by
// appka zobrazovala adresný riadok. Odtlačky (SHA-256) podpisových kľúčov:
//   • upload kľúč (vstavaný nižšie),
//   • kľúč Google Play App Signing — skopíruj ho z Play Console (Nastavenie →
//     Integrita aplikácie) do .env ako TWA_SHA256 (viac hodnôt oddeľ čiarkou).
const TWA_UPLOAD_SHA256 = '23:F0:4C:CB:54:FB:7D:6D:8C:66:C3:AD:0F:B9:2C:07:42:7A:4D:FB:04:DC:A0:6B:D7:11:0B:33:24:D3:6F:2A';
app.get('/.well-known/assetlinks.json', (req, res) => {
  const fingerprints = [TWA_UPLOAD_SHA256, ...String(process.env.TWA_SHA256 || '').split(',')]
    .map((f) => f.trim().toUpperCase())
    .filter((f) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(f));
  res.set('Cache-Control', 'public, max-age=3600').json([{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: process.env.TWA_PACKAGE || 'sk.tifo.app',
      sha256_cert_fingerprints: [...new Set(fingerprints)],
    },
  }]);
});

// ---- kompresia odpovedí (HTML, CSS, JS, JSON) ----
// HTML stránky majú desiatky KB — gzip ich zmenší ~5–8×.
app.use(compression());

// ---- meranie času odpovede (Server-Timing + log pomalých stránok) ----
app.use(require('./src/middleware/timing.middleware'));

// ---- verzia assetov (cache-busting) ----
// CSS/JS sa v šablónach odkazujú ako /css/x.css?v=<assetV>. Prehliadač si ich
// môže dlho držať v cache a po nasadení novej verzie sa URL zmení.
app.locals.assetV = require('./src/utils/asset-version');

// ---- statické súbory (CSS, shell.js, enhance.js, obrázky) ----
// Verzované assety (?v=…) a obrázky sa cachujú dlho; ostatné krátko.
const staticDir = path.join(__dirname, 'public');
app.use(express.static(staticDir, {
  setHeaders(res, filePath) {
    const req = res.req;
    if (/[\\/]sw\.js$/.test(filePath)) {
      // service worker sa musí vždy overiť, inak by sa nová verzia nenačítala
      res.setHeader('Cache-Control', 'no-cache');
    } else if (req && req.query && req.query.v) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    } else if (/\.(webp|png|jpe?g|avif|svg|ico|woff2?)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=604800');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=3600');
    }
  },
}));

// ---- bezpečnosť a logovanie ----
// helmet s vypnutým CSP (inline štýly v šablónach); pri produkcii doladiť
app.use(helmet({
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      // povoliť obrázky (logá tímov, covery) z hocijakej https domény + data: + blob:
      'img-src': ["'self'", 'https:', 'data:', 'blob:'],
      // pre prípadné inline štýly v šablónach
      'style-src': ["'self'", "'unsafe-inline'", 'https:'],
      // Google Analytics (gtag) + AdSense skripty
      'script-src': [
        "'self'", "'unsafe-inline'",
        'https://www.googletagmanager.com',
        'https://pagead2.googlesyndication.com',
        'https://*.adtrafficquality.google',
      ],
      // povoliť inline event handlery (onchange/onclick v šablónach);
      // helmet defaultne nastavuje script-src-attr na 'none', čo ich blokuje
      'script-src-attr': ["'unsafe-inline'"],
      // fetch/beacon ciele: naše API + GA merania + AdSense
      'connect-src': [
        "'self'",
        'https://*.google-analytics.com',
        'https://*.analytics.google.com',
        'https://www.googletagmanager.com',
        'https://pagead2.googlesyndication.com',
        'https://*.adtrafficquality.google',
      ],
      // AdSense renderuje reklamy v iframe z týchto domén
      'frame-src': [
        "'self'",
        'https://googleads.g.doubleclick.net',
        'https://tpc.googlesyndication.com',
        'https://www.google.com',
        'https://*.adtrafficquality.google',
      ],
    },
  },
}));
if (!isProd) app.use(morgan('dev'));

// ---- parsovanie tiel požiadaviek ----
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// ---- session (nahrádza JWT v localStorage) ----
// Perzistentný store v MariaDB — sessions prežijú reštart servera a fungujú aj
// pri viacerých inštanciách (na rozdiel od predvoleného MemoryStore).
app.use(session({
  secret: SESSION_SECRET,
  store: createSessionStore(),
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: isProd,          // cez HTTPS posielať cookie len bezpečne
    sameSite: 'lax',
    maxAge: 1000 * 60 * 60 * 24 * 7,
  }, // 7 dní
}));

// ---- CSRF: zabezpeč token v session a sprístupni ho šablónam ----
// (samotné overenie tokenu je až na mutujúcich routes cez verifyCsrf)
app.use(provideCsrfToken);

// ---- sprístupnenie prihláseného používateľa všetkým šablónam ----
app.use(require('./src/middleware/active-user.middleware'));
app.use(async (req, res, next) => {
  // Formátovanie dátumov v slovenskej zóne (Europe/Bratislava) bez ohľadu na to,
  // v akej zóne beží server. Šablóny majú volať tieto helpery namiesto
  // `new Date(x).toLocaleString(...)`, ktoré by použilo zónu servera (na VPS UTC).
  res.locals.fmtDate = dt.fmtDate;
  res.locals.fmtDateShort = dt.fmtDateShort;
  res.locals.fmtTime = dt.fmtTime;
  res.locals.fmtDateTime = dt.fmtDateTime;
  res.locals.fmtDateTimeShort = dt.fmtDateTimeShort;
  res.locals.fmtDateLong = dt.fmtDateLong;
  res.locals.toLocalInputValue = dt.toLocalInputValue;
  res.locals.appTimeZone = dt.TZ;

  res.locals.currentUserId = req.session.userId || null;
  res.locals.currentUserRole = req.session.userRole || null;
  res.locals.googleAuth = !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
  res.locals.currentUserName = req.session.userName || null;
  // Analytics/Ads: šablóny vložia skripty len ak sú ID nastavené v .env
  res.locals.gaMeasurementId = process.env.GA_MEASUREMENT_ID || '';
  res.locals.adsenseClientId = process.env.ADSENSE_CLIENT_ID || '';
  // canonical URL — absolútna adresa stránky bez query stringu (SEO: zabráni
  // duplicitnému indexovaniu variantov ako /leaderboards?season=1)
  const appBase = (process.env.APP_URL || 'https://tifo.sk').replace(/\/$/, '');
  res.locals.canonicalUrl = appBase + (req.path === '/' ? '/' : req.path.replace(/\/$/, ''));
  // profilová fotka prihláseného — načítava sa z DB (lacný select podľa PK),
  // aby bola vždy aktuálna bez ohľadu na to, kedy bola nastavená.
  // Avatar sa drží v session (načíta sa raz za AVATAR_TTL), nie pri každom
  // requeste — šetrí jeden DB dotaz na každú stránku.
  res.locals.currentUserImage = null;
  if (req.session.userId) {
    const AVATAR_TTL = 5 * 60 * 1000;
    const cached = req.session.avatarCache;
    if (cached && cached.uid === req.session.userId && Date.now() - cached.at < AVATAR_TTL) {
      res.locals.currentUserImage = cached.img;
    } else {
      try {
        const { User } = require('./src/models');
        const u = await User.findByPk(req.session.userId, { attributes: ['profileImage'] });
        res.locals.currentUserImage = u ? (u.profileImage || null) : null;
        req.session.avatarCache = { uid: req.session.userId, img: res.locals.currentUserImage, at: Date.now() };
      } catch (e) { /* ignoruj — avatar je vedľajší */ }
    }
  }
  next();
});

// ---- CSRF overenie ----
// Kontroluje token pri POST/PUT/PATCH/DELETE (GET/HEAD/OPTIONS sa preskočia).
// Umiestnené ZA parsermi tela a session, PRED routami. Platí pre API aj stránky.
app.use(verifyCsrf);

// ---- API (JSON) ----
app.use('/api/auth', authApi);
app.use('/api/users', userApi);
app.use('/api/seasons', seasonApi);
app.use('/api/leagues', leagueApi);
app.use('/api/rounds', roundApi);
app.use('/api/matches', matchApi);
app.use('/api/teams', teamApi);
app.use('/api/tips', tipApi);
app.use('/api/push', pushApi);

// ---- Stránky (HTML cez EJS) ----
app.use('/', pageRoutes);

// ---- 404 — žiadna z routes vyššie nesedela ----
// Musí byť ZA všetkými routes a PRED errorHandlerom. Vytvorí ApiError(404),
// ktorý errorHandler vyrenderuje ako HTML stránku (prehliadač) alebo JSON (/api/*).
app.use(notFoundHandler);

// ---- Error handling (úplne posledný middleware) ----
app.use(errorHandler);

// ---- štart ----
// Synchronizáciu riadi DB_SYNC (force/alter/off) — nie NODE_ENV.
syncDatabase()
  .then(() => {
    console.log('Inicializácia DB hotová.');
    // Plánovač časovo viazaných notifikácií (otvorenie kola, uzávierka,
    // spustenie sezóny, prevádzkové kontroly pre adminov). Až po inicializácii
    // DB, aby mal pripravené modely.
    scheduler.start();
    // Automatické výsledky a program zápasov (TheSportsDB) — viď utils/auto-results.js
    require('./src/utils/auto-results').start();
    // Príprava veľkých rebríčkov na pozadí, aby ani prvý návštevník po
    // nasadení nečakal na výpočet (viď standings.util — precomputed).
    setTimeout(async () => {
      const t = Date.now();
      try {
        await require('./src/controllers/leaderboardPage.controller').warmGlobal();
        const n = await require('./src/utils/standings.util').warmOfficial();
        console.log(`[standings] rebríčky pripravené (${n} oficiálnych líg) za ${Date.now() - t} ms`);
      } catch (e) { console.error('[standings] príprava rebríčkov zlyhala:', e.message); }
    }, 3000);
  })
  .catch((error) => console.error('Chyba pri inicializácii databázy:', error));

app.listen(PORT, () => console.log(`Tiperliga beží na porte ${PORT}`));