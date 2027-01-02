import { Injectable } from '@nestjs/common';
import {
  FEATURE_REGISTRY,
  assertActionNode,
  isDirectOnlyAction,
} from '../registry';
import type {
  ApprovalEntityAdapter,
  MutationExecutor,
  RegistryHealthReport,
} from './approval-registry.types';

export interface RegistryHealthOptions {
  /**
   * When true, throws if ANY `NATIVE_WORKFLOW` or `MAKER_CHECKER_ENVELOPE`
   * action in `FEATURE_REGISTRY` lacks a registered handler.
   */
  readonly requireAllDeclared?: boolean;
  /**
   * Phased rollout mode: fails fast if any explicitly required actionId
   * lacks its corresponding Pattern A adapter or Pattern B executor.
   */
  readonly requiredActionIds?: readonly string[];
}

/**
 * Shared NestJS registry spine for Pattern A (`ApprovalEntityAdapter`) and
 * Pattern B (`MutationExecutor`).
 *
 * Domain modules register their handlers during `OnModuleInit` so there are
 * zero circular NestJS module dependencies and zero split-brain approval loops.
 */
@Injectable()
export class ApprovalRegistryService {
  private readonly adaptersByEntityType = new Map<
    string,
    ApprovalEntityAdapter
  >();
  private readonly adaptersByActionId = new Map<
    string,
    ApprovalEntityAdapter
  >();
  private readonly executorsByActionId = new Map<string, MutationExecutor>();

  registerEntityAdapter(adapter: ApprovalEntityAdapter): void {
    const entityType = adapter.entityType?.trim();
    if (!entityType) {
      throw new Error(
        'ApprovalEntityAdapter registration requires a non-empty entityType.',
      );
    }
    if (!Array.isArray(adapter.actionIds) || adapter.actionIds.length === 0) {
      throw new Error(
        `ApprovalEntityAdapter "${entityType}" must declare at least one canonical actionId.`,
      );
    }
    if (this.adaptersByEntityType.has(entityType)) {
      throw new Error(
        `Duplicate ApprovalEntityAdapter registration for entityType "${entityType}".`,
      );
    }

    const normalizedActionIds: string[] = [];
    for (const rawId of adapter.actionIds) {
      const node = assertActionNode(rawId);
      if (isDirectOnlyAction(node.actionId)) {
        throw new Error(
          `Cannot register ApprovalEntityAdapter for DIRECT_ONLY anti-loop action "${node.actionId}".`,
        );
      }
      if (this.adaptersByActionId.has(node.actionId)) {
        throw new Error(
          `Duplicate ApprovalEntityAdapter registration for actionId "${node.actionId}".`,
        );
      }
      normalizedActionIds.push(node.actionId);
    }

    this.adaptersByEntityType.set(entityType, adapter);
    for (const actionId of normalizedActionIds) {
      this.adaptersByActionId.set(actionId, adapter);
    }
  }

  registerMutationExecutor<TPayload = Record<string, unknown>>(
    executor: MutationExecutor<TPayload>,
  ): void {
    const entityType = executor.entityType?.trim();
    if (!entityType) {
      throw new Error(
        'MutationExecutor registration requires a non-empty entityType.',
      );
    }

    const node = assertActionNode(executor.actionId);
    if (isDirectOnlyAction(node.actionId)) {
      throw new Error(
        `Cannot register MutationExecutor for DIRECT_ONLY anti-loop action "${node.actionId}".`,
      );
    }
    if (this.executorsByActionId.has(node.actionId)) {
      throw new Error(
        `Duplicate MutationExecutor registration for actionId "${node.actionId}".`,
      );
    }

    this.executorsByActionId.set(
      node.actionId,
      executor as unknown as MutationExecutor,
    );
  }

  getEntityAdapterByEntityType(
    entityType: string,
  ): ApprovalEntityAdapter | undefined {
    const key = entityType.trim();
    if (!key) {
      return undefined;
    }
    return this.adaptersByEntityType.get(key);
  }

  getEntityAdapterByActionId(
    actionId: string,
  ): ApprovalEntityAdapter | undefined {
    const key = actionId.trim();
    if (!key) {
      return undefined;
    }
    return this.adaptersByActionId.get(key);
  }

  resolveEntityAdapter(
    entityType?: string | null,
    actionId?: string | null,
  ): ApprovalEntityAdapter | undefined {
    if (actionId && actionId.trim()) {
      const byAction = this.getEntityAdapterByActionId(actionId);
      if (byAction) {
        return byAction;
      }
    }
    if (entityType && entityType.trim()) {
      return this.getEntityAdapterByEntityType(entityType);
    }
    return undefined;
  }

