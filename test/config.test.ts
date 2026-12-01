import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  repositoryConfig,
  repositoryName,
  type WorkspaceConfig,
} from '../src/config';

const workspace: WorkspaceConfig = {
  mondayToken: 'fake-token',
  taskPrefixes: ['SMART'],
  environments: { development: 'development', master: 'production' },
  repositories: {
    inherited: { secret: 'a' },
    overridden: {
      secret: 'b',
      taskPrefixes: ['OUTRO'],
      environments: { main: 'production' },
    },
    empty: { secret: 'c', taskPrefixes: [], environments: {} },
    noSecret: { secret: ' ' },
  },
};

test('herda defaults por campo e substitui integralmente overrides, incluindo vazios', () => {
  assert.deepEqual(repositoryConfig('inherited', workspace), {
    secret: 'a',
    taskPrefixes: workspace.taskPrefixes,
    environments: workspace.environments,
  });
  assert.deepEqual(repositoryConfig('overridden', workspace), {
    secret: 'b',
    taskPrefixes: ['OUTRO'],
    environments: { main: 'production' },
  });
  assert.deepEqual(repositoryConfig('empty', workspace), {
    secret: 'c',
    taskPrefixes: [],
    environments: {},
  });
  assert.deepEqual(repositoryConfig('inherited', workspace)?.environments, {
    development: 'development',
    master: 'production',
  });
  for (const name of ['unknown', '__proto__', 'constructor', 'noSecret'])
    assert.equal(repositoryConfig(name, workspace), undefined);
});

test('extrai slug do full_name sem usar nome de exibição', () => {
  assert.equal(
    repositoryName({ full_name: 'workspace/wap_smart' }),
    'wap_smart',
  );
  for (const full_name of [undefined, 'repo', '/repo', 'workspace/', 'a/b/c'])
    assert.equal(repositoryName({ full_name }), undefined);
});
