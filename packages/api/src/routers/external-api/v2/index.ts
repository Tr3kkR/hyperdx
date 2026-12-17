import express from 'express';

import { EXTERNAL_API_RATE_LIMIT_MAX } from '@/config';
import { parseBody } from '@/middleware/bodyParser';
import { orgKeyAuthChain } from '@/middleware/orgApiKeySurface';
import alertsRouter from '@/routers/external-api/v2/alerts';
import chartsRouter from '@/routers/external-api/v2/charts';
import connectionsRouter from '@/routers/external-api/v2/connections';
import dashboardRouter from '@/routers/external-api/v2/dashboards';
import savedSearchesRouter from '@/routers/external-api/v2/savedSearches';
import searchRouter from '@/routers/external-api/v2/search';
import sourcesRouter from '@/routers/external-api/v2/sources';
import teamRouter from '@/routers/external-api/v2/team';
import webhooksRouter from '@/routers/external-api/v2/webhooks';
import rateLimiter, { rateLimiterKeyGenerator } from '@/utils/rateLimiter';

const router = express.Router();

const defaultRateLimiter = rateLimiter({
  windowMs: 60 * 1000, // 1 minute
  max: EXTERNAL_API_RATE_LIMIT_MAX, // Limit each API key to this many requests per `window`
  standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
  legacyHeaders: false, // Disable the `X-RateLimit-*` headers
  keyGenerator: rateLimiterKeyGenerator,
});

// Every v2 route authenticates the same way. Mounted once at the router level
// so a sub-route added later inherits the guard instead of silently skipping
// it. The rate limiter still runs first.
const authenticate = orgKeyAuthChain('api');

// The root is a cheap key-validity probe and was never rate limited; keep it
// out of the shared per-key bucket.
router.get('/', authenticate, (req, res) => {
  res.json({
    version: 'v2',
    user: req.user && {
      _id: req.user._id,
      // A service account's accessKey is its org key hash; don't hand it out.
      ...(req.user.isVirtual ? {} : { accessKey: req.user.accessKey }),
      createdAt: req.user.createdAt,
      email: req.user.email,
      isVirtual: req.user.isVirtual,
      name: req.user.name,
      onboardingData: req.user.onboardingData,
      team: req.user.team,
      updatedAt: req.user.updatedAt,
    },
  });
});

router.use(defaultRateLimiter);
router.use(authenticate);
router.use(parseBody);

router.use('/alerts', alertsRouter);

router.use('/charts', chartsRouter);

router.use('/connections', connectionsRouter);

router.use('/dashboards', dashboardRouter);

router.use('/sources', sourcesRouter);

router.use('/saved-searches', savedSearchesRouter);

router.use('/search', searchRouter);

router.use('/webhooks', webhooksRouter);

router.use('/team', teamRouter);

export default router;
