// Reads a saved describe-stacks response. Never reads credentials or calls a provider.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
export function settings(snapshot, model) {
  if (snapshot.Stacks?.length !== 1) throw Error("Supply exactly one stack");
  const output = Object.fromEntries(snapshot.Stacks[0].Outputs.map((o) => [o.OutputKey, o.OutputValue]));
  const region = output.ApiEndpoint?.match(/^https:\/\/[a-z0-9]+\.execute-api\.([a-z0-9-]+)\.amazonaws\.com$/)?.[1];
  if (
    !region ||
    !/^[-a-zA-Z0-9_.]+$/.test(output.RescueEventBus || "") ||
    !new RegExp("^arn:aws:sns:" + region + ":[0-9]{12}:[a-zA-Z0-9_-]+$").test(output.NotificationTopicArn) ||
    !output.RescueWorkflowArn ||
    !/^[-a-zA-Z0-9:._/]+$/.test(model || "")
  )
    throw Error("Expected SAM outputs and a Bedrock model ID");
  return {
    AWS_REGION: region,
    API_GATEWAY_ORIGIN: output.ApiEndpoint,
    ANNSETU_EVENT_BUS: output.RescueEventBus,
    ANNSETU_WORKFLOW_DRIVER: "eventbridge",
    NOTIFY_DRIVER: "sns",
    SNS_TOPIC_ARN: output.NotificationTopicArn,
    AI_DRIVER: "bedrock",
    BEDROCK_MODEL_ID: model,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = settings(JSON.parse(readFileSync(0, "utf8")), process.argv[2]);
  for (const [key, value] of Object.entries(config)) console.log(key + "=" + value);
}
