import { spawn } from 'node:child_process';

const tasks = [
  spawn(process.execPath, ['--watch', 'server/index.mjs'], {
    stdio: 'inherit', env: { ...process.env, HOST: '127.0.0.1', PORT: '3000' },
  }),
  spawn(process.execPath, ['node_modules/vite/bin/vite.js', ...process.argv.slice(2)], { stdio: 'inherit' }),
];
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => tasks.forEach((task) => task.kill(signal)));
}
for (const task of tasks) {
  task.once('exit', (code) => {
    process.exitCode ||= code ?? 0;
    for (const sibling of tasks) if (sibling !== task) sibling.kill();
  });
}
