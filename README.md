# Bitbucket → Monday

Lambda em TypeScript, exposta por uma Function URL pública. Recebe webhooks do Bitbucket Cloud e publica atualizações nas tasks do Monday. A infraestrutura é gerenciada pelo CloudFormation, sem API Gateway, Terraform ou Serverless Framework.

## Configuração

Requer Node.js 22+, npm e AWS CLI v2 atualizado e autenticado. O deploy precisa de permissões para gerenciar stacks CloudFormation e seus recursos: Lambda, IAM e CloudWatch Logs, incluindo `iam:PassRole`.

Preencha o `.env` local, ignorado pelo Git, apenas com a configuração do deploy:

```dotenv
AWS_PROFILE=seu-perfil
AWS_REGION=sa-east-1
LAMBDA_FUNCTION_NAME=bitbucket-monday-webhook
```

- `AWS_PROFILE`: perfil selecionado pelo AWS CLI a partir do `.env`, exportado pelo `source`. Para SSO, execute `aws sso login --profile seu-perfil` antes do deploy. Não é enviado à Lambda.
- `AWS_REGION` e `LAMBDA_FUNCTION_NAME`: região e nome da Lambda. A stack usa o mesmo nome da função. `AWS_REGION` já é fornecido pelo runtime AWS e não é reenviado como variável da função.
- `.env.example` contém apenas o modelo e pode ser versionado.

O `workspace.config.json` é local e ignorado pelo Git. Em um novo clone, copie o modelo e substitua os valores de exemplo pelos seus:

```sh
cp workspace.config.example.json workspace.config.json
```

O `workspace.config.json` contém os padrões globais e os repositórios autorizados:

- `taskPrefixes`: inicialmente `["SMART"]`. Reconhece `smart-49-rbac`, `feature/SMART-49` e referências em mensagens, sem diferenciar caixa. Várias tasks no mesmo evento recebem a atualização.
- `environments`: `development → development`, `release → release`, `master → production`. A comparação ignora caixa e exige correspondência exata. Para uma pipeline chamada `deploy-dev`, por exemplo, adicione `"deploy-dev": "development"`.

- `bitbucketToken`: **opcional**. Complementa commits truncados, consulta commits de PRs e habilita pipelines. Precisa de leitura de repositórios, PRs e pipelines: em um API token pessoal, `read:repository:bitbucket`, `read:pullrequest:bitbucket` e `read:pipeline:bitbucket`. Sem token, pushes e PRs usam apenas os dados do webhook.
- `bitbucketEmail`: email Atlassian para autenticação Basic com API token pessoal. Para access token Bearer, deixe vazio.
- `mondayToken`: token com acesso de leitura aos boards/itens/pessoas e escrita de atualizações.
- `bitbucketUserUuid`: UUID da sua conta no Bitbucket, incluindo as chaves. Com ele configurado, commits de outros autores ou sem conta identificada são ignorados. Criação de branch, pushes sem commits e ações de PR exigem que `actor.uuid` seja seu. Nas pipelines, consideramos apenas mensagens de commits seus; branch do alvo só é considerada quando o commit alvo é seu, e textos de PRs exigem autoria sua e ao menos um commit seu. Quem dispara a pipeline não altera esse critério. Sem esse campo, não há filtro de autoria. Quando ambos os filtros estão configurados, a alteração precisa passar pelo filtro do Bitbucket e a task precisa estar atribuída a `mondayUserId`.
- `mondayUserId`: ID do usuário que deve estar atribuído diretamente à task em alguma coluna de pessoas. Tasks atribuídas também a outros usuários continuam elegíveis; tasks sem atribuição, atribuídas apenas a outros usuários ou somente a equipes são ignoradas com sucesso. O filtro é global e se aplica a pushes, branches, PRs e pipelines. Se omitido, não há filtro por responsável. Consulte o ID com `query { me { id name } }` na API do Monday.
- `repositories`: objeto indexado pelo nome do repositório (slug de `repository.full_name`, sem o workspace). Cada repositório precisa de um `secret` compartilhado com seu webhook, diferente dos tokens de API. Gere com `openssl rand -hex 32` e copie para a configuração local e para o webhook do repositório.
- `taskPrefixes` e `environments` dentro de um repositório são opcionais. Cada campo omitido herda o padrão global; um campo definido substitui integralmente o respectivo padrão, inclusive quando vazio. Não há mescla entre mapas de ambientes.

```json
{
  "bitbucketToken": "token-do-bitbucket",
  "bitbucketEmail": "seu-email@exemplo.com",
  "mondayToken": "token-do-monday",
  "mondayUserId": "123456789",
  "bitbucketUserUuid": "{seu-uuid-bitbucket}",
  "taskPrefixes": ["SMART"],
  "environments": {
    "development": "development",
    "release": "release",
    "master": "production"
  },
  "repositories": {
    "wap_smart": { "secret": "secret-do-wap-smart" },
    "outro_repo": {
      "secret": "secret-do-outro-repo",
      "taskPrefixes": ["OUTRO"],
      "environments": { "develop": "development", "main": "production" }
    }
  }
}
```

