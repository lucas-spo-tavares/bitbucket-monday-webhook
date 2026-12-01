import * as bitbucket from './bitbucket';
import { config, environmentFor, type Config } from './config';
import { renderMessage } from './messages';
import { taskIds } from './tasks';
import type {
  Commit,
  Payload,
  PullRequest,
  Repository,
  Span,
  Update,
} from './types';

export const supportedEvents = new Set([
  'repo:push',
  'pullrequest:created',
  'pullrequest:rejected',
  'pullrequest:fulfilled',
  'pipeline:span_created',
]);

function repoUrl(repo: Repository): string {
  if (!repo.full_name) {
    throw new Error('Repositório sem full_name');
  }
  return `https://bitbucket.org/${repo.full_name.split('/').map(encodeURIComponent).join('/')}`;
}

function prTexts(pr: PullRequest): Array<string | undefined> {
  return [pr.source?.branch?.name, pr.title, pr.description];
}

// Sem identidade vinculada à conta, não autorizar por nome/email ou pelo pusher.
function allowedUser(uuid: string | undefined): boolean {
  const configured = config.bitbucketUserUuid;
  if (configured === undefined) return true;
  const normalize = (value: string) =>
    value.trim().replace(/[{}]/g, '').toLowerCase();
  return Boolean(
    uuid && normalize(configured) && normalize(uuid) === normalize(configured),
  );
}

function allowedCommit(commit: Commit | undefined): boolean {
  return allowedUser(commit?.author?.user?.uuid);
}

function attributes(span: Span): Record<string, string> {
  return Object.fromEntries(
    (span.attributes ?? []).map(({ key, value }) => [
      key,
      String(value.stringValue ?? value.intValue ?? ''),
    ]),
  );
}

function ignoredPushChange(
  event: string,
  repository: Repository,
  branch: string,
  reason: string,
  commit?: Commit,
): void {
  console.info(
    JSON.stringify({
      event,
      result: 'ignored_push_change',
      repository: repository.full_name,
      branch,
      reason,
      commit: commit?.hash,
    }),
  );
}

export async function updatesFor(
  event: string,
  payload: Payload,
  configuration: Config | ((repository: Repository) => Config) = config,
): Promise<Update[]> {
  if (event === 'pipeline:span_created') {
    return pipelineUpdates(payload, configuration);
  }
  const repository = payload.repository;
  if (!repository?.full_name) {
    throw new Error('Evento sem repositório');
  }
  const cfg =
    typeof configuration === 'function'
      ? configuration(repository)
      : configuration;
  const tasksFor = (texts: Array<string | undefined>) =>
    taskIds(texts, cfg.taskPrefixes);
  const base = repoUrl(repository);

  if (event === 'repo:push') {
    const updates: Update[] = [];
    for (const change of payload.push?.changes ?? []) {
      if (!change.new || change.closed) {
        continue;
      }
      const branch = change.new;
      const branchTasks = tasksFor([branch.name]);
      const branchUrl =
        branch.links?.html?.href ??
        `${base}/src/${encodeURIComponent(branch.name)}`;
      if (change.created && branch.type === 'branch') {
        if (!allowedUser(payload.actor?.uuid)) {
          ignoredPushChange(
            event,
            repository,
            branch.name,
            'Actor da criação de branch ausente ou diferente do usuário configurado',
          );
          continue;
        }
        const commits = await bitbucket.pushCommits(repository, change);
        const tasks = tasksFor([
          branch.name,
          ...commits.filter(allowedCommit).map((commit) => commit.message),
        ]);
        if (tasks.length) {
          updates.push({
            tasks,
            body: renderMessage({
              type: 'push',
              props: {
                kind: 'branch-created',
                branch: branch.name,
                url: branchUrl,
              },
            }),
          });
        } else {
          ignoredPushChange(
            event,
            repository,
            branch.name,
            'Nenhuma task na branch ou nos commits com autoria autorizada',
          );
        }
        continue;
      }
      const commits = await bitbucket.pushCommits(repository, change);
      if (!commits.length) {
        if (!branchTasks.length) {
          ignoredPushChange(
            event,
            repository,
            branch.name,
            'Push sem commits disponíveis e sem task na branch',
          );
        } else if (!allowedUser(payload.actor?.uuid)) {
          ignoredPushChange(
            event,
            repository,
            branch.name,
            'Actor do push sem commits ausente ou diferente do usuário configurado',
          );
        }
      }
      if (
        !commits.length &&
        branchTasks.length &&
        allowedUser(payload.actor?.uuid)
      ) {
        updates.push({
          tasks: branchTasks,
          body: renderMessage({
            type: 'push',
            props: {
              kind: 'push',
              branch: branch.name,
              url: branchUrl,
            },
          }),
        });
      }
      for (const commit of commits) {
        if (!allowedCommit(commit)) {
          ignoredPushChange(
            event,
            repository,
            branch.name,
            commit.author?.user?.uuid
              ? 'Autor do commit diferente do usuário configurado'
              : 'Commit sem author.user.uuid; autoria não autorizada',
            commit,
          );
          continue;
        }
        const tasks = tasksFor([branch.name, commit.message]);
        if (!tasks.length || !commit.hash) {
          ignoredPushChange(
            event,
            repository,
            branch.name,
            !tasks.length
              ? 'Nenhuma task com os prefixos configurados na branch ou mensagem do commit'
              : 'Commit sem hash',
            commit,
          );
          continue;
        }
        const url =
          commit.links?.html?.href ??
          `${base}/commits/${encodeURIComponent(commit.hash)}`;
        updates.push({
          tasks,
          body: renderMessage({
            type: 'push',
            props: {
              kind: 'commit',
              branch: branch.name,
              url,
              hash: commit.hash,
              message: commit.message ?? '',
            },
          }),
        });
      }
    }
    return updates;
  }

  if (!allowedUser(payload.actor?.uuid)) return [];
  const pr = payload.pullrequest;
  if (!pr) {
    throw new Error('Evento sem pull request');
  }
  const commits = bitbucket.hasToken()
    ? await bitbucket.prCommits(repository, pr)
    : [];
  const tasks = tasksFor([
    ...prTexts(pr),
    ...commits.filter(allowedCommit).map((commit) => commit.message),
  ]);
  if (!tasks.length) {
    return [];
  }
  const url = pr.links?.html?.href ?? `${base}/pull-requests/${pr.id}`;
  const action =
    event === 'pullrequest:created'
      ? 'opened'
      : event === 'pullrequest:rejected'
        ? 'rejected'
        : 'merged';
  return [
    {
      tasks,
      body: renderMessage({
        type: 'pr',
        props: {
          action,
          url,
          id: pr.id,
          title: pr.title ?? '',
          source: pr.source?.branch?.name ?? '?',
          destination: pr.destination?.branch?.name ?? '?',
        },
      }),
    },
  ];
}

