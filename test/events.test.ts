import { config } from '../src/config';
import { afterEach, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { updatesFor } from '../src/events';
import type { Payload, Pipeline, PullRequest, Repository } from '../src/types';

const repository: Repository = { full_name: 'auren1/wap_smart' };
const pr: PullRequest = {
  id: 12,
  title: 'RBAC <admin>',
  source: { branch: { name: 'feature/smart-49-rbac' } },
  destination: { branch: { name: 'master' } },
};
let pipelineValue: Pipeline;
config.bitbucketToken = 'fake-bitbucket-token';
delete config.bitbucketEmail;

beforeEach(() => {
  delete config.bitbucketUserUuid;
  pipelineValue = {
    uuid: '{pipe}',
    build_number: 42,
    state: { name: 'COMPLETED', result: { name: 'SUCCESSFUL' } },
    target: { ref_name: 'master', commit: { hash: 'abcdef' } },
  };
  mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/repositories/%7B%7D/%7Brepo%7D')) {
      return Response.json(repository);
    }
    if (url.includes('/pipelines?') || url.includes('/commits?')) {
      return Response.json({ values: [] });
    }
    if (url.includes('/pipelines/')) {
      return Response.json(pipelineValue);
    }
    if (url.endsWith('/commit/abcdef/pullrequests')) {
      return Response.json({ values: [pr] });
    }
    if (url.endsWith('/pullrequests/12/commits')) {
      return Response.json({ values: [{ message: 'fix SMART-50' }] });
    }
    if (url.endsWith('/commit/abcdef')) {
      return Response.json({ hash: 'abcdef', message: 'Merge smart-49' });
    }
    throw new Error(`Chamada inesperada: ${url}`);
  });
});

afterEach(() => mock.restoreAll());

