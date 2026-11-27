# Bitbucket → Monday

Lambda em TypeScript, exposta por uma Function URL pública. Recebe webhooks do Bitbucket Cloud e publica atualizações nas tasks do Monday. A infraestrutura é gerenciada pelo CloudFormation, sem API Gateway, Terraform ou Serverless Framework.

## Configuração

Requer Node.js 22+, npm e AWS CLI v2 atualizado e autenticado. O deploy precisa de permissões para gerenciar stacks CloudFormation e seus recursos: Lambda, IAM e CloudWatch Logs, incluindo `iam:PassRole`.

Preencha o `.env` local, já criado e ignorado pelo Git:

```dotenv
AWS_PROFILE=seu-perfil
AWS_REGION=sa-east-1
LAMBDA_FUNCTION_NAME=bitbucket-monday-webhook
BITBUCKET_TOKEN=
MONDAY_TOKEN=
BITBUCKET_WEBHOOK_SECRET=
BITBUCKET_EMAIL=
```

- `AWS_PROFILE`: perfil selecionado pelo AWS CLI a partir do `.env`, exportado pelo `source`. Para SSO, execute `aws sso login --profile seu-perfil` antes do deploy. Não é enviado à Lambda.
- `AWS_REGION` e `LAMBDA_FUNCTION_NAME`: região e nome da Lambda. A stack usa o mesmo nome da função. `AWS_REGION` já é fornecido pelo runtime AWS e não é reenviado como variável da função.
- `BITBUCKET_TOKEN`: **opcional**. Sem ele, branches, pushes e PRs usam os dados do webhook, priorizando o identificador no nome da branch. Com token, podemos completar commits truncados quando a branch não tem identificador, buscar commits de PRs sem referência à task e consultar pipelines. Precisa de leitura de repositório, PRs e pipelines. Para API token pessoal, preencha também `BITBUCKET_EMAIL`; nesse caso usamos Basic com email/token.
- `MONDAY_TOKEN`: token com acesso de leitura/escrita às atualizações dos itens envolvidos.
- `BITBUCKET_WEBHOOK_SECRET`: secret compartilhado com o webhook do Bitbucket, diferente dos tokens de API. Pode gerar com `openssl rand -hex 32` e copiar o resultado para os dois lugares.
- `.env.example` contém apenas o modelo e pode ser versionado.

O `workspace.config.json` é local e ignorado pelo Git. Em um novo clone, copie o modelo e substitua os valores de exemplo pelos seus:

```sh
cp workspace.config.example.json workspace.config.json
```

O `workspace.config.json` contém somente as regras da integração:

- `taskPrefixes`: inicialmente `["SMART"]`. Reconhece `smart-49-rbac`, `feature/SMART-49` e referências em mensagens, sem diferenciar caixa. Várias tasks no mesmo evento recebem a atualização.
- `environments`: `development → development`, `release → release`, `master → production`. A comparação ignora caixa e exige correspondência exata. Para uma pipeline chamada `deploy-dev`, por exemplo, adicione `"deploy-dev": "development"`.

## Executar verificações e fazer deploy

```sh
npm ci
npm run format
npm run check
npm run build
npm run deploy
```

O template `cloudformation.yaml` define a Lambda Node.js 22 (handler `index.handler`, timeout de 60 segundos), a role com permissão apenas para seus logs, o grupo de logs com retenção de 30 dias, a Function URL pública e as duas permissões de invocação necessárias. CloudFormation resolve as dependências e cria ou atualiza a stack com o mesmo comando de deploy.

`npm run deploy` executa `scripts/deploy.sh`: carrega o `.env` com `source`, compila e incorpora o bundle em `dist/cloudformation.yaml`, depois executa `aws cloudformation deploy`. O código é incluído na propriedade `Code.ZipFile`; o CloudFormation cria o ZIP, dispensando um bucket S3 para esse bundle pequeno. O template gerado precisa ficar abaixo do limite de 51.200 bytes para envio direto. Os arquivos gerados ficam em `dist/`, ignorado pelo Git. O JSON de regras da integração é incorporado ao bundle.

O `.env` deve usar sintaxe válida de Bash; use aspas simples para preservar caracteres especiais nos valores. O trecho Node embutido prepara o template e os parâmetros JSON. Os tokens são enviados por um arquivo temporário com permissão `0600`, removido ao fim, e os parâmetros sensíveis possuem `NoEcho`. Os valores não entram no template gerado, no bundle ou nos argumentos dos processos. A Lambda recebe `BITBUCKET_TOKEN`, `MONDAY_TOKEN`, `BITBUCKET_WEBHOOK_SECRET` e `BITBUCKET_EMAIL`. Erros da AWS CLI são exibidos diretamente e interrompem o script.

