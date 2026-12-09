#!/usr/bin/env node
/** nearestStop: the thumb position for a saved value, including the unlimited stop. Needs Node 22.18+. */
const path = require('path');
const { pathToFileURL } = require('url');
let failed = 0;
const check = (name, ok) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failed++;
};
(async () => {
  const { nearestStop } = await import(pathToFileURL(path.join(__dirname, '..', 'utils/sliderStops.ts')).href);
  const stops = [0, 10, 20, 40, Infinity];
  check('exact stop', nearestStop(stops, 20) === 2);
  check('between stops goes to the nearer', nearestStop(stops, 42) === 3 && nearestStop(stops, 12) === 1);
  check('unlimited value finds the No limit stop', nearestStop(stops, Infinity) === 4);
  check('finite value never lands on the Infinity stop', nearestStop(stops, 1e9) === 3);
  check('past the last finite stop with no unlimited stop', nearestStop([1, 2, 3], 99) === 2);
  check('below the first stop', nearestStop([5, 10], 1) === 0);
  process.exit(failed ? 1 : 0);
})();