test('sem token processa push truncado e PRs com os dados do webhook, sem consultar Bitbucket', async (t) => {
  const previous = config.bitbucketToken;
  delete config.bitbucketToken;
  t.after(() => {
    config.bitbucketToken = previous;
  });
  const fetchMock = mock.method(globalThis, 'fetch', async () => {
    throw new Error('Não deveria consultar Bitbucket');
  });
  for (const name of ['smart-49-rbac', 'development']) {
    const updates = await updatesFor('repo:push', {
      repository,
      push: {
        changes: [
          {
            truncated: true,
            new: { type: 'branch', name },
            commits: [{ hash: 'abc', message: 'smart-49' }],
          },
        ],
      },
    });
    assert.deepEqual(updates[0]?.tasks, ['SMART-49']);
  }
  for (const event of [
    'pullrequest:created',
    'pullrequest:rejected',
    'pullrequest:fulfilled',
  ]) {
    const updates = await updatesFor(event, { repository, pullrequest: pr });
    assert.deepEqual(updates[0]?.tasks, ['SMART-49']);
  }
  const push = await updatesFor('repo:push', {
    repository,
    push: { changes: [{ new: { type: 'branch', name: 'smart-49-rbac' } }] },
  });
  assert.match(push[0]!.body, /Push na branch/);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('push truncado consulta commits mesmo com task na branch', async () => {
  const urls: string[] = [];
  mock.method(globalThis, 'fetch', async (url: string) => {
    urls.push(url);
    assert.match(url, /include=new&exclude=old/);
    return Response.json({ values: [{ hash: 'new', message: 'SMART-50' }] });
  });
  const updates = await updatesFor('repo:push', {
    repository,
    push: {
      changes: [
        {
          truncated: true,
          old: { target: { hash: 'old' } },
          new: { type: 'branch', name: 'SMART-49', target: { hash: 'new' } },
          commits: [{ hash: 'new', message: 'fix' }],
        },
      ],
    },
  });
  assert.deepEqual(updates[0]?.tasks, ['SMART-49', 'SMART-50']);
  assert.equal(urls.length, 1);
});

test('PR sem referência busca commits apenas com token; pipeline sem token é ignorada', async (t) => {
  const withoutReference = {
    ...pr,
    source: { branch: { name: 'feature/rbac' } },
  };
  const updates = await updatesFor('pullrequest:created', {
    repository,
    pullrequest: withoutReference,
  });
  assert.deepEqual(updates[0]?.tasks, ['SMART-50']);
  const previous = config.bitbucketToken;
  config.bitbucketToken = '   ';
  t.after(() => {
    config.bitbucketToken = previous;
  });
  const fetchMock = mock.method(globalThis, 'fetch', async () => {
    throw new Error('Não deveria consultar Bitbucket');
  });
  assert.deepEqual(
    await updatesFor('pullrequest:created', {
      repository,
      pullrequest: withoutReference,
    }),
    [],
  );
  assert.deepEqual(
    await updatesFor('pipeline:span_created', pipelinePayload),
    [],
  );
  assert.equal(fetchMock.mock.callCount(), 0);
});

const pipelinePayload: Payload = {
  resourceSpans: [
    {
      scopeSpans: [
        {
          spans: [
            { name: 'bbc.step', attributes: [] },
            {
              name: 'bbc.pipeline_run',
              attributes: [
                {
                  key: 'pipeline.repository.uuid',
                  value: { stringValue: '{repo}' },
                },
                { key: 'pipeline.uuid', value: { stringValue: '{pipe}' } },
                {
                  key: 'pipeline.state.result.name',
                  value: { stringValue: 'COMPLETE' },
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

test('branch criada reúne tasks do nome e das mensagens dos commits', async () => {
  const updates = await updatesFor('repo:push', {
    repository,
    push: {
      changes: [
        {
          created: true,
          new: { type: 'branch', name: 'feature/smart-49-rbac' },
          commits: [{ message: 'SMART-50' }],
        },
      ],
    },
  });
  assert.deepEqual(updates[0]?.tasks, ['SMART-49', 'SMART-50']);
  assert.match(updates[0]!.body, /Branch criada/);
  assert.match(
    updates[0]!.body,
    /https:\/\/bitbucket.org\/auren1\/wap_smart\/src\/feature%2Fsmart-49-rbac/,
  );
});

test('push associa cada commit às suas próprias tasks e escapa HTML', async () => {
  const updates = await updatesFor('repo:push', {
    repository,
    push: {
      changes: [
        {
          new: { type: 'branch', name: 'development' },
          commits: [
            { hash: 'aaaa', message: 'smart-49 <script>alert(1)</script>' },
            { hash: 'bbbb', message: 'SMART-50' },
            { hash: 'cccc', message: 'sem task' },
          ],
        },
      ],
    },
  });
  assert.equal(updates.length, 2);
  assert.deepEqual(updates[0]?.tasks, ['SMART-49']);
  assert.deepEqual(updates[1]?.tasks, ['SMART-50']);
  assert.doesNotMatch(updates[0]!.body, /<script>/);
  assert.match(updates[0]!.body, /&lt;script>/);
});

test('PR aberto, rejeitado e mergeado reúnem tasks da branch e dos commits', async () => {
  for (const [event, label] of [
    ['pullrequest:created', 'PR aberto'],
    ['pullrequest:rejected', 'PR fechado sem merge'],
    ['pullrequest:fulfilled', 'PR mergeado'],
  ]) {
    const updates = await updatesFor(event!, { repository, pullrequest: pr });
    assert.deepEqual(updates[0]?.tasks, ['SMART-49', 'SMART-50']);
    assert.ok(updates[0]!.body.includes(label!));
    assert.match(updates[0]!.body, /master/);
    assert.match(updates[0]!.body, /pull-requests\/12/);
    assert.match(updates[0]!.body, /&lt;admin>/);
  }
});

test('pipeline concluída mapeia development, release e master, ignorando caixa', async () => {
  for (const [name, label] of [
    ['DEVELOPMENT', 'development'],
    ['Release', 'release'],
    ['MASTER', 'produção'],
  ]) {
    pipelineValue.target!.selector = { pattern: name };
    const updates = await updatesFor('pipeline:span_created', pipelinePayload);
    assert.equal(updates.length, 1);
    assert.deepEqual(updates[0]?.tasks, ['SMART-49', 'SMART-50']);
    assert.ok(updates[0]!.body.includes(`ambiente ${label}`));
  }
});

test('falha na pipeline publica mensagem e link, mesmo quando span diz COMPLETE', async () => {
  pipelineValue.state!.result!.name = 'FAILED';
  const updates = await updatesFor('pipeline:span_created', pipelinePayload);
  assert.equal(
    updates[0]?.body,
    '<p>Pipeline finalizada sem sucesso.</p><p><a href="https://bitbucket.org/auren1/wap_smart/pipelines/results/42">Pipeline #42</a></p>',
  );
});

test('pipeline de nome desconhecido não afirma deploy e não herda ambiente da branch', async () => {
  pipelineValue.target!.selector = { pattern: 'test-only' };
  const updates = await updatesFor('pipeline:span_created', pipelinePayload);
  assert.match(updates[0]!.body, /sucesso/);
  assert.doesNotMatch(updates[0]!.body, /entrou no ambiente/);
});

test('ignora spans de steps; execução não concluída falha', async () => {
  assert.deepEqual(
    await updatesFor('pipeline:span_created', {
      resourceSpans: [{ scopeSpans: [{ spans: [{ name: 'bbc.step' }] }] }],
    }),
    [],
  );
  pipelineValue.state!.name = 'IN_PROGRESS';
  await assert.rejects(
    updatesFor('pipeline:span_created', pipelinePayload),
    /não concluída/,
  );
});

test('aceita branches, PRs e pipelines de diferentes repositórios e workspaces', async () => {
  for (const full_name of ['auren1/outro-repo', 'outro-workspace/outro-repo']) {
    const repo = { full_name };
    const branch = await updatesFor('repo:push', {
      repository: repo,
      push: {
        changes: [
          {
            created: true,
            new: { type: 'branch', name: 'smart-49-rbac' },
          },
        ],
      },
    });
    assert.deepEqual(branch[0]?.tasks, ['SMART-49']);
    assert.ok(
      branch[0]!.body.includes(`https://bitbucket.org/${full_name}/src/`),
    );
    const pullRequest = await updatesFor('pullrequest:created', {
      repository: repo,
      pullrequest: pr,
    });
    assert.ok(
      pullRequest[0]!.body.includes(
        `https://bitbucket.org/${full_name}/pull-requests/12`,
      ),
    );
    const pipeline = await updatesFor('pipeline:span_created', {
      ...pipelinePayload,
      repository: repo,
    });
    assert.ok(
      pipeline[0]!.body.includes(
        `https://bitbucket.org/${full_name}/pipelines/results/42`,
      ),
    );
  }
});

test('pipeline sem repository no payload resolve UUID de qualquer workspace', async () => {
  const urls: string[] = [];
  mock.method(globalThis, 'fetch', async (url: string) => {
    urls.push(url);
    if (url.endsWith('/repositories/%7B%7D/%7Brepo%7D')) {
      return Response.json({ full_name: 'outro-workspace/outro-repo' });
    }
    assert.ok(
      url.startsWith(
        'https://api.bitbucket.org/2.0/repositories/outro-workspace/outro-repo/',
      ),
    );
    if (url.includes('/pipelines?') || url.includes('/commits?')) {
      return Response.json({ values: [] });
    }
    if (url.includes('/pipelines/')) {
      return Response.json(pipelineValue);
    }
    if (url.endsWith('/commit/abcdef/pullrequests')) {
      return Response.json({ values: [] });
    }
    if (url.endsWith('/commit/abcdef')) {
      return Response.json({ message: 'SMART-49' });
    }
    throw new Error(`Chamada inesperada: ${url}`);
  });
  const updates = await updatesFor('pipeline:span_created', pipelinePayload);
  assert.deepEqual(updates[0]?.tasks, ['SMART-49']);
  assert.match(
    updates[0]!.body,
    /outro-workspace\/outro-repo\/pipelines\/results\/42/,
  );
  assert.equal(urls.length, 6);
});

test('overrides de prefixos valem para branches, commits, PRs e pipelines', async () => {
  const cfg = { taskPrefixes: ['OUTRO'], environments: { main: 'production' } };
  const branch = await updatesFor(
    'repo:push',
    {
      repository,
      push: {
        changes: [
          { created: true, new: { type: 'branch', name: 'OUTRO-7-SMART-49' } },
        ],
      },
    },
    cfg,
  );
  assert.deepEqual(branch[0]?.tasks, ['OUTRO-7']);
  const commit = await updatesFor(
    'repo:push',
    {
      repository,
      push: {
        changes: [
          {
            new: { name: 'main' },
            commits: [{ hash: 'abc', message: 'OUTRO-8 SMART-49' }],
          },
        ],
      },
    },
    cfg,
  );
  assert.deepEqual(commit[0]?.tasks, ['OUTRO-8']);
  const pullRequest = await updatesFor(
    'pullrequest:created',
    {
      repository,
      pullrequest: { ...pr, source: { branch: { name: 'OUTRO-9-SMART-49' } } },
    },
    cfg,
  );
  assert.deepEqual(pullRequest[0]?.tasks, ['OUTRO-9']);
  pipelineValue.target = {
    ref_name: 'main',
    commit: { message: 'OUTRO-10 SMART-49' },
  };
  const pipeline = await updatesFor(
    'pipeline:span_created',
    pipelinePayload,
    cfg,
  );
  assert.deepEqual(pipeline[0]?.tasks, ['OUTRO-10']);
  assert.match(pipeline[0]!.body, /ambiente produção/);
  pipelineValue.target.ref_name = 'master';
  const master = await updatesFor(
    'pipeline:span_created',
    pipelinePayload,
    cfg,
  );
  assert.doesNotMatch(master[0]!.body, /entrou no ambiente/);
});

const ownUuid = '{c598eb1d-fd68-4c6a-8434-117f1732a72e}';
const ownAuthor = { user: { uuid: ownUuid } };
const otherAuthor = { user: { uuid: '{other-user}' } };

test('push misto usa autoria de cada commit, independentemente de quem fez o push', async () => {
  config.bitbucketUserUuid = ownUuid;
  for (const actor of [
    { uuid: ownUuid },
    { uuid: '{other-user}' },
    undefined,
  ]) {
    const updates = await updatesFor('repo:push', {
      repository,
      actor,
      push: {
        changes: [
          {
            new: { name: 'development' },
            commits: [
              { hash: 'mine', message: 'SMART-1', author: ownAuthor },
              { hash: 'other', message: 'SMART-2', author: otherAuthor },
              { hash: 'unknown', message: 'SMART-3' },
            ],
          },
        ],
      },
    });
    assert.deepEqual(
      updates.map((update) => update.tasks),
      [['SMART-1']],
    );
    assert.doesNotMatch(updates[0]!.body, /SMART-2|SMART-3/);
  }
  const onlyOthers = await updatesFor('repo:push', {
    repository,
    actor: { uuid: ownUuid },
    push: {
      changes: [
        {
          new: { name: 'SMART-49' },
          commits: [{ hash: 'other', message: 'SMART-2', author: otherAuthor }],
        },
      ],
    },
  });
  assert.deepEqual(onlyOthers, []);
});

test('criação de branch, push sem commits e ações de PR exigem o actor configurado', async () => {
  config.bitbucketUserUuid = ownUuid;
  for (const actor of [
    { uuid: ownUuid },
    { uuid: '{other-user}' },
    undefined,
  ]) {
    for (const created of [true, false]) {
      const updates = await updatesFor('repo:push', {
        repository,
        actor,
        push: {
          changes: [{ created, new: { type: 'branch', name: 'SMART-49' } }],
        },
      });
      assert.equal(updates.length, actor?.uuid === ownUuid ? 1 : 0);
    }
    for (const event of [
      'pullrequest:created',
      'pullrequest:rejected',
      'pullrequest:fulfilled',
    ]) {
      const updates = await updatesFor(event, {
        repository,
        actor,
        pullrequest: pr,
      });
      assert.equal(updates.length, actor?.uuid === ownUuid ? 1 : 0);
    }
  }
});

test('PR sem referência usa somente commits próprios no fallback', async () => {
  config.bitbucketUserUuid = ownUuid;
  mock.method(globalThis, 'fetch', async () =>
    Response.json({
      values: [
        { hash: 'mine', message: 'SMART-1', author: ownAuthor },
        { hash: 'other', message: 'SMART-2', author: otherAuthor },
      ],
    }),
  );
  const updates = await updatesFor('pullrequest:created', {
    repository,
    actor: { uuid: ownUuid },
    pullrequest: {
      id: 1,
      source: { branch: { name: 'feature/no-reference' } },
    },
  });
  assert.deepEqual(updates[0]?.tasks, ['SMART-1']);
});

test('pipeline com commit alvo de outro dev identifica somente contribuições próprias dos PRs', async () => {
  config.bitbucketUserUuid = ownUuid;
  mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/repositories/%7B%7D/%7Brepo%7D'))
      return Response.json(repository);
    if (url.includes('/pipelines?') || url.includes('/commits?'))
      return Response.json({ values: [] });
    if (url.includes('/pipelines/')) return Response.json(pipelineValue);
    if (url.endsWith('/commit/abcdef'))
      return Response.json({
        hash: 'abcdef',
        message: 'SMART-80',
        author: otherAuthor,
      });
    if (url.endsWith('/commit/abcdef/pullrequests'))
      return Response.json({
        values: [
          { id: 12, title: 'SMART-81', author: { uuid: ownUuid } },
          { id: 13, title: 'SMART-82', author: { uuid: '{other-user}' } },
        ],
      });
    if (url.endsWith('/pullrequests/12/commits'))
      return Response.json({
        values: [
          { message: 'SMART-1', author: ownAuthor },
          { message: 'SMART-2', author: otherAuthor },
        ],
      });
    if (url.endsWith('/pullrequests/13/commits'))
      return Response.json({
        values: [
          { message: 'SMART-3', author: otherAuthor },
          { message: 'SMART-4' },
        ],
      });
    throw new Error(`Chamada inesperada: ${url}`);
  });
  pipelineValue.target!.ref_name = 'SMART-83';
  const updates = await updatesFor('pipeline:span_created', pipelinePayload);
  assert.deepEqual(updates[0]?.tasks, ['SMART-81', 'SMART-1']);
});

test('pipeline sem contribuição própria ou sem autoria é ignorada, mesmo se disparada por mim', async () => {
  config.bitbucketUserUuid = ownUuid;
  mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/repositories/%7B%7D/%7Brepo%7D'))
      return Response.json(repository);
    if (url.includes('/pipelines?') || url.includes('/commits?'))
      return Response.json({ values: [] });
    if (url.includes('/pipelines/')) return Response.json(pipelineValue);
    if (url.endsWith('/commit/abcdef'))
      return Response.json({ message: 'SMART-49', author: otherAuthor });
    if (url.endsWith('/commit/abcdef/pullrequests'))
      return Response.json({ values: [] });
    throw new Error(`Chamada inesperada: ${url}`);
  });
  assert.deepEqual(
    await updatesFor('pipeline:span_created', {
      ...pipelinePayload,
      actor: { uuid: ownUuid },
    }),
    [],
  );
  pipelineValue.target = {
    ref_name: 'SMART-49',
    commit: { message: 'SMART-50' },
  };
  assert.deepEqual(
    await updatesFor('pipeline:span_created', pipelinePayload),
    [],
  );
  pipelineValue.target.commit!.author = ownAuthor;
  const updates = await updatesFor('pipeline:span_created', pipelinePayload);
  assert.deepEqual(updates[0]?.tasks, ['SMART-49', 'SMART-50']);
});

test('PR combina branch, título, descrição e apenas commits próprios, sem duplicar tasks', async () => {
  config.bitbucketUserUuid = ownUuid;
  mock.method(globalThis, 'fetch', async () =>
    Response.json({
      values: [
        { message: 'SMART-4 SMART-1', author: ownAuthor },
        { message: 'SMART-5', author: otherAuthor },
        { message: 'SMART-6' },
      ],
    }),
  );
  const updates = await updatesFor('pullrequest:created', {
    repository,
    actor: { uuid: ownUuid },
    pullrequest: {
      ...pr,
      title: 'SMART-2',
      description: 'SMART-3',
      source: { branch: { name: 'SMART-1' } },
    },
  });
  assert.deepEqual(updates[0]?.tasks, [
    'SMART-1',
    'SMART-2',
    'SMART-3',
    'SMART-4',
  ]);
});

test('branch criada completa commits truncados e filtra autoria mesmo com task no nome', async () => {
  config.bitbucketUserUuid = ownUuid;
  mock.method(globalThis, 'fetch', async (url: string) => {
    assert.match(url, /commits\?include=new$/);
    return Response.json({
      values: [
        { message: 'SMART-2', author: ownAuthor },
        { message: 'SMART-3', author: otherAuthor },
        { message: 'SMART-4' },
      ],
    });
  });
  const updates = await updatesFor('repo:push', {
    repository,
    actor: { uuid: ownUuid },
    push: {
      changes: [
        {
          created: true,
          truncated: true,
          new: { type: 'branch', name: 'SMART-1', target: { hash: 'new' } },
        },
      ],
    },
  });
  assert.deepEqual(updates[0]?.tasks, ['SMART-1', 'SMART-2']);
});

test('pipeline inclui commits anteriores ao alvo sem PR e respeita autoria', async () => {
  config.bitbucketUserUuid = ownUuid;
  mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/repositories/%7B%7D/%7Brepo%7D'))
      return Response.json(repository);
    if (url.includes('/pipelines/')) return Response.json(pipelineValue);
    if (url.includes('/pipelines?')) return Response.json({ values: [] });
    if (url.endsWith('/commit/abcdef/pullrequests'))
      return Response.json({ values: [] });
    if (url.endsWith('/commit/abcdef'))
      return Response.json({ message: 'SMART-80', author: otherAuthor });
    assert.match(url, /commits\?include=abcdef$/);
    return Response.json({
      values: [
        { message: 'SMART-1 SMART-1', author: ownAuthor },
        { message: 'SMART-2', author: otherAuthor },
        { message: 'SMART-3' },
      ],
    });
  });
  const updates = await updatesFor('pipeline:span_created', pipelinePayload);
  assert.deepEqual(updates[0]?.tasks, ['SMART-1']);
});

test('push sem permissão usa commits do payload e continua a próxima alteração', async () => {
  const warnings = mock.method(console, 'warn', () => {});
  mock.method(
    globalThis,
    'fetch',
    async () => new Response('sensitive response', { status: 403 }),
  );
  const updates = await updatesFor('repo:push', {
    repository,
    push: {
      changes: [
        {
          truncated: true,
          new: { name: 'SMART-1', target: { hash: 'a' } },
          commits: [{ hash: 'a', message: 'SMART-2' }],
        },
        {
          new: { name: 'development' },
          commits: [{ hash: 'b', message: 'SMART-3' }],
        },
      ],
    },
  });
  assert.deepEqual(
    updates.map((update) => update.tasks),
    [['SMART-1', 'SMART-2'], ['SMART-3']],
  );
  assert.equal(warnings.mock.callCount(), 1);
  assert.match(String(warnings.mock.calls[0]?.arguments[0]), /HTTP 403/);
  assert.doesNotMatch(
    String(warnings.mock.calls[0]?.arguments[0]),
    /sensitive response|fake-bitbucket/,
  );
});

test('PR sem permissão de commits mantém referências do webhook', async () => {
  const warnings = mock.method(console, 'warn', () => {});
  mock.method(
    globalThis,
    'fetch',
    async () => new Response(null, { status: 403 }),
  );
  const updates = await updatesFor('pullrequest:created', {
    repository,
    pullrequest: pr,
  });
  assert.deepEqual(updates[0]?.tasks, ['SMART-49']);
  assert.equal(warnings.mock.callCount(), 1);
});

test('pipeline sem permissão de PR continua com commit alvo e histórico', async () => {
  const warnings = mock.method(console, 'warn', () => {});
  mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('/pipelines/')) return Response.json(pipelineValue);
    if (url.includes('/pipelines?')) return Response.json({ values: [] });
    if (url.includes('/commits?'))
      return Response.json({ values: [{ message: 'SMART-50' }] });
    if (url.endsWith('/commit/abcdef'))
      return Response.json({ message: 'SMART-49' });
    if (url.endsWith('/pullrequests'))
      return new Response(null, { status: 403 });
    throw new Error(`Chamada inesperada: ${url}`);
  });
  const updates = await updatesFor('pipeline:span_created', {
    ...pipelinePayload,
    repository,
  });
  assert.deepEqual(updates[0]?.tasks, ['SMART-49', 'SMART-50']);
  assert.equal(warnings.mock.callCount(), 1);
});

test('pipeline sem acesso ao histórico mantém alvo e PRs sem expandir intervalo', async () => {
  const warnings = mock.method(console, 'warn', () => {});
  mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('/pipelines/')) return Response.json(pipelineValue);
    if (url.includes('/pipelines?')) return new Response(null, { status: 403 });
    if (url.endsWith('/commit/abcdef'))
      return Response.json({ message: 'SMART-49' });
    if (url.endsWith('/pullrequests')) return Response.json({ values: [pr] });
    if (url.endsWith('/pullrequests/12/commits'))
      return Response.json({ values: [{ message: 'SMART-50' }] });
    throw new Error(`Chamada inesperada: ${url}`);
  });
  const updates = await updatesFor('pipeline:span_created', {
    ...pipelinePayload,
    repository,
  });
  assert.deepEqual(updates[0]?.tasks, ['SMART-49', 'SMART-50']);
  assert.equal(warnings.mock.callCount(), 1);
});

