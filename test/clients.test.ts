import { config } from '../src/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as bitbucket from '../src/bitbucket';
import * as monday from '../src/monday';

config.bitbucketToken = 'fake-bitbucket-token';
config.mondayToken = 'fake-monday-token';
delete config.mondayUserId;
delete config.bitbucketEmail;

test('Bitbucket consulta repositório pelo UUID sem workspace fixo e autentica como Bearer', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(
      url,
      'https://api.bitbucket.org/2.0/repositories/%7B%7D/%7Brepo%7D',
    );
    assert.equal(
      (init.headers as Record<string, string>).Authorization,
      'Bearer fake-bitbucket-token',
    );
    return Response.json({ full_name: 'auren1/wap_smart' });
  });
  assert.equal(
    (await bitbucket.repository('{repo}'))?.full_name,
    'auren1/wap_smart',
  );
});

test('push truncado consulta somente commits incluídos após o alvo anterior e pagina', async (t) => {
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    urls.push(url);
    return urls.length === 1
      ? Response.json({
          values: [{ hash: 'new' }],
          next: 'https://api.bitbucket.org/2.0/repositories/auren1/wap_smart/commits?page=2',
        })
      : Response.json({ values: [{ hash: 'second' }] });
  });
  const commits = await bitbucket.pushCommits(
    { full_name: 'auren1/wap_smart' },
    {
      truncated: true,
      new: { name: 'master', target: { hash: 'new' } },
      old: { target: { hash: 'old' } },
    },
  );
  assert.match(urls[0]!, /include=new&exclude=old/);
  assert.deepEqual(
    commits.map((commit) => commit.hash),
    ['new', 'second'],
  );
});

test('paginação externa não recebe token do Bitbucket', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return Response.json({
      values: [],
      next: 'https://example.org/steal-token',
    });
  });
  await assert.rejects(
    bitbucket.prCommits({ full_name: 'auren1/wap_smart' }, { id: 1 }),
    /fora da API/,
  );
  assert.equal(calls, 1);
});

test('API token pessoal usa email/Basic e credenciais não entram na URL', async (t) => {
  config.bitbucketEmail = 'example@example.org';
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.doesNotMatch(url, /example@|fake-bitbucket/);
    const expected = Buffer.from(
      'example@example.org:fake-bitbucket-token',
    ).toString('base64');
    assert.equal(
      (init.headers as Record<string, string>).Authorization,
      `Basic ${expected}`,
    );
    return Response.json({ hash: 'abc' });
  });
  try {
    await bitbucket.commit({ full_name: 'auren1/wap_smart' }, 'abc');
  } finally {
    delete config.bitbucketEmail;
  }
});

test('Monday usa variáveis GraphQL para publicar HTML e falha em erros HTTP ou GraphQL', async (t) => {
  const body = '<p>PR "RBAC"</p>';
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://api.monday.com/v2');
    assert.equal(
      (init.headers as Record<string, string>).Authorization,
      'fake-monday-token',
    );
    const request = JSON.parse(init.body as string);
    assert.deepEqual(request.variables, { itemId: '13644319466', body });
    assert.doesNotMatch(request.query, /13644319466|RBAC/);
    return Response.json({ data: { create_update: { id: '1' } } });
  });
  await monday.post('13644319466', body);
  t.mock.restoreAll();
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ errors: [{ message: 'secret information' }] }),
  );
  await assert.rejects(monday.post('1', body), /erro GraphQL/);
  t.mock.restoreAll();
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('secret information', { status: 429 }),
  );
  await assert.rejects(monday.post('1', body), /HTTP 429/);
});

const smartBoard = {
  id: '100',
  state: 'active',
  columns: [{ settings: { customKeySettings: { prefix: 'SMART' } } }],
};

test('Monday descobre boards em várias páginas, filtra prefixos e pagina os itens', async (t) => {
  const calls: Record<string, unknown>[] = [];
  t.mock.method(
    globalThis,
    'fetch',
    async (_url: string, init: RequestInit) => {
      const request = JSON.parse(init.body as string);
      const { variables } = request;
      calls.push(variables);
      if (variables.page === 1) {
        assert.match(request.query, /state: all/);
        assert.match(
          request.query,
          /hierarchy_types: \[classic, multi_level\]/,
        );
        return Response.json({
          data: {
            boards: [
              smartBoard,
              ...Array.from({ length: 99 }, (_, index) => ({
                id: `unrelated-${index}`,
                state: 'active',
                columns: [],
              })),
            ],
          },
        });
      }
      if (variables.page === 2) {
        return Response.json({
          data: {
            boards: [
              {
                ...smartBoard,
                id: '200',
                state: 'archived',
                columns: [
                  { settings: { customKeySettings: { prefix: 'other-' } } },
                ],
              },
              { ...smartBoard, id: 'deleted', state: 'deleted' },
              {
                ...smartBoard,
                id: 'other-prefix',
                columns: [
                  { settings: { customKeySettings: { prefix: 'UNRELATED' } } },
                ],
              },
            ],
          },
        });
      }
      if (variables.boardId?.[0] === '100') {
        return Response.json({
          data: { boards: [{ items_page: { cursor: 'next-100', items: [] } }] },
        });
      }
      if (variables.cursor === 'next-100') {
        return Response.json({
          data: {
            next_items_page: {
              cursor: null,
              items: [{ id: '500', column_values: [{ text: 'smart-49' }] }],
            },
          },
        });
      }
      assert.deepEqual(variables, { boardId: ['200'] });
      return Response.json({
        data: {
          boards: [
            {
              items_page: {
                cursor: null,
                items: [{ id: '600', column_values: [{ text: 'OTHER-54' }] }],
              },
            },
          ],
        },
      });
    },
  );
  assert.deepEqual(
    Object.fromEntries(await monday.resolve(['SMART-49', 'OTHER-54'])),
    { 'SMART-49': '500', 'OTHER-54': '600' },
  );
  assert.deepEqual(calls, [
    { page: 1 },
    { page: 2 },
    { boardId: ['100'] },
    { cursor: 'next-100' },
    { boardId: ['200'] },
  ]);
});

