import { PipelineTemplate } from './templates/pipeline';
import { PrTemplate } from './templates/pr';
import { PushTemplate } from './templates/push';

export type Message =
  | { type: 'push'; props: Parameters<typeof PushTemplate>[0] }
  | { type: 'pr'; props: Parameters<typeof PrTemplate>[0] }
  | { type: 'pipeline'; props: Parameters<typeof PipelineTemplate>[0] };

export function renderMessage(message: Message): string {
  // Todos os templates e seus filhos são síncronos.
  switch (message.type) {
    case 'push':
      return PushTemplate(message.props) as string;
    case 'pr':
      return PrTemplate(message.props) as string;
    case 'pipeline':
      return PipelineTemplate(message.props) as string;
  }
}
