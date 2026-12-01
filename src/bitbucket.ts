import { config, requiredConfig } from './config';
import { requestJson } from './http';
import type {
  Commit,
  Pipeline,
  PullRequest,
  PushChange,
  Repository,
} from './types';

const root = 'https://api.bitbucket.org/2.0';
const part = encodeURIComponent;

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

export async function repository(uuid: string): Promise<Repository> {
  // O UUID identifica o repositório; {} dispensa um workspace fixo na API.
  return get(`/repositories/${part('{}')}/${part(uuid)}`);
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
): Promise<Pipeline> {
  return get(`${repositoryPath(repository)}/pipelines/${part(uuid)}`);
}

export function commit(repository: Repository, hash: string): Promise<Commit> {
  return get(`${repositoryPath(repository)}/commit/${part(hash)}`);
}

export async function pullRequestsForCommit(
  repository: Repository,
  hash: string,
): Promise<PullRequest[]> {
  return list(
    `${repositoryPath(repository)}/commit/${part(hash)}/pullrequests`,
  );
}

export async function prCommits(
  repository: Repository,
  pr: PullRequest,
): Promise<Commit[]> {
  return list(`${repositoryPath(repository)}/pullrequests/${pr.id}/commits`);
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
  return list(`${repositoryPath(repository)}/commits?${query}`);
}

async function list<T>(path: string): Promise<T[]> {
  const values: T[] = [];
  let url: string | undefined = `${root}${path}`;
  for (let page = 0; url && page < 20; page++) {
    if (!url.startsWith(`${root}/`)) {
      throw new Error('Paginação Bitbucket fora da API permitida');
    }
    const result: { values: T[]; next?: string } = await requestJson(url, {
      headers: headers(),
    });
    values.push(...result.values);
    url = result.next;
  }
  if (url) {
    throw new Error('Limite de paginação Bitbucket excedido');
  }
  return values;
}
