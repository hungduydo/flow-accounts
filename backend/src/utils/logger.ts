const IS_DEBUG = process.env.DEBUG === 'true' || process.env.NODE_ENV !== 'production';

function ts() {
  return new Date().toISOString().slice(11, 23); // HH:MM:SS.mmm
}

export const log = {
  info: (msg: string, data?: unknown) => {
    console.log(`[${ts()}] INFO  ${msg}`, data !== undefined ? data : '');
  },
  debug: (msg: string, data?: unknown) => {
    if (!IS_DEBUG) return;
    console.log(`[${ts()}] DEBUG ${msg}`, data !== undefined ? data : '');
  },
  warn: (msg: string, data?: unknown) => {
    console.warn(`[${ts()}] WARN  ${msg}`, data !== undefined ? data : '');
  },
  error: (msg: string, err?: unknown) => {
    console.error(`[${ts()}] ERROR ${msg}`);
    if (err instanceof Error) {
      console.error(`         ${err.message}`);
      if (IS_DEBUG && err.stack) {
        console.error(err.stack.split('\n').slice(1).map(l => `         ${l}`).join('\n'));
      }
    } else if (err !== undefined) {
      console.error('        ', err);
    }
  },
};
