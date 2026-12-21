// Minimal structured logger: one JSON object per line on stdout, with the
// numeric levels used by pino (30 info, 40 warn, 50 error) so log tooling can
// filter on them. No dependency, nothing to scan or patch.
const LEVELS = { info: 30, warn: 40, error: 50 };

function write(level, fields, msg) {
  if (process.env.LOG_LEVEL === 'silent') return;
  const line = {
    level: LEVELS[level],
    time: new Date().toISOString(),
    service: 'sample-microservice',
    ...fields,
    msg,
  };
  process.stdout.write(`${JSON.stringify(line)}\n`);
}

module.exports = {
  info: (fields, msg) => write('info', fields, msg),
  warn: (fields, msg) => write('warn', fields, msg),
  error: (fields, msg) => write('error', fields, msg),
};
