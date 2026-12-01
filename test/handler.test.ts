import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import type { LambdaFunctionURLEvent } from 'aws-lambda';
import { handler } from '../src/handler';
import { config } from '../src/config';

const originalRepositories = config.repositories;
beforeEach(() => {
  delete config.bitbucketUserUuid;
  delete config.mondayUserId;
  config.repositories = {
    wap_smart: { secret: 'test-secret' },
    outro_repo: { secret: 'other-secret', taskPrefixes: ['OUTRO'] },
  };
});
afterEach(() => {
  config.repositories = originalRepositories;
});
config.mondayToken = 'fake-monday-token';
const discoveryResponse = {
  data: {
    boards: [
      {
        id: '18437363583',
        state: 'active',
        columns: [{ settings: { customKeySettings: { prefix: 'SMART' } } }],
      },
    ],
  },
};
const boardResponse = {
  data: {
    boards: [
      {
        items_page: {
          cursor: null,
          items: [{ id: '13644319466', column_values: [{ text: 'SMART-49' }] }],
        },
      },
    ],
  },
};
const payload = {
  repository: { full_name: 'auren1/wap_smart' },
  push: {
    changes: [
      { created: true, new: { type: 'branch', name: 'smart-49-ação' } },
    ],
  },
};
function event(
  body = JSON.stringify(payload),
  base64 = false,
  secret = 'test-secret',
): LambdaFunctionURLEvent {
  return {
    requestContext: { http: { method: 'POST' } },
    body: base64 ? Buffer.from(body).toString('base64') : body,
    isBase64Encoded: base64,
    headers: {
      'X-Event-Key': 'repo:push',
      'X-Hub-Signature': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
    },
  } as unknown as LambdaFunctionURLEvent;
}
test('valida body base64, busca a task no board e publica no ID retornado pela API', async (t) => {
  const fetchMock = t.mock.method(
    globalThis,
    'fetch',
    async (url: string, init: RequestInit) => {
      assert.equal(url, 'https://api.monday.com/v2');
      const request = JSON.parse(init.body as string);
      if (request.variables.page) {
        return Response.json(discoveryResponse);
      }
      if (!request.query.includes('create_update')) {
        assert.deepEqual(request.variables.boardId, ['18437363583']);
        return Response.json(boardResponse);
      }
      assert.equal(request.variables.itemId, '13644319466');
      assert.match(request.variables.body, /Branch criada/);
      return Response.json({ data: { create_update: { id: '1' } } });
    },
  );
  const result = await handler(event(undefined, true));
  assert.equal(result.statusCode, 200);
  assert.equal(fetchMock.mock.callCount(), 3);
});

test('assinatura inválida impede consultas e escrita', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Chamada inesperada');
  });
  const request = event();
  request.headers['X-Hub-Signature'] = 'sha256=bad';
  assert.equal((await handler(request)).statusCode, 401);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('JSON inválido, método incorreto, header ausente e eventos desconhecidos', async () => {
  assert.equal((await handler(event('{'))).statusCode, 400);
  const get = event();
  get.requestContext.http.method = 'GET';
  assert.equal((await handler(get)).statusCode, 405);
  const missing = event();
  delete missing.headers['X-Event-Key'];
  assert.equal((await handler(missing)).statusCode, 400);
  const ignored = event();
  ignored.headers['X-Event-Key'] = 'repo:unknown';
  assert.equal((await handler(ignored)).statusCode, 200);
});

test('task não encontrada no board retorna erro antes de publicar qualquer atualização', async (t) => {
  const fetchMock = t.mock.method(
    globalThis,
    'fetch',
    async (_url: string, init: RequestInit) => {
      assert.doesNotMatch(
        JSON.parse(init.body as string).query,
        /create_update/,
      );
      return Response.json(
        JSON.parse(init.body as string).variables.page
          ? discoveryResponse
          : boardResponse,
      );
    },
  );
  const unmapped = {
    ...payload,
    push: {
      changes: [
        { created: true, new: { type: 'branch', name: 'smart-999999-rbac' } },
      ],
    },
  };
  assert.equal(
    (await handler(event(JSON.stringify(unmapped)))).statusCode,
    500,
  );
  assert.equal(fetchMock.mock.callCount(), 2);
});

