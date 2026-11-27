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

export function html(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        char
      ]!,
  );
}

export function link(url: string, label = url): string {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:') {
    throw new Error('Link deve usar HTTPS');
  }
  return `<a href="${html(parsed.href)}">${html(label)}</a>`;
}
