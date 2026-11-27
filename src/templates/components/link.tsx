export function Link({ url, children }: { url: string; children?: string }) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:') {
    throw new Error('Link deve usar HTTPS');
  }
  return (
    <a href={parsed.href} safe>
      {children ?? url}
    </a>
  );
}