test('deduplica a mesma atualização dentro de uma entrega e propaga falhas externas', async (t) => {
  const duplicate = {
    ...payload,
    push: { changes: [payload.push.changes[0], payload.push.changes[0]] },
  };
  const fetchMock = t.mock.method(
    globalThis,
    'fetch',
    async (_url: string, init: RequestInit) => {
      return Response.json(
        JSON.parse(init.body as string).query.includes('create_update')
          ? { data: { create_update: { id: '1' } } }
          : JSON.parse(init.body as string).variables.page
            ? discoveryResponse
            : boardResponse,
      );
    },
  );
  assert.equal(
    (await handler(event(JSON.stringify(duplicate)))).statusCode,
    200,
  );
  assert.equal(fetchMock.mock.callCount(), 3);
  fetchMock.mock.mockImplementation(async () => {
    throw new Error('API unavailable');
  });
  assert.equal((await handler(event())).statusCode, 500);
});

test('rejeita repositório desconhecido, secret de outro repo e secret vazio sem acessar APIs', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Chamada inesperada');
  });
  for (const name of [
    'desconhecido',
    'outro_repo',
    '__proto__',
    'constructor',
  ]) {
    const body = JSON.stringify({
      ...payload,
      repository: { full_name: `auren1/${name}` },
    });
    assert.equal((await handler(event(body))).statusCode, 401);
  }
  config.repositories.wap_smart!.secret = ' ';
  assert.equal((await handler(event())).statusCode, 401);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('cada repo usa seu secret e prefixos, sem alterar os padrões globais', async (t) => {
  const fetchMock = t.mock.method(
    globalThis,
    'fetch',
    async (_url: string, init: RequestInit) => {
      const request = JSON.parse(init.body as string);
      if (request.variables.page) {
        return Response.json({
          data: {
            boards: [
              {
                id: '2',
                state: 'active',
                columns: [
                  { settings: { customKeySettings: { prefix: 'OUTRO' } } },
                ],
              },
            ],
          },
        });
      }
      if (!request.query.includes('create_update')) {
        return Response.json({
          data: {
            boards: [
              {
                items_page: {
                  cursor: null,
                  items: [{ id: '3', column_values: [{ text: 'OUTRO-7' }] }],
                },
              },
            ],
          },
        });
      }
      assert.equal(request.variables.itemId, '3');
      return Response.json({ data: { create_update: { id: '4' } } });
    },
  );
  const body = JSON.stringify({
    repository: { full_name: 'auren1/outro_repo' },
    push: {
      changes: [
        { created: true, new: { type: 'branch', name: 'outro-7-smart-49' } },
      ],
    },
  });
  assert.equal(
    (await handler(event(body, false, 'other-secret'))).statusCode,
    200,
  );
  assert.equal(fetchMock.mock.callCount(), 3);
  assert.deepEqual(config.taskPrefixes, ['SMART']);
});

