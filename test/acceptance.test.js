'use strict';
// Acceptance tests mapped to the prompt's ACCEPTANCE TESTS list. Run: npm test
// The tests run in this order, in one process, sharing one database (see test/acceptance/harness.js).
require('./acceptance/harness');
require('./acceptance/01-core');
require('./acceptance/02-onboarding');
require('./acceptance/03-rounds-3-4');
require('./acceptance/04-calls-roles');
require('./acceptance/05-rounds-1-3b');
require('./acceptance/06-recent');
require('./acceptance/07-feature-use');
require('./acceptance/08-today-filters');
require('./acceptance/09-sso');
require('./acceptance/10-class-day');
require('./acceptance/11-push');
require('./acceptance/12-class-page');
require('./acceptance/13-graduation');
require('./acceptance/14-safety');
require('./acceptance/15-sessions');
require('./acceptance/16-practice-links');
require('./acceptance/17-calls-tools');
require('./acceptance/18-class-any');
require('./acceptance/19-family-app');
require('./acceptance/20-offers');
require('./acceptance/21-awards');
require('./acceptance/22-targets');
require('./acceptance/23-teacher-join');
require('./acceptance/24-autobook-delete');
require('./acceptance/25-handover');
