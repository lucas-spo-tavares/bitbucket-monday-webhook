export interface User {
  uuid?: string;
}

export interface Commit {
  author?: { user?: User };
  hash?: string;
  message?: string;
  links?: { html?: { href: string } };
}

export interface PullRequest {
  author?: User;
  id: number;
  title?: string;
  description?: string;
  source?: { branch?: { name: string } };
  destination?: { branch?: { name: string } };
  links?: { html?: { href: string } };
}

export interface Repository {
  uuid?: string;
  full_name?: string;
  links?: { html?: { href: string } };
}

export interface PushChange {
  created?: boolean;
  closed?: boolean;
  truncated?: boolean;
  old?: { target?: Commit };
  new?: {
    type?: string;
    name: string;
    target?: Commit;
    links?: { html?: { href: string } };
  };
  commits?: Commit[];
}

export interface Pipeline {
  uuid: string;
  build_number: number;
  created_on?: string;
  completed_on?: string;
  target?: {
    type?: string;
    ref_type?: string;
    ref_name?: string;
    selector?: { type?: string; pattern?: string; name?: string };
    commit?: Commit;
  };
  state?: { name?: string; result?: { name?: string } };
  links?: { html?: { href: string } };
}

export interface Span {
  name?: string;
  attributes?: Array<{
    key: string;
    value: { stringValue?: string; intValue?: string | number };
  }>;
}

export interface Payload {
  actor?: User;
  repository?: Repository;
  push?: { changes?: PushChange[] };
  pullrequest?: PullRequest;
  resourceSpans?: Array<{ scopeSpans?: Array<{ spans?: Span[] }> }>;
}

export interface Update {
  tasks: string[];
  body: string;
}