Se já existir uma Lambda com o mesmo nome criada fora da stack, será necessário importá-la para o CloudFormation ou escolher outro `LAMBDA_FUNCTION_NAME`; o deploy não apaga recursos preexistentes.

O deploy imprime a URL. Em cada repositório Bitbucket desejado, configure um webhook com essa URL e o mesmo `BITBUCKET_WEBHOOK_SECRET`. Aceitamos qualquer repositório conectado ao webhook, inclusive de outros workspaces; o token deve ter acesso aos repositórios envolvidos. O repositório é obtido do payload ou consultado pelo UUID nos eventos de pipeline, sem configuração fixa de workspace/repositório. Selecione:

| Evento                          | Header `X-Event-Key`    | Atualização no Monday                                               |
| ------------------------------- | ----------------------- | ------------------------------------------------------------------- |
| Push                            | `repo:push`             | Branch criada e seu link, ou commits com mensagem, branch e link    |
| PR criado                       | `pullrequest:created`   | PR aberto, título, link, origem e destino                           |
| PR rejeitado                    | `pullrequest:rejected`  | PR fechado sem merge e link                                         |
| PR mergeado                     | `pullrequest:fulfilled` | Merge com link, origem e destino, incluindo `master` e `release`    |
| Pipeline / OpenTelemetry traces | `pipeline:span_created` | Sucesso e ambiente configurado; em erro/interrupção, somente o link |

Uma branch nova prioriza o identificador de seu nome e, se não houver, usa as mensagens dos commits recebidos. PRs priorizam a branch de origem, depois título/descrição; só consultam commits se não houver referência no payload e existir token. Pushes usam os commits recebidos; quando não há identificador na branch, os commits truncados podem ser completados pela API se existir token, respeitando o intervalo entre o alvo antigo e o novo. Sem token, usamos apenas os commits entregues. Exclusão de branches é ignorada.

O webhook de pipeline tem formato OpenTelemetry. **Sem `BITBUCKET_TOKEN`, eventos de pipeline são ignorados**, com motivo registrado nos logs. Com token, processamos apenas `bbc.pipeline_run`, ignorando spans de steps, containers e logs. Consultamos a execução pela API para obter seu resultado real: `COMPLETE` no trace não significa que o deploy teve sucesso. Reconhecemos o ambiente pelo seletor da pipeline e, quando ele está vazio, pela branch/tag. Um seletor desconhecido não herda o ambiente da branch. Sem ambiente reconhecido, informamos apenas o sucesso e o link. O mapeamento pressupõe que as pipelines configuradas como ambientes realmente fazem o deploy.

Para encontrar tasks na execução, consultamos seu commit alvo, os PRs associados e os commits desses PRs. Não mantemos um histórico de deploys: tasks presentes apenas em commits anteriores e sem associação ao commit alvo não serão identificadas automaticamente.

## Remover a infraestrutura

```sh
npm run undeploy
```

O comando carrega o `.env` e exclui a stack definida por `LAMBDA_FUNCTION_NAME` na região `AWS_REGION`, usando o mesmo perfil AWS do deploy. Aguarda a conclusão da exclusão e interrompe com erro se a AWS CLI falhar.

A exclusão remove todos os recursos do template: Lambda, Function URL, permissões de invocação, role IAM e grupo de logs do CloudWatch, incluindo seus logs. O webhook configurado no Bitbucket deve ser removido manualmente.

## Segurança e limites

Validamos HMAC-SHA256 do body original com `X-Hub-Signature`, usando comparação em tempo constante, antes de interpretar o JSON ou acessar APIs. Suporta o body em Base64 da Function URL. Assinatura ausente/inválida retorna `401`, JSON inválido retorna `400`, métodos diferentes de POST retornam `405` e eventos desconhecidos retornam `200` sem processamento.

A localização de tasks descobre todos os boards acessíveis pelo token, incluindo clássicos e multinível, ativos e arquivados, e ignora boards excluídos. Usa o prefixo configurado nas colunas nativas de ID para selecionar os boards relevantes antes de consultar seus itens, com paginação independente por board. Compara o texto exato do identificador, ignorando caixa. No board verificado, a API retorna a chave personalizada `SMART-49` no campo `text`, permitindo localizar o ID interno do item automaticamente. Não é necessário configurar IDs de boards, nem manter mapa manual ou calcular IDs pelo sufixo. Tasks ausentes, identificadores presentes em itens diferentes ou falhas ao consultar os boards retornam erro antes de qualquer publicação.

Erros das APIs retornam `500`, com detalhes sanitizados nos logs do CloudWatch. O processamento é síncrono: eventos grandes ou APIs lentas podem exceder o tempo de espera do Bitbucket. Há limites de paginação e timeout por chamada para evitar percorrer históricos indefinidamente.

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
