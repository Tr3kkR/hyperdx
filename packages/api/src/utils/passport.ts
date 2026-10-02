import passport from 'passport';
import { Strategy as LocalStrategy } from 'passport-local';

import { findUserById } from '@/controllers/user';
import { authenticate } from '@/db/repos/users';

import logger from './logger';

passport.serializeUser(function (user, done) {
  done(null, String((user as Express.User)._id));
});

passport.deserializeUser(function (id: string, done) {
  try {
    const user = findUserById(id);
    // A session can never belong to a service account.
    if (user == null || user.isVirtual) {
      // The session outlived the user, e.g. the account was deleted. That is
      // not a server fault, and reporting it as one turned every request
      // still carrying the cookie into a 500, public routes included, so the
      // browser could not even reach the login page. `false` is passport's
      // "no such user" signal: the request continues unauthenticated.
      return done(null, false);
    }
    done(null, user);
  } catch (error) {
    done(error);
  }
});

passport.use(
  new LocalStrategy(
    {
      usernameField: 'email',
    },
    async function (username, password, done) {
      try {
        // Service accounts are refused inside authenticate, before any
        // password check, since they have no password to check.
        const { user, error } = await authenticate(username, password);
        if (error) {
          logger.info({
            message: `Login for "${username}" failed, ${error}"`,
            type: 'user_login',
            authType: 'password',
          });
        }
        return done(null, user, error);
      } catch (err) {
        logger.error({ err, username }, 'Login failed with error');
        return done(err);
      }
    },
  ),
);

export default passport;