  getMutationExecutor<TPayload = Record<string, unknown>>(
    actionId: string,
  ): MutationExecutor<TPayload> | undefined {
    const key = actionId.trim();
    if (!key) {
      return undefined;
    }
    return this.executorsByActionId.get(key) as
      | MutationExecutor<TPayload>
      | undefined;
  }

  requireMutationExecutor<TPayload = Record<string, unknown>>(
    actionId: string,
  ): MutationExecutor<TPayload> {
    const executor = this.getMutationExecutor<TPayload>(actionId);
    if (!executor) {
      throw new Error(
        `No MutationExecutor registered for Maker-Checker actionId "${actionId}".`,
      );
    }
    return executor;
  }

  hasHandlerForAction(actionId: string): boolean {
    const key = actionId.trim();
    return (
      this.adaptersByActionId.has(key) || this.executorsByActionId.has(key)
    );
  }

  listRegisteredEntityTypes(): readonly string[] {
    return [...this.adaptersByEntityType.keys()].sort((a, b) =>
      a.localeCompare(b),
    );
  }

  listRegisteredAdapterActionIds(): readonly string[] {
    return [...this.adaptersByActionId.keys()].sort((a, b) =>
      a.localeCompare(b),
    );
  }

  listRegisteredExecutorActionIds(): readonly string[] {
    return [...this.executorsByActionId.keys()].sort((a, b) =>
      a.localeCompare(b),
    );
  }

  /**
   * Boot & CI drift guard checking handler coverage against `FEATURE_REGISTRY`.
   */
  assertRegistryHealth(
    options: RegistryHealthOptions = {},
  ): RegistryHealthReport {
    const missingNativeActionIds: string[] = [];
    const missingEnvelopeActionIds: string[] = [];

    for (const node of FEATURE_REGISTRY) {
      if (node.approval.mode === 'DIRECT_ONLY') {
        continue;
      }
      if (
        node.approval.pattern === 'NATIVE_WORKFLOW' &&
        !this.adaptersByActionId.has(node.actionId)
      ) {
        missingNativeActionIds.push(node.actionId);
      } else if (
        node.approval.pattern === 'MAKER_CHECKER_ENVELOPE' &&
        !this.executorsByActionId.has(node.actionId)
      ) {
        missingEnvelopeActionIds.push(node.actionId);
      }
    }

    const missingRequiredActionIds: string[] = [];
    if (options.requiredActionIds) {
      for (const rawId of options.requiredActionIds) {
        const node = assertActionNode(rawId);
        if (!this.hasHandlerForAction(node.actionId)) {
          missingRequiredActionIds.push(node.actionId);
        }
      }
    }

    const ok =
      missingRequiredActionIds.length === 0 &&
      (!options.requireAllDeclared ||
        (missingNativeActionIds.length === 0 &&
          missingEnvelopeActionIds.length === 0));

    const report: RegistryHealthReport = {
      ok,
      registeredAdapters: this.adaptersByEntityType.size,
      registeredExecutors: this.executorsByActionId.size,
      missingNativeActionIds: missingNativeActionIds.sort((a, b) =>
        a.localeCompare(b),
      ),
      missingEnvelopeActionIds: missingEnvelopeActionIds.sort((a, b) =>
        a.localeCompare(b),
      ),
      missingRequiredActionIds: missingRequiredActionIds.sort((a, b) =>
        a.localeCompare(b),
      ),
    };

    if (!ok) {
      const details: string[] = [];
      if (report.missingRequiredActionIds.length > 0) {
        details.push(
          `missing required handlers: [${report.missingRequiredActionIds.join(', ')}]`,
        );
      }
      if (options.requireAllDeclared && report.missingNativeActionIds.length > 0) {
        details.push(
          `missing Pattern A adapters: [${report.missingNativeActionIds.join(', ')}]`,
        );
      }
      if (
        options.requireAllDeclared &&
        report.missingEnvelopeActionIds.length > 0
      ) {
        details.push(
          `missing Pattern B executors: [${report.missingEnvelopeActionIds.join(', ')}]`,
        );
      }
      throw new Error(
        `ApprovalRegistryService health check failed — ${details.join('; ')}.`,
      );
    }

    return report;
  }

  clear(): void {
    this.adaptersByEntityType.clear();
    this.adaptersByActionId.clear();
    this.executorsByActionId.clear();
  }
}
