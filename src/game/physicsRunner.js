const { DT } = require('./game-core');

function yieldToEventLoop() {
  return new Promise(resolve => setImmediate(resolve));
}

async function simulateToRest(world, maxSeconds = 14) {
  let ticks = 0;
  const maxTicks = Math.ceil(maxSeconds / DT);
  while (world.moving() && ticks < maxTicks) {
    world.step();
    ticks += 1;
    if (ticks % 120 === 0) await yieldToEventLoop();
  }
  return { seconds: ticks * DT, settled: !world.moving() };
}

module.exports = { simulateToRest };
