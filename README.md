# Bitbucket → Monday

Lambda em TypeScript, exposta por uma Function URL pública. Recebe webhooks do Bitbucket Cloud e publica atualizações nas tasks do Monday. Sem API Gateway, Terraform, CloudFormation ou Serverless Framework.

## Configuração

Requer Node.js 22+, npm, `zip` e AWS CLI v2 atualizado e autenticado. O deploy precisa de permissões para atualizar o código e a configuração da Lambda e consultar seu estado e sua Function URL.

Preencha o `.env` local, já criado e ignorado pelo Git:

```dotenv
AWS_REGION=sa-east-1
LAMBDA_FUNCTION_NAME=bitbucket-monday-webhook
BITBUCKET_TOKEN=
MONDAY_TOKEN=
BITBUCKET_WEBHOOK_SECRET=
BITBUCKET_EMAIL=
```

- `AWS_REGION` e `LAMBDA_FUNCTION_NAME`: região e nome da Lambda existente, usados pelo deploy. `AWS_REGION` já é fornecido pelo runtime AWS e não é reenviado como variável da função.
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

Crie a Lambda uma vez no console AWS com runtime Node.js 22, handler `index.handler`, timeout de 60 segundos e uma role de execução com permissão de logs. Configure a Function URL pública (`AuthType=NONE`) com as permissões `lambda:InvokeFunctionUrl` e `lambda:InvokeFunction`, restritas à invocação pela URL. Use o nome e a região definidos no `.env`.

`npm run deploy` executa apenas `scripts/deploy.sh`: carrega o `.env` com `source`, compila, zipa `dist/index.cjs`, sobe o código e atualiza as variáveis de ambiente com AWS CLI. O JSON de configuração é incorporado ao bundle. O `.env` deve usar sintaxe válida de Bash; use aspas simples para preservar caracteres especiais nos valores. O trecho Node embutido apenas serializa as variáveis já exportadas para JSON. Erros da AWS CLI são exibidos diretamente e interrompem o script.

Os tokens são enviados como variáveis de ambiente da Lambda por um arquivo temporário com permissão `0600`, removido ao fim. Não entram no ZIP ou nos argumentos dos processos. A configuração de variáveis da Lambda é substituída por `BITBUCKET_TOKEN`, `MONDAY_TOKEN`, `BITBUCKET_WEBHOOK_SECRET` e `BITBUCKET_EMAIL`.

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
