import { config, requiredConfig } from './config';
import { ApiError, requestJson } from './http';
import type {
  Commit,
  Pipeline,
  PullRequest,
  PushChange,
  Repository,
} from './types';

const root = 'https://api.bitbucket.org/2.0';
const part = encodeURIComponent;

async function optionalAccess<T>(
  operation: string,
  request: () => Promise<T>,
  fallback: T,
): Promise<T> {
  try {
    return await request();
  } catch (error) {
    if (
      !(error instanceof ApiError) ||
      error.hostname !== 'api.bitbucket.org' ||
      ![401, 403].includes(error.status)
    ) {
      throw error;
    }
    console.warn(
      `Bitbucket: ${operation} ignorada por falta de acesso (HTTP ${error.status}); continuando com os dados disponíveis`,
    );
    return fallback;
  }
}

export function hasToken(): boolean {
  return Boolean(config.bitbucketToken?.trim());
}

function headers() {
  const token = requiredConfig('bitbucketToken');
  const email = config.bitbucketEmail?.trim();
  return {
    Authorization: email
      ? `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`
      : `Bearer ${token}`,
  };
}

function get<T>(path: string): Promise<T> {
  return requestJson<T>(`${root}${path}`, { headers: headers() });
}

export async function repository(
  uuid: string,
): Promise<Repository | undefined> {
  // O UUID identifica o repositório; {} dispensa um workspace fixo na API.
  return optionalAccess<Repository | undefined>(
    'consulta do repositório',
    () => get(`/repositories/${part('{}')}/${part(uuid)}`),
    undefined,
  );
}

function repositoryPath(repository: Repository): string {
  const parts = repository.full_name?.split('/');
  if (parts?.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error('Repositório inválido');
  }
  return `/repositories/${part(parts[0])}/${part(parts[1])}`;
}

export function pipeline(
  repository: Repository,
  uuid: string,
): Promise<Pipeline | undefined> {
  return optionalAccess<Pipeline | undefined>(
    'consulta da execução',
    () => get(`${repositoryPath(repository)}/pipelines/${part(uuid)}`),
    undefined,
  );
}

export function commit(
  repository: Repository,
  hash: string,
): Promise<Commit | undefined> {
  return optionalAccess<Commit | undefined>(
    'consulta do commit alvo',
    () => get(`${repositoryPath(repository)}/commit/${part(hash)}`),
    undefined,
  );
}

export async function pullRequestsForCommit(
  repository: Repository,
  hash: string,
): Promise<PullRequest[]> {
  return optionalAccess<PullRequest[]>(
    'consulta dos PRs associados',
    () =>
      list(`${repositoryPath(repository)}/commit/${part(hash)}/pullrequests`),
    [],
  );
}

export async function prCommits(
  repository: Repository,
  pr: PullRequest,
): Promise<Commit[]> {
  return optionalAccess<Commit[]>(
    'consulta dos commits do PR',
    () => list(`${repositoryPath(repository)}/pullrequests/${pr.id}/commits`),
    [],
  );
}

export async function pushCommits(
  repository: Repository,
  change: PushChange,
): Promise<Commit[]> {
  if (!change.truncated || !hasToken()) {
    return change.commits ?? [];
  }
  const query = new URLSearchParams();
  if (!change.new?.target?.hash) {
    throw new Error('Push truncado sem commit alvo');
  }
  query.set('include', change.new.target.hash);
  if (change.old?.target?.hash) {
    query.set('exclude', change.old.target.hash);
  }
  return optionalAccess(
    'consulta dos commits do push',
    () => list<Commit>(`${repositoryPath(repository)}/commits?${query}`),
    change.commits ?? [],
  );
}

export async function pipelineCommits(
  repository: Repository,
  current: Pipeline,
): Promise<Commit[]> {
  return optionalAccess(
    'consulta do histórico da pipeline',
    () => collectPipelineCommits(repository, current),
    [],
  );
}

async function collectPipelineCommits(
  repository: Repository,
  current: Pipeline,
): Promise<Commit[]> {
  const target = current.target;
  const hash = target?.commit?.hash;
  if (!hash) return [];
  const query = new URLSearchParams({ sort: '-created_on' });
  if (target.ref_name) query.set('target.ref_name', target.ref_name);
  const identity = (pipeline: Pipeline) => {
    const target = pipeline.target;
    return JSON.stringify([
      target?.type,
      target?.ref_type,
      target?.ref_name,
      target?.selector?.type,
      target?.selector?.pattern,
      target?.selector?.name,
    ]);
  };
  let previousHash: string | undefined;
  for await (const page of pages<Pipeline>(
    `${repositoryPath(repository)}/pipelines?${query}`,
  )) {
    const previous = page
      .filter(
        (pipeline) =>
          pipeline.build_number < current.build_number &&
          pipeline.state?.name === 'COMPLETED' &&
          pipeline.state.result?.name === 'SUCCESSFUL' &&
          pipeline.target?.commit?.hash &&
          identity(pipeline) === identity(current) &&
          (!current.created_on ||
            (pipeline.completed_on &&
              pipeline.completed_on <= current.created_on)),
      )
      .sort((a, b) => b.build_number - a.build_number)[0];
    if (previous) {
      previousHash = previous.target!.commit!.hash;
      break;
    }
  }
  const range = new URLSearchParams({ include: hash });
  if (previousHash) range.set('exclude', previousHash);
  return list(`${repositoryPath(repository)}/commits?${range}`);
}

async function list<T>(path: string): Promise<T[]> {
  const values: T[] = [];
  for await (const page of pages<T>(path)) values.push(...page);
  return values;
}

async function* pages<T>(path: string): AsyncGenerator<T[]> {
  let url: string | undefined = `${root}${path}`;
  for (let page = 0; url && page < 20; page++) {
    if (!url.startsWith(`${root}/`)) {
      throw new Error('Paginação Bitbucket fora da API permitida');
    }
    const result: { values: T[]; next?: string } = await requestJson(url, {
      headers: headers(),
    });
    yield result.values;
    url = result.next;
  }
  if (url) {
    throw new Error('Limite de paginação Bitbucket excedido');
  }
}
