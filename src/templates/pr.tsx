import { escapeHtml } from '@kitajs/html';
import { Link } from './components/link';
import { Message } from './components/message';

export function PrTemplate({
  action,
  url,
  id,
  title,
  source,
  destination,
}: {
  action: 'opened' | 'rejected' | 'merged';
  url: string;
  id: number;
  title: string;
  source: string;
  destination: string;
}) {
  const labels = {
    opened: 'PR aberto',
    rejected: 'PR fechado sem merge',
    merged: 'PR mergeado',
  };
  return (
    <Message details={escapeHtml(`${source} → ${destination}`)}>
      {labels[action]}: <Link url={url}>{`#${id} ${title}`}</Link>
    </Message>
  );
}
