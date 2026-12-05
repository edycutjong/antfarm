// Bakes a build id into the bundle so a running Server instance can be matched to its deploy.
import { writeFileSync } from 'node:fs';
writeFileSync(new URL('../src/build-info.json', import.meta.url), JSON.stringify({ builtAt: new Date().toISOString() }) + '\n');
