import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Check each stored body without invoking it as the deployment role. Match
// by name because earlier migrations can define several functions.
export function migrationDigest(filename, name, schema = 'public', transform = (body) => body, parameters) {
  const source = readFileSync(new URL('../../supabase/migrations/' + filename, import.meta.url), 'utf8');
  const definitions = [...source.matchAll(/create (?:or replace )?function (\w+)\.(\w+)\([\s\S]*?as \$\$([\s\S]*?)\$\$;/gi)]
    .filter(([definition, namespace, candidate]) => namespace === schema && candidate === name &&
      // Match a complete simple argument list when a migration contains
      // overloads. Ambiguous or unfamiliar declarations fail closed.
      (parameters === undefined || definition.slice(definition.indexOf('(') + 1, definition.indexOf(')'))
        .trim().replace(/\s+/g, ' ') === parameters));
  if (definitions.length !== 1 || !definitions[0][3]) throw new Error('Expected one body for ' + name + ' in ' + filename);
  return createHash('sha256').update(transform(definitions[0][3].replaceAll('\r\n', '\n'))).digest('hex');
}
