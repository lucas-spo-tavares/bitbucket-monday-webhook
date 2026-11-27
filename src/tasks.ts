import { config } from './config';

export function taskIds(
  texts: Array<string | undefined>,
  prefixes = config.taskPrefixes,
): string[] {
  if (!prefixes.length) {
    return [];
  }
  const escaped = prefixes.map((prefix) =>
    prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
  );
  const pattern = new RegExp(
    `(?<![a-z0-9])(?:${escaped.join('|')})-[0-9]+(?![a-z0-9])`,
    'gi',
  );
  return [
    ...new Set(
      texts.flatMap((text) =>
        [...(text ?? '').matchAll(pattern)].map((match) =>
          match[0].toUpperCase(),
        ),
      ),
    ),
  ];
}
