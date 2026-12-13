import { parentPort, workerData } from 'node:worker_threads';
import { simulate } from './simulation.mjs';
import { evaluateWithGemini } from './gemini-simulation.mjs';

try {
  const result = workerData.mode === 'gemini' ? await evaluateWithGemini(workerData) : simulate(workerData);
  parentPort.postMessage({ result });
} catch (error) {
  parentPort.postMessage({ error: error.message });
}
