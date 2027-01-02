export {
  type ActorPiiClearance,
  type ApprovalDecisionMeta,
  type ApprovalDiffItem,
  type ApprovalEntityAdapter,
  type ApprovalMetricTone,
  type ApprovalReviewContext,
  type ApprovalReviewMetric,
  type ApprovalWorkflowRef,
  type BeforeSnapshotResult,
  type MutationExecutionContext,
  type MutationExecutionResult,
  type MutationExecutor,
  type RegistryHealthReport,
} from './approval-registry.types';

export {
  ApprovalRegistryService,
  type RegistryHealthOptions,
} from './approval-registry.service';

export {
  FIELD_DIFF_ROUTING_RULES,
  computeChangedFields,
  routeFieldDiffActions,
  type FieldDiffGroupKey,
  type FieldDiffGroupRule,
  type FieldDiffRouteResult,
} from './field-diff-router';

export {
  DEFAULT_SENSITIVE_FIELD_KEYS,
  REDACTED_SENSITIVE_MARKER,
  canClearanceDecryptPiiTier,
  classifyFieldPiiTier,
  collectSensitiveKeysForAction,
  redactSensitivePayload,
  rehydrateReviewDiff,
  sanitizeTelegramApprovalSummary,
  type RedactedPayloadResult,
  type SensitivePayloadBag,
} from './sensitive-payload-redactor';

export { ApprovalsCoreModule } from './approvals-core.module';