`wap_smart` herda os padrões globais. `outro_repo` reconhece apenas tasks `OUTRO-*` e usa apenas `develop` e `main` como ambientes. Repositórios não cadastrados ou sem secret válido são rejeitados. A seleção usa apenas o nome do repositório e pressupõe nomes únicos no workspace.

## Executar verificações e fazer deploy

```sh
npm ci
npm run format
npm run check
npm run build
npm run deploy
```

O template `cloudformation.yaml` define a Lambda Node.js 22 (handler `index.handler`, timeout de 60 segundos), a role com permissão apenas para seus logs, o grupo de logs com retenção de 30 dias, a Function URL pública e as duas permissões de invocação necessárias. CloudFormation resolve as dependências e cria ou atualiza a stack com o mesmo comando de deploy.

`npm run deploy` executa `scripts/deploy.sh`: carrega o `.env` com `source`, compila e incorpora o bundle em `dist/cloudformation.yaml`, depois executa `aws cloudformation deploy`. O código é incluído na propriedade `Code.ZipFile`; o CloudFormation cria o ZIP, dispensando um bucket S3 para esse bundle pequeno. O bundle é minificado e o YAML é gerado sem quebra automática de linhas para reduzir o tamanho do template. O script verifica o limite de 51.200 bytes do deploy direto antes de chamar a AWS CLI. Os arquivos gerados ficam em `dist/`, ignorado pelo Git. O JSON de configuração, incluindo tokens e secrets por repositório, é incorporado ao bundle e ao template gerado em `dist/`. Esses arquivos contêm secrets e devem permanecer fora do Git, assim como `workspace.config.json`.

O `.env` deve usar sintaxe válida de Bash. O trecho Node embutido prepara o template e o parâmetro `FunctionName` por um arquivo temporário, removido ao fim. As credenciais da integração vêm exclusivamente de `workspace.config.json`; a Lambda não precisa de variáveis de ambiente da integração. Tokens e secrets são incorporados ao bundle e ao template gerado, ambos ignorados pelo Git. Erros da AWS CLI são exibidos diretamente e interrompem o script.

Se já existir uma Lambda com o mesmo nome criada fora da stack, será necessário importá-la para o CloudFormation ou escolher outro `LAMBDA_FUNCTION_NAME`; o deploy não apaga recursos preexistentes.

O deploy imprime a URL. Em cada repositório cadastrado em `repositories`, configure um webhook com essa URL e o `secret` correspondente. O token deve ter acesso aos repositórios envolvidos. O repositório é obtido do payload ou consultado pelo UUID nos eventos de pipeline. Selecione:

| Evento                          | Header `X-Event-Key`    | Atualização no Monday                                               |
| ------------------------------- | ----------------------- | ------------------------------------------------------------------- |
| Push                            | `repo:push`             | Branch criada e seu link, ou commits com mensagem, branch e link    |
| PR criado                       | `pullrequest:created`   | PR aberto, título, link, origem e destino                           |
| PR rejeitado                    | `pullrequest:rejected`  | PR fechado sem merge e link                                         |
| PR mergeado                     | `pullrequest:fulfilled` | Merge com link, origem e destino, incluindo `master` e `release`    |
| Pipeline / OpenTelemetry traces | `pipeline:span_created` | Sucesso e ambiente configurado; em erro/interrupção, somente o link |

Uma branch nova reúne os identificadores do nome e das mensagens dos commits. PRs reúnem identificadores da branch de origem, título, descrição e mensagens dos commits; com token, os commits são consultados mesmo quando já existe referência no payload. Pushes associam cada commit às tasks da branch e da sua própria mensagem. Com token, pushes truncados são completados pela API, mesmo quando há identificadores na branch, respeitando o intervalo entre o alvo antigo e o novo. Na criação de branch sem alvo anterior, a consulta pode incluir o histórico herdado até o novo alvo. Sem token, branches, pushes e PRs usam apenas os dados entregues pelo webhook. Identificadores repetidos são unificados. Exclusão de branches é ignorada.

O webhook de pipeline tem formato OpenTelemetry. **Sem `bitbucketToken`, eventos de pipeline são ignorados**, com motivo registrado nos logs. Com token, processamos apenas `bbc.pipeline_run`, ignorando spans de steps, containers e logs. Consultamos a execução pela API para obter seu resultado real: `COMPLETE` no trace não significa que o deploy teve sucesso. Reconhecemos o ambiente pelo seletor da pipeline e, quando ele está vazio, pela branch/tag. Um seletor desconhecido não herda o ambiente da branch. Sem ambiente reconhecido, informamos apenas o sucesso e o link. O mapeamento pressupõe que as pipelines configuradas como ambientes realmente fazem o deploy.

Para encontrar tasks na execução, consultamos seu commit alvo, os PRs associados, os commits desses PRs e as mensagens do histórico até o alvo. O intervalo do histórico exclui os commits alcançáveis pela última pipeline anterior bem-sucedida da mesma referência e seletor (incluindo seus tipos), concluída antes do início da execução atual. Execuções com falha não avançam essa referência. Sem execução anterior correspondente, consultamos todo o histórico alcançável pelo alvo, que pode incluir tasks antigas. A referência é obtida pela API do Bitbucket, sem armazenamento local de deploys. O filtro de autoria é aplicado a cada commit do histórico; a branch do alvo continua exigindo autoria do commit alvo. As consultas têm limite de 20 páginas por listagem; excedê-lo retorna erro antes da publicação, sem tratar um histórico incompleto como completo.

