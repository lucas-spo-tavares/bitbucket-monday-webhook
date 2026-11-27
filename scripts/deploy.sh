#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

set -a
source .env
set +a

npm run build

parameters_file=$(mktemp)
trap 'rm -f "$parameters_file"' EXIT
node --input-type=module > "$parameters_file" <<'NODE'
import { readFileSync, writeFileSync } from 'node:fs';
import { parse, stringify } from 'yaml';
const template = parse(readFileSync('cloudformation.yaml', 'utf8'));
template.Resources.WebhookFunction.Properties.Code.ZipFile = readFileSync('dist/index.cjs', 'utf8');
writeFileSync('dist/cloudformation.yaml', stringify(template));
const parameters = {
  FunctionName: process.env.LAMBDA_FUNCTION_NAME,
  MondayToken: process.env.MONDAY_TOKEN ?? '',
  BitbucketWebhookSecret: process.env.BITBUCKET_WEBHOOK_SECRET ?? '',
  BitbucketToken: process.env.BITBUCKET_TOKEN ?? '',
  BitbucketEmail: process.env.BITBUCKET_EMAIL ?? '',
};
console.log(JSON.stringify(Object.entries(parameters).map(([ParameterKey, ParameterValue]) => ({ ParameterKey, ParameterValue }))));
NODE

aws cloudformation deploy \
  --region "$AWS_REGION" \
  --stack-name "$LAMBDA_FUNCTION_NAME" \
  --template-file dist/cloudformation.yaml \
  --parameter-overrides "file://$parameters_file" \
  --capabilities CAPABILITY_IAM \
  --no-fail-on-empty-changeset \
  --no-cli-pager

aws cloudformation describe-stacks \
  --region "$AWS_REGION" \
  --stack-name "$LAMBDA_FUNCTION_NAME" \
  --query 'Stacks[0].Outputs[?OutputKey==`WebhookUrl`].OutputValue | [0]' \
  --output text \
  --no-cli-pager
