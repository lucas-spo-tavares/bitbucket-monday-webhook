import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { validSignature } from '../src/security';
import { taskIds } from '../src/tasks';

test('aceita o vetor oficial HMAC-SHA256 do Bitbucket', () => {
  assert.equal(
    validSignature(
      Buffer.from('Hello World!'),
      'sha256=a4771c39fbe90f317c7824e83ddef3caae9cb3d976c214ace1f2937e133263c9',
      "It's a Secret to Everybody",
    ),
    true,
  );
});

test('rejeita assinatura ausente, malformada, algoritmo diferente e body alterado', () => {
  const raw = Buffer.from('{ "message": "ação" }');
  const signature = `sha256=${createHmac('sha256', 'secret').update(raw).digest('hex')}`;
  assert.equal(validSignature(raw, signature, 'secret'), true);
  for (const invalid of [
    undefined,
    '',
    'sha256=00',
    `sha1=${'0'.repeat(64)}`,
    `sha256=${'g'.repeat(64)}`,
    signature,
  ]) {
    assert.equal(
      validSignature(Buffer.from('{"message":"ação"}'), invalid, 'secret'),
      false,
    );
  }
});

test('identifica tasks em branches e commits sem diferenciar caixa nem duplicar', () => {
  assert.deepEqual(
    taskIds([
      'feature/smart-45-rbac',
      'SMART-45 e Smart-49',
      'xSMART-1 SMART-2x SMART-3',
    ]),
    ['SMART-45', 'SMART-49', 'SMART-3'],
  );
  assert.deepEqual(taskIds(['other-1', undefined]), []);
  assert.deepEqual(taskIds(['A.B-12 aXb-13'], ['A.B']), ['A.B-12']);
});
