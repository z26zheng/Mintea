import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const utilities = '.flex-row{flex-direction:row}.items-center{align-items:center}.rounded-full{border-radius:9999px}';
export const styleLink = '<link rel="stylesheet" href="/_expo/static/css/web-fixture.css">';

export function writeWebStyles(directory) {
  mkdirSync(join(directory, '_expo/static/css'), { recursive: true });
  writeFileSync(join(directory, '_expo/static/css/web-fixture.css'), utilities);
  return styleLink;
}
