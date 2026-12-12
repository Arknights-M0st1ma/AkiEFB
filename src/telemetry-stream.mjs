export function subscribe({ req, res, events, telemetryState }) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  let blocked = false;
  let latest = null;

  function send(state) {
    // write(false) already accepted the frame. Keep only the newest subsequent snapshot.
    if (blocked) latest = state;
    else blocked = !res.write(`data: ${JSON.stringify(state)}\n\n`);
  }

  function drain() {
    blocked = false;
    if (latest) {
      const state = latest;
      latest = null;
      send(state);
    }
  }

  const heartbeat = setInterval(() => {
    if (!blocked) blocked = !res.write(': heartbeat\n\n');
  }, 15_000);

  function close() {
    clearInterval(heartbeat);
    latest = null;
    events.off('state', send);
    res.off('drain', drain);
    req.off('close', close);
    res.off('close', close);
  }

  req.once('close', close);
  res.once('close', close);
  res.on('drain', drain);
  events.on('state', send);
  send(telemetryState());
}
