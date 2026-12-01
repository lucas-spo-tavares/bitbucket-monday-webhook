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
const serialized = stringify(template, { lineWidth: 0 });
const templateBytes = Buffer.byteLength(serialized, 'utf8');
if (templateBytes > 51_200) {
  throw new Error(`Template gerado tem ${templateBytes} bytes; o limite do deploy direto é 51200 bytes. Reduza o bundle ou configure o envio do template por S3.`);
}
writeFileSync('dist/cloudformation.yaml', serialized);
const parameters = {
  FunctionName: process.env.LAMBDA_FUNCTION_NAME,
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
