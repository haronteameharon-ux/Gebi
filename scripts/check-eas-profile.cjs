'use strict';

const { validateRelease } = require('./check-release.cjs');

if (process.env.EAS_BUILD_PROFILE === 'production') {
  const errors = validateRelease(process.env);
  if (errors.length) {
    console.error('Production build stopped:');
    for (const error of errors) console.error(`- ${error}`);
    process.exitCode = 1;
  }
} else {
  console.log('Non-production build: service readiness will be shown in the app.');
}
