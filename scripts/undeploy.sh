#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

set -a
source .env
set +a

: "${AWS_REGION:?Defina AWS_REGION no .env}"
: "${LAMBDA_FUNCTION_NAME:?Defina LAMBDA_FUNCTION_NAME no .env}"

echo "Excluindo a stack $LAMBDA_FUNCTION_NAME na região $AWS_REGION..."
aws cloudformation delete-stack \
  --region "$AWS_REGION" \
  --stack-name "$LAMBDA_FUNCTION_NAME" \
  --no-cli-pager

aws cloudformation wait stack-delete-complete \
  --region "$AWS_REGION" \
  --stack-name "$LAMBDA_FUNCTION_NAME" \
  --no-cli-pager

echo "Stack $LAMBDA_FUNCTION_NAME e seus recursos excluídos."