test('pipeline sem nome valida assinatura antes da API e confere secret após resolver UUID', async (t) => {
  const previous = config.bitbucketToken;
  config.bitbucketToken = 'fake-bitbucket-token';
  t.after(() => {
    if (previous === undefined) delete config.bitbucketToken;
    else config.bitbucketToken = previous;
  });
  const body = JSON.stringify({
    resourceSpans: [
      {
        scopeSpans: [
          {
            spans: [
              {
                name: 'bbc.pipeline_run',
                attributes: [
                  {
                    key: 'pipeline.repository.uuid',
                    value: { stringValue: '{repo}' },
                  },
                  { key: 'pipeline.uuid', value: { stringValue: '{pipe}' } },
                ],
              },
            ],
          },
        ],
      },
    ],
  });
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/repositories/%7B%7D/%7Brepo%7D'))
      return Response.json({ full_name: 'auren1/outro_repo' });
    assert.ok(url.includes('/repositories/auren1/outro_repo/pipelines/'));
    return Response.json({
      uuid: '{pipe}',
      build_number: 1,
      state: { name: 'COMPLETED', result: { name: 'SUCCESSFUL' } },
    });
  });
  const request = event(body, true, 'unknown-secret');
  request.headers['X-Event-Key'] = 'pipeline:span_created';
  assert.equal((await handler(request)).statusCode, 401);
  assert.equal(fetchMock.mock.callCount(), 0);
  const wrongRepo = event(body);
  wrongRepo.headers['X-Event-Key'] = 'pipeline:span_created';
  assert.equal((await handler(wrongRepo)).statusCode, 401);
  assert.equal(fetchMock.mock.callCount(), 1);
  const correct = event(body, true, 'other-secret');
  correct.headers['X-Event-Key'] = 'pipeline:span_created';
  assert.equal((await handler(correct)).statusCode, 200);
  assert.equal(fetchMock.mock.callCount(), 3);
});

test('publica somente nas tasks atribuídas e ignora entrega sem nenhuma task autorizada', async (t) => {
  config.mondayUserId = '10';
  let assigned = true;
  let posted = 0;
  t.mock.method(
    globalThis,
    'fetch',
    async (_url: string, init: RequestInit) => {
      const request = JSON.parse(init.body as string);
      if (request.variables.page) return Response.json(discoveryResponse);
      if (request.query.includes('create_update')) {
        posted++;
        assert.equal(request.variables.itemId, 'mine');
        return Response.json({ data: { create_update: { id: '1' } } });
      }
      return Response.json({
        data: {
          boards: [
            {
              items_page: {
                cursor: null,
                items: [
                  {
                    id: 'mine',
                    column_values: [
                      { text: 'SMART-49' },
                      {
                        text: 'Lucas',
                        persons_and_teams: [
                          { id: assigned ? '10' : '20', kind: 'person' },
                        ],
                      },
                    ],
                  },
                  {
                    id: 'other',
                    column_values: [
                      { text: 'SMART-50' },
                      {
                        text: 'Outro dev',
                        persons_and_teams: [{ id: '20', kind: 'person' }],
                      },
                    ],
                  },
                ],
              },
            },
          ],
        },
      });
    },
  );
  const request = event(
    JSON.stringify({
      ...payload,
      push: {
        changes: [
          { created: true, new: { type: 'branch', name: 'SMART-49-SMART-50' } },
        ],
      },
    }),
  );
  assert.equal((await handler(request)).statusCode, 200);
  assert.equal(posted, 1);
  assigned = false;
  const ignored = await handler(request);
  assert.equal(ignored.statusCode, 200);
  assert.match(ignored.body!, /Nenhuma task atribuída/);
  assert.equal(posted, 1);
});

test('exige autoria no Bitbucket e alocação no Monday antes de publicar', async (t) => {
  const uuid = '{c598eb1d-fd68-4c6a-8434-117f1732a72e}';
  config.bitbucketUserUuid = uuid;
  config.mondayUserId = '10';
  let assigned = false;
  let posted = 0;
  const fetchMock = t.mock.method(
    globalThis,
    'fetch',
    async (_url: string, init: RequestInit) => {
      const request = JSON.parse(init.body as string);
      if (request.variables.page) return Response.json(discoveryResponse);
      if (request.query.includes('create_update')) {
        posted++;
        return Response.json({ data: { create_update: { id: '1' } } });
      }
      return Response.json({
        data: {
          boards: [
            {
              items_page: {
                cursor: null,
                items: [
                  {
                    id: 'mine',
                    column_values: [
                      { text: 'SMART-49' },
                      {
                        text: 'responsável',
                        persons_and_teams: [
                          { id: assigned ? '10' : '20', kind: 'person' },
                        ],
                      },
                    ],
                  },
                ],
              },
            },
          ],
        },
      });
    },
  );
  const wrongAuthor = event(
    JSON.stringify({ ...payload, actor: { uuid: '{other-user}' } }),
  );
  assert.equal((await handler(wrongAuthor)).statusCode, 200);
  assert.equal(fetchMock.mock.callCount(), 0);
  const own = event(JSON.stringify({ ...payload, actor: { uuid } }));
  assert.equal((await handler(own)).statusCode, 200);
  assert.equal(posted, 0);
  assigned = true;
  assert.equal((await handler(own)).statusCode, 200);
  assert.equal(posted, 1);
});

