// Ticks the SoupJam scheduler from a worker, which browsers throttle far less than
// timers on a background tab's main thread.
setInterval(() => postMessage(0), 25);
