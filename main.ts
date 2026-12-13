// TIDEPOOL LADDER entry for the pump.fun paper sprint replay.
// The grader runs `node /bot/main.ts`; strategy lives in strategy.ts and the
// wire shim is the kit SDK vendored byte for byte under vendor/.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