test('execução sem acesso é pulada e o próximo span continua', async () => {
  const warnings = mock.method(console, 'warn', () => {});
  mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/pipelines/blocked'))
      return new Response(null, { status: 403 });
    if (url.endsWith('/pipelines/allowed'))
      return Response.json({
        ...pipelineValue,
        target: { ref_name: 'SMART-49', commit: { message: 'SMART-50' } },
      });
    throw new Error(`Chamada inesperada: ${url}`);
  });
  const updates = await updatesFor('pipeline:span_created', {
    repository,
    resourceSpans: [
      {
        scopeSpans: [
          {
            spans: ['blocked', 'allowed'].map((uuid) => ({
              name: 'bbc.pipeline_run',
              attributes: [
                {
                  key: 'pipeline.repository.uuid',
                  value: { stringValue: '{repo}' },
                },
                { key: 'pipeline.uuid', value: { stringValue: uuid } },
              ],
            })),
          },
        ],
      },
    ],
  });
  assert.deepEqual(updates[0]?.tasks, ['SMART-49', 'SMART-50']);
  assert.equal(warnings.mock.callCount(), 1);
});

test('repositório da pipeline sem acesso é ignorado com aviso', async () => {
  const warnings = mock.method(console, 'warn', () => {});
  mock.method(
    globalThis,
    'fetch',
    async () => new Response(null, { status: 403 }),
  );
  assert.deepEqual(
    await updatesFor('pipeline:span_created', pipelinePayload),
    [],
  );
  assert.equal(warnings.mock.callCount(), 1);
});