## Remover a infraestrutura

```sh
npm run undeploy
```

O comando carrega o `.env` e exclui a stack definida por `LAMBDA_FUNCTION_NAME` na região `AWS_REGION`, usando o mesmo perfil AWS do deploy. Aguarda a conclusão da exclusão e interrompe com erro se a AWS CLI falhar.

A exclusão remove todos os recursos do template: Lambda, Function URL, permissões de invocação, role IAM e grupo de logs do CloudWatch, incluindo seus logs. O webhook configurado no Bitbucket deve ser removido manualmente.

## Segurança e limites

Interpretamos o JSON para identificar o repositório e validamos HMAC-SHA256 do body original com `X-Hub-Signature` e o secret daquele repositório, usando comparação em tempo constante, antes de acessar APIs ou publicar atualizações. Em pipelines sem o nome do repositório, primeiro exigimos uma assinatura válida com algum dos secrets cadastrados; depois de resolver o UUID pela API, confirmamos que a assinatura corresponde ao secret do repositório resolvido antes de consultar a execução. Suporta o body em Base64 da Function URL. Assinatura ausente/inválida ou repositório não cadastrado retorna `401`, JSON inválido retorna `400`, métodos diferentes de POST retornam `405` e eventos desconhecidos autenticados retornam `200` sem processamento.

A localização de tasks descobre todos os boards acessíveis pelo token, incluindo clássicos e multinível, ativos e arquivados, e ignora boards excluídos. Usa o prefixo configurado nas colunas nativas de ID para selecionar os boards relevantes antes de consultar seus itens, com paginação independente por board. Compara o texto exato do identificador, ignorando caixa. No board verificado, a API retorna a chave personalizada `SMART-49` no campo `text`, permitindo localizar o ID interno do item automaticamente. Não é necessário configurar IDs de boards, nem manter mapa manual ou calcular IDs pelo sufixo. Tasks ausentes, identificadores presentes em itens diferentes ou falhas ao consultar os boards retornam erro antes de qualquer publicação. Depois de localizar os itens, aplicamos `mondayUserId` às atribuições das colunas de pessoas; somente os itens autorizados recebem comentários. Se nenhum item for autorizado, retornamos `200` sem publicar. O critério do Monday é a alocação atual da task; quando `bitbucketUserUuid` está configurado, ele também precisa autorizar a alteração antes dessa etapa.

Respostas `401` ou `403` nas consultas à API do Bitbucket são opcionais: registramos um warning sanitizado no CloudWatch e continuamos os demais fluxos com os dados disponíveis. Pushes truncados usam os commits do webhook; PRs mantêm as referências de branch, título e descrição. Pipelines aproveitam o commit alvo do payload da API quando a consulta detalhada é negada, mantendo o filtro de autoria; consultas negadas de histórico ou PRs não interrompem as demais. Se não houver acesso ao repositório ou à execução necessários para processar uma pipeline, pulamos esse span e seguimos para o próximo. Se a consulta da pipeline anterior for negada, pulamos o histórico inteiro, sem ampliar o intervalo para todo o repositório. Os filtros de autoria, responsável e assinatura continuam obrigatórios quando configurados. Outros erros das APIs retornam `500`, com detalhes sanitizados nos logs do CloudWatch. O processamento é síncrono: eventos grandes ou APIs lentas podem exceder o tempo de espera do Bitbucket. Há limites de paginação e timeout por chamada para evitar percorrer históricos indefinidamente.

A mesma atualização é deduplicada dentro de uma requisição. Esta versão não possui armazenamento persistente de entregas: reentregas do Bitbucket e falhas depois de publicações parciais podem repetir comentários. Garantir deduplicação entre invocações exigiria persistência adicional.

Depois de modificar `workspace.config.json` ou `.env`, execute o deploy novamente. O script não registra o webhook remotamente; a criação dele é feita nas configurações do Bitbucket.

## Referências

- [Payloads dos webhooks Bitbucket](https://support.atlassian.com/bitbucket-cloud/docs/event-payloads/)
- [Validação da assinatura Bitbucket](https://support.atlassian.com/bitbucket-cloud/docs/manage-webhooks/)
- [API de pipelines Bitbucket](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pipelines/)
- [Consulta de repositórios pelo UUID](https://developer.atlassian.com/cloud/bitbucket/rest/intro/#uri-uuid)
- [Updates no Monday](https://developer.monday.com/api-reference/reference/updates)
- [IDs de itens no Monday](https://developer.monday.com/api-reference/reference/item-id)
- [Permissões da Function URL](https://docs.aws.amazon.com/lambda/latest/dg/urls-auth.html)
- [Código inline de Lambda no CloudFormation](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-properties-lambda-function-code.html)
