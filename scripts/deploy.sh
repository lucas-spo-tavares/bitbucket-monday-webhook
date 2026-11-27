#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

set -a
source .env
set +a

npm run build
zip -q -j dist/lambda.zip dist/index.cjs

environment_file=$(mktemp)
trap 'rm -f "$environment_file"' EXIT
node --input-type=module > "$environment_file" <<'NODE'
const names = ['BITBUCKET_TOKEN', 'MONDAY_TOKEN', 'BITBUCKET_WEBHOOK_SECRET', 'BITBUCKET_EMAIL'];
console.log(JSON.stringify({ Variables: Object.fromEntries(names.map(name => [name, process.env[name] ?? ''])) }));
NODE

aws lambda update-function-code \
  --region "$AWS_REGION" \
  --function-name "$LAMBDA_FUNCTION_NAME" \
  --zip-file fileb://dist/lambda.zip \
  --query FunctionArn \
  --output text \
  --no-cli-pager

aws lambda wait function-updated-v2 \
  --region "$AWS_REGION" \
  --function-name "$LAMBDA_FUNCTION_NAME"

aws lambda update-function-configuration \
  --region "$AWS_REGION" \
  --function-name "$LAMBDA_FUNCTION_NAME" \
  --environment "file://$environment_file" \
  --query FunctionName \
  --output text \
  --no-cli-pager

aws lambda wait function-updated-v2 \
  --region "$AWS_REGION" \
  --function-name "$LAMBDA_FUNCTION_NAME"

aws lambda get-function-url-config \
  --region "$AWS_REGION" \
  --function-name "$LAMBDA_FUNCTION_NAME" \
  --query FunctionUrl \
  --output text \
  --no-cli-pager