async function pipelineUpdates(
  payload: Payload,
  configuration: Config | ((repository: Repository) => Config),
): Promise<Update[]> {
  if (!bitbucket.hasToken()) {
    console.info(
      'Pipeline ignorada: bitbucketToken não configurado para consultar a execução',
    );
    return [];
  }
  const spans = (payload.resourceSpans ?? []).flatMap((resource) =>
    (resource.scopeSpans ?? []).flatMap((scope) => scope.spans ?? []),
  );
  const updates: Update[] = [];
  const seen = new Set<string>();
  for (const span of spans) {
    // Steps/containers/logs podem chegar separadamente; apenas o run conclui a pipeline.
    if (span.name !== 'bbc.pipeline_run') {
      continue;
    }
    const attrs = attributes(span);
    const repositoryUuid = attrs['pipeline.repository.uuid'];
    const pipelineUuid = attrs['pipeline.uuid'];
    if (!repositoryUuid || !pipelineUuid) {
      throw new Error('Span da pipeline sem UUIDs');
    }
    const key = `${repositoryUuid}:${pipelineUuid}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const repository =
      payload.repository ?? (await bitbucket.repository(repositoryUuid));
    if (!repository) continue;
    const cfg =
      typeof configuration === 'function'
        ? configuration(repository)
        : configuration;
    const pipeline = await bitbucket.pipeline(repository, pipelineUuid);
    if (!pipeline) continue;
    // COMPLETE no span não garante sucesso: consultar o resultado real da execução.
    if (pipeline.state?.name !== 'COMPLETED') {
      throw new Error('Pipeline ainda não concluída; reentregar evento');
    }
    const target = pipeline.target;
    const hash = target?.commit?.hash;
    const commit = hash
      ? ((await bitbucket.commit(repository, hash)) ?? target?.commit)
      : target?.commit;
    const history = hash
      ? await bitbucket.pipelineCommits(repository, pipeline)
      : [];
    const prs = hash
      ? await bitbucket.pullRequestsForCommit(repository, hash)
      : [];
    const prContributions = await Promise.all(
      prs.map(async (pr) => {
        const commits = (await bitbucket.prCommits(repository, pr)).filter(
          allowedCommit,
        );
        return [
          // A branch/título do PR só representa contribuição própria quando há commits próprios.
          ...(config.bitbucketUserUuid === undefined ||
          (commits.length && allowedUser(pr.author?.uuid))
            ? prTexts(pr)
            : []),
          ...commits.map((item) => item.message),
        ];
      }),
    );
    const tasks = taskIds(
      [
        ...(allowedCommit(commit)
          ? [
              target?.ref_name,
              attrs['pipeline.target.ref_name'],
              commit?.message,
            ]
          : []),
        ...history.filter(allowedCommit).map((item) => item.message),
        ...prContributions.flat(),
      ],
      cfg.taskPrefixes,
    );
    if (!tasks.length) {
      continue;
    }
    const url =
      pipeline.links?.html?.href ??
      `${repoUrl(repository)}/pipelines/results/${pipeline.build_number}`;
    const result = pipeline.state.result?.name;
    if (!result) {
      throw new Error('Pipeline concluída sem resultado');
    }
    if (result !== 'SUCCESSFUL') {
      updates.push({
        tasks,
        body: renderMessage({
          type: 'pipeline',
          props: {
            url,
            buildNumber: pipeline.build_number,
            result,
          },
        }),
      });
      continue;
    }
    // Um seletor customizado desconhecido não deve herdar o ambiente da branch.
    const selector =
      target?.selector?.pattern ||
      target?.selector?.name ||
      attrs['pipeline.target.selector.name'];
    const environment = environmentFor(
      selector
        ? [selector]
        : [target?.ref_name, attrs['pipeline.target.ref_name']],
      cfg,
    );
    updates.push({
      tasks,
      body: renderMessage({
        type: 'pipeline',
        props: {
          url,
          buildNumber: pipeline.build_number,
          result,
          environment,
        },
      }),
    });
  }
  return updates;
}