test('fallback do commit alvo não autoriza autoria desconhecida', async () => {
  config.bitbucketUserUuid = ownUuid;
  mock.method(console, 'warn', () => {});
  mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('/pipelines/')) return Response.json(pipelineValue);
    return new Response(null, { status: 403 });
  });
  pipelineValue.target!.ref_name = 'SMART-49';
  pipelineValue.target!.commit!.message = 'SMART-50';
  assert.deepEqual(
    await updatesFor('pipeline:span_created', {
      ...pipelinePayload,
      repository,
    }),
    [],
  );
  pipelineValue.target!.commit!.author = ownAuthor;
  const updates = await updatesFor('pipeline:span_created', {
    ...pipelinePayload,
    repository,
  });
  assert.deepEqual(updates[0]?.tasks, ['SMART-49', 'SMART-50']);
});

test('commit SMART-63 na branch EPIC-RBAC identifica a task quando a autoria é autorizada', async () => {
  config.bitbucketUserUuid = ownUuid;
  const updates = await updatesFor('repo:push', {
    repository,
    push: {
      changes: [
        {
          new: { type: 'branch', name: 'EPIC-RBAC' },
          commits: [
            {
              hash: 'abc123',
              message: 'SMART-63 tela de requisicoes da api',
              author: ownAuthor,
            },
          ],
        },
      ],
    },
  });
  assert.deepEqual(
    updates.map((update) => update.tasks),
    [['SMART-63']],
  );
  assert.match(updates[0]!.body, /EPIC-RBAC/);
});

