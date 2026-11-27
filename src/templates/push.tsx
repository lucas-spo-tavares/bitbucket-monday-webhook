import { escapeHtml } from '@kitajs/html';
import { Link } from './components/link';
import { Message } from './components/message';

type PushProps =
  | { kind: 'branch-created' | 'push'; branch: string; url: string }
  | {
      kind: 'commit';
      branch: string;
      url: string;
      hash: string;
      message: string;
    };

export function PushTemplate(props: PushProps) {
  if (props.kind === 'commit') {
    return (
      <Message
        details={props.message.split('\n').map((line, index) => (
          <>
            {index > 0 ? <br /> : null}
            {escapeHtml(line)}
          </>
        ))}
      >
        Commit em {escapeHtml(props.branch)}:{' '}
        <Link url={props.url}>{props.hash.slice(0, 12)}</Link>
      </Message>
    );
  }

  return (
    <Message>
      {props.kind === 'branch-created' ? 'Branch criada' : 'Push na branch'}:{' '}
      <Link url={props.url}>{props.branch}</Link>
    </Message>
  );
}
