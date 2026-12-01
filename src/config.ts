import workspace from '../workspace.config.json';

export interface Config {
  taskPrefixes: string[];
  environments: Record<string, string>;
}

export interface RepositoryConfig extends Partial<Config> {
  secret: string;
}

export interface WorkspaceConfig extends Config {
  bitbucketToken?: string;
  bitbucketEmail?: string;
  bitbucketUserUuid?: string;
  mondayToken: string;
  mondayUserId?: string;
  repositories: Record<string, RepositoryConfig>;
}

export const config: WorkspaceConfig = workspace;

export function repositoryConfig(
  name: string,
  workspace: WorkspaceConfig = config,
): (Config & { secret: string }) | undefined {
  if (!Object.hasOwn(workspace.repositories, name)) {
    return undefined;
  }
  const repository = workspace.repositories[name]!;
  if (!repository.secret?.trim()) {
    return undefined;
  }
  return {
    secret: repository.secret,
    taskPrefixes: repository.taskPrefixes ?? workspace.taskPrefixes,
    environments: repository.environments ?? workspace.environments,
  };
}

// full_name contém o slug usado nas URLs; name pode ser apenas o nome de exibição.
export function repositoryName(repository: {
  full_name?: string;
}): string | undefined {
  const parts = repository.full_name?.split('/');
  return parts?.length === 2 && parts[0] && parts[1] ? parts[1] : undefined;
}

export function requiredConfig(name: 'bitbucketToken' | 'mondayToken'): string {
  const value = config[name];
  if (!value?.trim()) {
    throw new Error(`Configuração obrigatória ausente: ${name}`);
  }
  return value;
}

// Match exato, ignorando caixa: um nome desconhecido não implica deploy.
export function environmentFor(
  names: Array<string | undefined>,
  cfg: Config = config,
): string | undefined {
  for (const name of names) {
    if (!name) {
      continue;
    }
    const entry = Object.entries(cfg.environments).find(
      ([key]) => key.toLowerCase() === name.toLowerCase(),
    );
    if (entry) {
      return entry[1];
    }
  }
}