test('push ignorado registra motivo específico sem expor mensagem ou identidade do autor', async () => {
  config.bitbucketUserUuid = ownUuid;
  const logs = mock.method(console, 'info', () => {});
  for (const author of [undefined, otherAuthor, ownAuthor]) {
    const updates = await updatesFor('repo:push', {
      repository,
      actor: { uuid: ownUuid },
      push: {
        changes: [
          {
            new: { type: 'branch', name: 'EPIC-RBAC' },
            commits: [
              { hash: 'abc123', message: 'mensagem privada sem task', author },
            ],
          },
        ],
      },
    });
    assert.deepEqual(updates, []);
  }
  const entries = logs.mock.calls.map((call) =>
    JSON.parse(String(call.arguments[0])),
  );
  assert.deepEqual(
    entries.map((entry) => entry.reason),
    [
      'Commit sem author.user.uuid; autoria não autorizada',
      'Autor do commit diferente do usuário configurado',
      'Nenhuma task com os prefixos configurados na branch ou mensagem do commit',
    ],
  );
  for (const entry of entries) {
    assert.equal(entry.branch, 'EPIC-RBAC');
    assert.equal(entry.commit, 'abc123');
    assert.equal(entry.repository, repository.full_name);
  }
  assert.doesNotMatch(
    JSON.stringify(entries),
    /mensagem privada|other-user|c598eb1d/,
  );
});

test('push sem commits nem task na branch registra falta de dados', async () => {
  const logs = mock.method(console, 'info', () => {});
  assert.deepEqual(
    await updatesFor('repo:push', {
      repository,
      push: { changes: [{ new: { type: 'branch', name: 'EPIC-RBAC' } }] },
    }),
    [],
  );
  assert.equal(
    JSON.parse(String(logs.mock.calls[0]?.arguments[0])).reason,
    'Push sem commits disponíveis e sem task na branch',
  );
});
