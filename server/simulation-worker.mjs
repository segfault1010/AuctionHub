import { parentPort, workerData } from 'node:worker_threads';
import { simulate } from './simulation.mjs';

try {
  parentPort.postMessage({ result: simulate(workerData) });
} catch (error) {
  parentPort.postMessage({ error: error.message });
}
