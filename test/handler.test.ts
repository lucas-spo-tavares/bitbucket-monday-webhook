import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import type { LambdaFunctionURLEvent } from 'aws-lambda';
import { handler } from '../src/handler';

process.env.BITBUCKET_WEBHOOK_SECRET = 'test-secret';
process.env.MONDAY_TOKEN = 'fake-monday-token';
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
): LambdaFunctionURLEvent {
  return {
    requestContext: { http: { method: 'POST' } },
    body: base64 ? Buffer.from(body).toString('base64') : body,
    isBase64Encoded: base64,
    headers: {
      'X-Event-Key': 'repo:push',
      'X-Hub-Signature': `sha256=${createHmac('sha256', 'test-secret').update(body).digest('hex')}`,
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

test('assinatura inválida impede parsing, consultas e escrita', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Chamada inesperada');
  });
  const request = event('not json');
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
