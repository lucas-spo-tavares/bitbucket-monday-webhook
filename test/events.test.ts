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
process.env.BITBUCKET_TOKEN = 'fake-bitbucket-token';
delete process.env.BITBUCKET_EMAIL;

beforeEach(() => {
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
  const previous = process.env.BITBUCKET_TOKEN;
  delete process.env.BITBUCKET_TOKEN;
  t.after(() => {
    process.env.BITBUCKET_TOKEN = previous;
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

test('prioriza a branch sem chamadas adicionais mesmo quando há token', async () => {
  const fetchMock = mock.method(globalThis, 'fetch', async () => {
    throw new Error('Não deveria consultar Bitbucket');
  });
  const updates = await updatesFor('repo:push', {
    repository,
    push: {
      changes: [
        {
          truncated: true,
          new: { type: 'branch', name: 'smart-49-rbac' },
          commits: [{ hash: 'abc', message: 'fix' }],
        },
      ],
    },
  });
  assert.deepEqual(updates[0]?.tasks, ['SMART-49']);
  const pullRequest = await updatesFor('pullrequest:created', {
    repository,
    pullrequest: pr,
  });
  assert.deepEqual(pullRequest[0]?.tasks, ['SMART-49']);
  assert.equal(fetchMock.mock.callCount(), 0);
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
  const previous = process.env.BITBUCKET_TOKEN;
  process.env.BITBUCKET_TOKEN = '   ';
  t.after(() => {
    process.env.BITBUCKET_TOKEN = previous;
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

test('branch criada publica link e prioriza a task no nome da branch', async () => {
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
  assert.deepEqual(updates[0]?.tasks, ['SMART-49']);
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
  assert.match(updates[0]!.body, /&lt;script&gt;/);
});

test('PR aberto, rejeitado e mergeado usam a task da branch sem consultar commits', async () => {
  for (const [event, label] of [
    ['pullrequest:created', 'PR aberto'],
    ['pullrequest:rejected', 'PR fechado sem merge'],
    ['pullrequest:fulfilled', 'PR mergeado'],
  ]) {
    const updates = await updatesFor(event!, { repository, pullrequest: pr });
    assert.deepEqual(updates[0]?.tasks, ['SMART-49']);
    assert.ok(updates[0]!.body.includes(label!));
    assert.match(updates[0]!.body, /master/);
    assert.match(updates[0]!.body, /pull-requests\/12/);
    assert.match(updates[0]!.body, /&lt;admin&gt;/);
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

test('falha na pipeline publica somente seu link, mesmo quando span diz COMPLETE', async () => {
  pipelineValue.state!.result!.name = 'FAILED';
  const updates = await updatesFor('pipeline:span_created', pipelinePayload);
  assert.equal(
    updates[0]?.body,
    '<a href="https://bitbucket.org/auren1/wap_smart/pipelines/results/42">https://bitbucket.org/auren1/wap_smart/pipelines/results/42</a>',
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
  assert.equal(urls.length, 4);
});
