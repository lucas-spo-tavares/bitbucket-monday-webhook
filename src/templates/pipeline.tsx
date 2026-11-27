import { escapeHtml } from '@kitajs/html';
import { Link } from './components/link';
import { Message } from './components/message';

export function PipelineTemplate({
  url,
  buildNumber,
  result,
  environment,
}: {
  url: string;
  buildNumber: number;
  result: string;
  environment?: string;
}) {
  if (result !== 'SUCCESSFUL') {
    return (
      <Message details={<Link url={url}>{`Pipeline #${buildNumber}`}</Link>}>
        Pipeline finalizada sem sucesso.
      </Message>
    );
  }

  const label = environment === 'production' ? 'produção' : environment;

  return (
    <Message details={<Link url={url}>{`Pipeline #${buildNumber}`}</Link>}>
      {escapeHtml(
        label
          ? `Pipeline finalizada com sucesso. Task entrou no ambiente ${label}.`
          : 'Pipeline finalizada com sucesso.',
      )}
    </Message>
  );
}
