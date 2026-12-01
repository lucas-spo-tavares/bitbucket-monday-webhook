import { config, requiredConfig } from './config';
import { requestJson } from './http';

async function query<T>(
  query: string,
  variables: Record<string, unknown>,
): Promise<T> {
  const response = await requestJson<{ data?: T; errors?: unknown[] }>(
    'https://api.monday.com/v2',
    {
      method: 'POST',
      headers: {
        Authorization: requiredConfig('mondayToken'),
        'Content-Type': 'application/json',
        'API-Version': '2026-10',
      },
      body: JSON.stringify({ query, variables }),
    },
  );
  if (response.errors?.length || !response.data) {
    throw new Error('Monday retornou erro GraphQL');
  }
  return response.data;
}

async function accessibleBoardIds(tasks: Set<string>): Promise<string[]> {
  const prefixes = new Set([...tasks].map((task) => task.replace(/-\d+$/, '')));
  const ids = new Set<string>();
  const foundPrefixes = new Set<string>();
  for (let page = 1; page <= 20; page++) {
    const result = await query<{
      boards: Array<{
        id: string;
        state: string;
        columns: Array<{
          settings: { customKeySettings?: { prefix?: string } };
        }>;
      }>;
    }>(
      'query ($page: Int!) { boards(limit: 100, page: $page, state: all, hierarchy_types: [classic, multi_level]) { id state columns(types: [item_id]) { settings } } }',
      { page },
    );
    for (const board of result.boards) {
      if (board.state === 'deleted') {
        continue;
      }
      for (const column of board.columns) {
        const prefix = column.settings.customKeySettings?.prefix
          ?.toUpperCase()
          .replace(/-$/, '');
        if (prefix && prefixes.has(prefix)) {
          ids.add(board.id);
          foundPrefixes.add(prefix);
        }
      }
    }
    // O Monday reserva cada prefixo Custom key para um único board na conta.
    if (foundPrefixes.size === prefixes.size || result.boards.length < 100) {
      return [...ids];
    }
  }
  throw new Error('Limite de paginação de boards Monday excedido');
}

export async function resolve(
  tasks: string[],
  userId = config.mondayUserId,
): Promise<Map<string, string>> {
  const matches = new Map<string, string>();
  const assignedItems = new Set<string>();
  const wanted = new Set(tasks.map((task) => task.toUpperCase()));
  if (!wanted.size) {
    return matches;
  }
  const boardIds = await accessibleBoardIds(wanted);
  const fields = userId
    ? 'cursor items { id column_values(types: [item_id, people]) { text ... on PeopleValue { persons_and_teams { id kind } } } }'
    : 'cursor items { id column_values(types: [item_id]) { text } }';
  type Page = {
    cursor: string | null;
    items: Array<{
      id: string;
      column_values: Array<{
        text: string | null;
        persons_and_teams?: Array<{ id: string | number; kind: string }>;
      }>;
    }>;
  };
  for (const boardId of boardIds) {
    const first = await query<{ boards: Array<{ items_page: Page }> }>(
      `query ($boardId: [ID!]!) { boards(ids: $boardId) { items_page(limit: 100) { ${fields} } } }`,
      { boardId: [boardId] },
    );
    let page = first.boards[0]?.items_page;
    if (!page) {
      throw new Error(
        `Board do Monday não encontrado ou sem acesso: ${boardId}`,
      );
    }
    for (let count = 0; count < 20; count++) {
      for (const item of page.items) {
        if (
          item.column_values.some((column) =>
            column.persons_and_teams?.some(
              (person) =>
                person.kind === 'person' && String(person.id) === userId,
            ),
          )
        ) {
          assignedItems.add(item.id);
        }
        for (const column of item.column_values) {
          // Colunas de pessoas têm texto de exibição, não o identificador da task.
          if (column.persons_and_teams) continue;
          const task = column.text?.trim().toUpperCase();
          if (!task || !wanted.has(task)) {
            continue;
          }
          if (matches.has(task) && matches.get(task) !== item.id) {
            throw new Error(`Identificador duplicado nos boards: ${task}`);
          }
          matches.set(task, item.id);
        }
      }
      if (!page.cursor) {
        break;
      }
      if (count === 19) {
        throw new Error('Limite de paginação Monday excedido');
      }
      const next: { next_items_page: Page } = await query(
        `query ($cursor: String!) { next_items_page(limit: 100, cursor: $cursor) { ${fields} } }`,
        { cursor: page.cursor },
      );
      page = next.next_items_page;
    }
  }
  const missing = [...wanted].filter((task) => !matches.has(task));
  if (missing.length) {
    throw new Error(
      `Identificadores não encontrados nas colunas retornadas pela API do Monday: ${missing.join(', ')}`,
    );
  }
  return userId
    ? new Map([...matches].filter(([, itemId]) => assignedItems.has(itemId)))
    : matches;
}

export async function post(itemId: string, body: string): Promise<void> {
  const result = await query<{ create_update: { id: string } | null }>(
    'mutation ($itemId: ID!, $body: String!) { create_update(item_id: $itemId, body: $body) { id } }',
    { itemId, body },
  );
  if (!result.create_update?.id) {
    throw new Error('Monday não confirmou a publicação');
  }
}
