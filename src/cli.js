import { readFile } from 'node:fs/promises';
import { runScenario } from './simulator.js';

const path = process.argv[2];
if (!path) {
  console.error('usage: node src/cli.js <scenario.json>');
  process.exit(1);
}

const scenario = JSON.parse(await readFile(path, 'utf8'));
const report = runScenario(scenario);
console.log(JSON.stringify(report, null, 2));