test('Monday não infere custom key a partir do ID numérico', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    async (_url: string, init: RequestInit) => {
      const { variables } = JSON.parse(init.body as string);
      if (variables.page) {
        return Response.json({ data: { boards: [smartBoard] } });
      }
      return Response.json({
        data: {
          boards: [
            {
              items_page: {
                cursor: null,
                items: [
                  {
                    id: '13644319466',
                    column_values: [{ text: '13644319466' }],
                  },
                ],
              },
            },
          ],
        },
      });
    },
  );
  await assert.rejects(
    monday.resolve(['SMART-49']),
    /Identificadores não encontrados/,
  );
});

test('Monday rejeita o mesmo identificador em itens de boards diferentes', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    async (_url: string, init: RequestInit) => {
      const { variables } = JSON.parse(init.body as string);
      if (variables.page) {
        return Response.json({
          data: { boards: [smartBoard, { ...smartBoard, id: '200' }] },
        });
      }
      return Response.json({
        data: {
          boards: [
            {
              items_page: {
                cursor: null,
                items: [
                  {
                    id: variables.boardId[0],
                    column_values: [{ text: 'SMART-49' }],
                  },
                ],
              },
            },
          ],
        },
      });
    },
  );
  await assert.rejects(
    monday.resolve(['SMART-49']),
    /Identificador duplicado nos boards/,
  );
});

test('Monday trata perda de acesso a um board descoberto antes de qualquer publicação', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    async (_url: string, init: RequestInit) => {
      const { variables } = JSON.parse(init.body as string);
      return Response.json({
        data: { boards: variables.page ? [smartBoard] : [] },
      });
    },
  );
  await assert.rejects(monday.resolve(['SMART-49']), /sem acesso: 100/);
});

test('Monday retorna task não encontrada quando não há boards com o prefixo', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ data: { boards: [] } }),
  );
  await assert.rejects(
    monday.resolve(['SMART-49']),
    /Identificadores não encontrados/,
  );
  assert.equal(fetchMock.mock.callCount(), 1);
});

test('Monday filtra alocação direta em qualquer coluna de pessoas, sem confundir equipe com usuário', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    async (_url: string, init: RequestInit) => {
      const request = JSON.parse(init.body as string);
      if (request.variables.page)
        return Response.json({ data: { boards: [smartBoard] } });
      assert.match(request.query, /PeopleValue/);
      assert.match(request.query, /persons_and_teams/);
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
                      { text: 'SMART-1' },
                      {
                        text: 'Outro dev',
                        persons_and_teams: [{ id: '20', kind: 'person' }],
                      },
                      {
                        text: 'Lucas',
                        persons_and_teams: [{ id: 10, kind: 'person' }],
                      },
                    ],
                  },
                  {
                    id: 'shared',
                    column_values: [
                      { text: 'SMART-2' },
                      {
                        text: 'Lucas e outro dev',
                        persons_and_teams: [
                          { id: '20', kind: 'person' },
                          { id: '10', kind: 'person' },
                        ],
                      },
                    ],
                  },
                  {
                    id: 'other',
                    column_values: [
                      { text: 'SMART-3' },
                      {
                        text: 'Outro dev',
                        persons_and_teams: [{ id: '20', kind: 'person' }],
                      },
                    ],
                  },
                  {
                    id: 'team',
                    column_values: [
                      { text: 'SMART-4' },
                      {
                        text: 'Equipe',
                        persons_and_teams: [{ id: '10', kind: 'team' }],
                      },
                    ],
                  },
                  {
                    id: 'unassigned',
                    column_values: [
                      { text: 'SMART-5' },
                      { text: null, persons_and_teams: [] },
                    ],
                  },
                  {
                    id: 'no-people-column',
                    column_values: [{ text: 'SMART-6' }],
                  },
                ],
              },
            },
          ],
        },
      });
    },
  );
  assert.deepEqual(
    Object.fromEntries(
      await monday.resolve(
        ['SMART-1', 'SMART-2', 'SMART-3', 'SMART-4', 'SMART-5', 'SMART-6'],
        '10',
      ),
    ),
    { 'SMART-1': 'mine', 'SMART-2': 'shared' },
  );
});

