import type {
  LambdaFunctionURLEvent,
  APIGatewayProxyStructuredResultV2,
} from 'aws-lambda';
import { requiredEnv } from './config';
import { supportedEvents, updatesFor } from './events';
import * as monday from './monday';
import { validSignature } from './security';
import type { Payload } from './types';

export async function handler(
  event: LambdaFunctionURLEvent,
): Promise<APIGatewayProxyStructuredResultV2> {
  const response = (
    statusCode: number,
    message: string,
  ): APIGatewayProxyStructuredResultV2 => ({
    statusCode,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message }),
  });

  if (event.requestContext.http.method !== 'POST') {
    return response(405, 'Use POST');
  }

  const headers = Object.fromEntries(
    Object.entries(event.headers).map(([key, value]) => [
      key.toLowerCase(),
      value,
    ]),
  );

  try {
    const raw = Buffer.from(
      event.body ?? '',
      event.isBase64Encoded ? 'base64' : 'utf8',
    );

    if (
      !validSignature(
        raw,
        headers['x-hub-signature'],
        requiredEnv('BITBUCKET_WEBHOOK_SECRET'),
      )
    ) {
      return response(401, 'Assinatura inválida');
    }

    const eventKey = headers['x-event-key'];

    if (!eventKey) {
      return response(400, 'X-Event-Key ausente');
    }
    if (!supportedEvents.has(eventKey)) {
      return response(200, 'Evento ignorado');
    }

    let payload: Payload;

    try {
      payload = JSON.parse(raw.toString('utf8'));
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return response(400, 'Body inválido');
      }
    } catch {
      return response(400, 'JSON inválido');
    }

    const updates = await updatesFor(eventKey, payload);
    const tasks = [...new Set(updates.flatMap((update) => update.tasks))];

    if (!tasks.length) {
      console.info(
        JSON.stringify({
          event: eventKey,
          result: 'ignored',
          reason: 'Nenhuma task ou execução completa identificada',
        }),
      );
      return response(200, 'Nenhuma task identificada');
    }

    // Resolver todas as tasks antes de começar a escrever evita falhas parciais de lookup.
    const items = await monday.resolve(tasks);
    let posted = 0;
    const seen = new Set<string>();

    for (const update of updates) {
      for (const task of update.tasks) {
        const item = items.get(task)!;
        const key = `${item}:${update.body}`;
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        await monday.post(item, update.body);
        posted++;
      }
    }

    console.info(
      JSON.stringify({
        event: eventKey,
        result: 'processed',
        tasks: tasks.length,
        updates: posted,
      }),
    );

    return response(200, 'Atualizações publicadas');
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : 'Falha ao processar webhook',
    );
    return response(500, 'Falha ao processar evento');
  }
}