test('tasks descobertas nos commits de PR passam pelos filtros de autoria e responsável', async (t) => {
  const token = config.bitbucketToken;
  config.bitbucketToken = 'fake-bitbucket-token';
  config.bitbucketUserUuid = '{me}';
  config.mondayUserId = '10';
  t.after(() => {
    config.bitbucketToken = token;
  });
  const posted: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith('https://api.bitbucket.org/')) {
      assert.match(url, /pullrequests\/12\/commits$/);
      return Response.json({
        values: [
          { message: 'SMART-50 SMART-52', author: { user: { uuid: '{me}' } } },
          { message: 'SMART-51', author: { user: { uuid: '{other}' } } },
        ],
      });
    }
    const request = JSON.parse(init.body as string);
    if (request.variables.page) return Response.json(discoveryResponse);
    if (request.query.includes('create_update')) {
      posted.push(request.variables.itemId);
      return Response.json({ data: { create_update: { id: '1' } } });
    }
    return Response.json({
      data: {
        boards: [
          {
            items_page: {
              cursor: null,
              items: [
                {
                  id: 'branch-task',
                  column_values: [
                    { text: 'SMART-49' },
                    { persons_and_teams: [{ id: '20', kind: 'person' }] },
                  ],
                },
                {
                  id: 'commit-task',
                  column_values: [
                    { text: 'SMART-50' },
                    { persons_and_teams: [{ id: '10', kind: 'person' }] },
                  ],
                },
                {
                  id: 'unassigned-task',
                  column_values: [{ text: 'SMART-52' }],
                },
              ],
            },
          },
        ],
      },
    });
  });
  const request = event(
    JSON.stringify({
      repository: payload.repository,
      actor: { uuid: '{me}' },
      pullrequest: { id: 12, source: { branch: { name: 'SMART-49' } } },
    }),
  );
  request.headers['X-Event-Key'] = 'pullrequest:created';
  assert.equal((await handler(request)).statusCode, 200);
  assert.deepEqual(posted, ['commit-task']);
});

test('PR com consulta opcional negada retorna sucesso e publica usando o webhook', async (t) => {
  const token = config.bitbucketToken;
  config.bitbucketToken = 'fake-bitbucket-token';
  t.after(() => {
    config.bitbucketToken = token;
  });
  const warning = t.mock.method(console, 'warn', () => {});
  let posted = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith('https://api.bitbucket.org/'))
      return new Response(null, { status: 403 });
    const request = JSON.parse(init.body as string);
    if (request.query.includes('create_update')) {
      posted++;
      return Response.json({ data: { create_update: { id: '1' } } });
    }
    return Response.json(
      request.variables.page ? discoveryResponse : boardResponse,
    );
  });
  const request = event(
    JSON.stringify({
      repository: payload.repository,
      pullrequest: { id: 12, source: { branch: { name: 'SMART-49' } } },
    }),
  );
  request.headers['X-Event-Key'] = 'pullrequest:created';
  assert.equal((await handler(request)).statusCode, 200);
  assert.equal(posted, 1);
  assert.equal(warning.mock.callCount(), 1);
});
