// Dahba's reward schedule, the same numbers as the node (consensus/src/processes/coinbase.rs).
// All amounts in sompi (1 DAH = 100,000,000 sompi), as BigInt.

import { NETWORK } from './config.js';

export const SOMPI = 100_000_000n;
export const MAX_SUPPLY = 21_000_000_000n * SOMPI;
export const BPS = 10n;

const LAUNCH_BLOCKS = 60n * BPS; // one minute of blocks
const LAUNCH_REWARD = (3_990_000_000n * SOMPI) / LAUNCH_BLOCKS; // 6,650,000 DAH
const FIRST_YEAR_PER_SECOND = 5_388_033_310n;
const SECONDS_PER_MONTH = 2_629_800n;
const YEARS = 198n; // 197 years of rewards, then zero
const BLOCKS_PER_YEAR = 12n * SECONDS_PER_MONTH * BPS;

function perSecond(year) {
  if (year >= YEARS - 1n) return 0n;
  let reward = FIRST_YEAR_PER_SECOND;
  for (let y = 0n; y < year; y++) reward = (reward * 9n) / 10n;
  return reward;
}

// The lower reward: from this DAA score on a block is paid by a second table, which
// starts at a third of the first one's reward and loses a thirtieth each year in place of a tenth.
// Its years are the first table's years. It pays for 546 years. The networks made new for a test
// never switch.
const LOWER_REWARD_FROM = { mainnet: 2_060_000n, testnet: 7_900n }[NETWORK] ?? null;
const LOWER_FIRST_YEAR_PER_SECOND = 1_794_872_903n;
const LOWER_YEARS = 546n;

function lowerPerSecond(year) {
  if (year >= LOWER_YEARS) return 0n;
  let reward = LOWER_FIRST_YEAR_PER_SECOND;
  for (let y = 0n; y < year; y++) reward = (reward * 29n) / 30n;
  return reward;
}

const lower = (daa) => LOWER_REWARD_FROM !== null && daa >= LOWER_REWARD_FROM;

/** The reward of a block with this DAA score */
export function blockReward(daaScore) {
  const daa = BigInt(daaScore);
  if (daa < LAUNCH_BLOCKS) return LAUNCH_REWARD;
  const year = (daa - LAUNCH_BLOCKS) / BLOCKS_PER_YEAR;
  const second = lower(daa) ? lowerPerSecond(year) : perSecond(year);
  return (second + BPS - 1n) / BPS;
}

/** What comes after the current reward: the DAA score where it changes, and the new reward */
export function nextReward(daaScore) {
  const daa = BigInt(daaScore);
  if (daa < LAUNCH_BLOCKS) return { atDaaScore: LAUNCH_BLOCKS, reward: blockReward(LAUNCH_BLOCKS) };
  const year = (daa - LAUNCH_BLOCKS) / BLOCKS_PER_YEAR;
  const at = LAUNCH_BLOCKS + (year + 1n) * BLOCKS_PER_YEAR;
  // The switch to the lower reward comes before the first yearly step
  if (LOWER_REWARD_FROM !== null && daa < LOWER_REWARD_FROM && LOWER_REWARD_FROM < at) {
    return { atDaaScore: LOWER_REWARD_FROM, reward: blockReward(LOWER_REWARD_FROM) };
  }
  return { atDaaScore: at, reward: blockReward(at) };
}

/** sompi (BigInt or digits) as a plain decimal number of DAH, e.g. "3990000000.12345678" */
export function dah(sompi, trim = true) {
  const v = BigInt(sompi);
  const sign = v < 0n ? '-' : '';
  const a = v < 0n ? -v : v;
  const whole = a / SOMPI;
  let frac = (a % SOMPI).toString().padStart(8, '0');
  if (trim) frac = frac.replace(/0+$/, '');
  return sign + whole.toString() + (frac ? '.' + frac : '');
}
