// Loaded by measure_rooms only. No instrumentation endpoint in the game server.
import { monitorEventLoopDelay } from 'node:perf_hooks';
const delay = monitorEventLoopDelay({ resolution: 5 });
let started;
process.on('message', (msg) => {
  if (msg === 'begin') {
    started = process.cpuUsage();
    delay.enable();
  } else if (msg === 'end') {
    const used = process.cpuUsage(started);
    delay.disable();
    process.send({
      cpuMs: Math.round((used.system + used.user) / 1000),
      loopP99ms: +(delay.percentile(99) / 1e6).toFixed(2),
      peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024),
    });
  }
});