test('Monday verifica alocação também nas páginas seguintes', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    async (_url: string, init: RequestInit) => {
      const request = JSON.parse(init.body as string);
      if (request.variables.page)
        return Response.json({ data: { boards: [smartBoard] } });
      if (request.variables.boardId)
        return Response.json({
          data: { boards: [{ items_page: { cursor: 'next', items: [] } }] },
        });
      assert.match(request.query, /persons_and_teams/);
      return Response.json({
        data: {
          next_items_page: {
            cursor: null,
            items: [
              {
                id: 'mine',
                column_values: [
                  { text: 'SMART-1' },
                  {
                    text: 'Lucas',
                    persons_and_teams: [{ id: '10', kind: 'person' }],
                  },
                ],
              },
            ],
          },
        },
      });
    },
  );
  assert.deepEqual(
    Object.fromEntries(await monday.resolve(['SMART-1'], '10')),
    { 'SMART-1': 'mine' },
  );
});

test('pipeline pagina execuções e usa o último sucesso anterior da mesma branch e seletor', async (t) => {
  const current = {
    uuid: 'current',
    build_number: 42,
    created_on: '2026-12-01T12:00:00Z',
    target: {
      type: 'pipeline_ref_target',
      ref_type: 'branch',
      ref_name: 'master',
      selector: { type: 'custom', pattern: 'deploy-prod' },
      commit: { hash: 'new' },
    },
  };
  const successful = {
    ...current,
    uuid: 'previous',
    build_number: 35,
    completed_on: '2026-12-01T11:00:00Z',
    state: { name: 'COMPLETED', result: { name: 'SUCCESSFUL' } },
    target: { ...current.target, commit: { hash: 'old' } },
  };
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    urls.push(url);
    if (url.includes('/commits?')) {
      assert.match(url, /include=new&exclude=old$/);
      return Response.json({ values: [{ hash: 'new', message: 'SMART-1' }] });
    }
    if (url.includes('page=2'))
      return Response.json({
        values: [successful],
        next: 'https://example.org/unused',
      });
    const query = new URL(url).searchParams;
    assert.equal(query.get('target.ref_name'), 'master');
    assert.equal(query.get('sort'), '-created_on');
    return Response.json({
      values: [
        { ...successful, build_number: 43 },
        {
          ...successful,
          build_number: 41,
          completed_on: '2026-12-01T13:00:00Z',
        },
        {
          ...successful,
          build_number: 40,
          target: { ...successful.target, ref_name: 'release' },
        },
        {
          ...successful,
          build_number: 39,
          target: {
            ...successful.target,
            selector: { type: 'custom', pattern: 'tests' },
          },
        },
        {
          ...successful,
          build_number: 38,
          state: { name: 'COMPLETED', result: { name: 'FAILED' } },
        },
      ],
      next: 'https://api.bitbucket.org/2.0/repositories/auren1/wap_smart/pipelines?page=2',
    });
  });
  assert.deepEqual(
    await bitbucket.pipelineCommits({ full_name: 'auren1/wap_smart' }, current),
    [{ hash: 'new', message: 'SMART-1' }],
  );
  assert.equal(urls.length, 3);
});

test('primeira pipeline busca histórico paginado até o alvo e falha ao exceder o limite', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('/pipelines?')) return Response.json({ values: [] });
    calls++;
    assert.equal(new URL(url).searchParams.get('include'), 'new');
    assert.equal(new URL(url).searchParams.get('exclude'), null);
    return Response.json({ values: [], next: url });
  });
  await assert.rejects(
    bitbucket.pipelineCommits(
      { full_name: 'auren1/wap_smart' },
      {
        uuid: 'current',
        build_number: 1,
        target: { commit: { hash: 'new' } },
      },
    ),
    /Limite de paginação/,
  );
  assert.equal(calls, 20);
});

test('falhas de autenticação são opcionais, mas outros erros HTTP continuam sendo propagados', async (t) => {
  const warnings = t.mock.method(console, 'warn', () => {});
  let status = 401;
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(null, { status }),
  );
  assert.deepEqual(
    await bitbucket.prCommits({ full_name: 'auren1/wap_smart' }, { id: 1 }),
    [],
  );
  assert.equal(warnings.mock.callCount(), 1);
  for (status of [404, 429, 500]) {
    await assert.rejects(
      bitbucket.prCommits({ full_name: 'auren1/wap_smart' }, { id: 1 }),
      new RegExp(`HTTP ${status}`),
    );
  }
  assert.equal(warnings.mock.callCount(), 1);
});
