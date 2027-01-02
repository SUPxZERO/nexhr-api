import type {
  ActionNode,
  ActionScopeTier,
  HierarchicalModuleNode,
  HierarchicalSubModuleNode,
  HierarchicalSubSubModuleNode,
  ModuleKey,
  QuickAccessLevel,
} from './action-types';
import {
  FEATURE_REGISTRY,
  FEATURE_REGISTRY_BY_ID,
  MODULE_METADATA,
  getActionsByModule,
} from './feature-registry';

export interface DependencyResolutionResult {
  /** Final sorted list of selected + auto-added prerequisite actionIds. */
  readonly resolved: readonly string[];
  /** Map of auto-added prerequisite actionId -> list of selected actions that require it. */
  readonly autoAdded: Readonly<Record<string, readonly string[]>>;
}

export interface AcyclicCheckResult {
  readonly valid: boolean;
  readonly cycles: readonly (readonly string[])[];
}

export interface QuickLevelResolutionResult {
  readonly moduleKey: ModuleKey;
  readonly level: QuickAccessLevel;
  readonly defaultScopeTier: ActionScopeTier;
  readonly actionIds: readonly string[];
  readonly autoAdded: Readonly<Record<string, readonly string[]>>;
  /**
   * Sensitive / elevated PII actions deliberately withheld when
   * `includeSensitive === false` (ADM-15 non-silent escalation guard).
   */
  readonly excludedSensitiveActionIds: readonly string[];
}

function isSensitiveOrElevatedPii(node: ActionNode): boolean {
  return (
    node.sensitivity === 'Sensitive' || node.piiTier !== 'BASIC_DIRECTORY'
  );
}

/**
 * Transitively resolves all prerequisite `requires[]` dependencies for a set
 * of selected actionIds, tracking which chosen actions caused each auto-add.
 */
export function resolveActionDependencies(
  selectedActionIds: readonly string[],
  registryById: ReadonlyMap<string, ActionNode> = FEATURE_REGISTRY_BY_ID,
): DependencyResolutionResult {
  const selectedSet = new Set<string>();
  for (const rawId of selectedActionIds) {
    const id = rawId.trim();
    if (registryById.has(id)) {
      selectedSet.add(id);
    }
  }

  const resolvedSet = new Set<string>(selectedSet);
  const autoAddedReasons = new Map<string, Set<string>>();

  const visit = (sourceActionId: string, currentId: string, stack: Set<string>) => {
    const node = registryById.get(currentId);
    if (!node) {
      return;
    }
    for (const reqId of node.requires) {
      if (!registryById.has(reqId) || stack.has(reqId)) {
        continue;
      }
      resolvedSet.add(reqId);
      if (!selectedSet.has(reqId)) {
        const reasons = autoAddedReasons.get(reqId) ?? new Set<string>();
        reasons.add(sourceActionId);
        autoAddedReasons.set(reqId, reasons);
      }
      const nextStack = new Set(stack);
      nextStack.add(reqId);
      visit(sourceActionId, reqId, nextStack);
    }
  };

  for (const id of selectedSet) {
    visit(id, id, new Set([id]));
  }

  const autoAdded: Record<string, readonly string[]> = {};
  for (const [depId, reasons] of [...autoAddedReasons.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    autoAdded[depId] = [...reasons].sort((a, b) => a.localeCompare(b));
  }

  return {
    resolved: [...resolvedSet].sort((a, b) => a.localeCompare(b)),
    autoAdded,
  };
}

/**
 * Finds all currently enabled actions that transitively depend on `actionId`
 * and would break if `actionId` is toggled OFF.
 */
export function findDependentActions(
  actionId: string,
  enabledActionIds: readonly string[],
  registryById: ReadonlyMap<string, ActionNode> = FEATURE_REGISTRY_BY_ID,
): readonly string[] {
  const target = actionId.trim();
  if (!registryById.has(target)) {
    return [];
  }

  const enabledSet = new Set(
    enabledActionIds.map((id) => id.trim()).filter((id) => registryById.has(id)),
  );
  if (enabledSet.size === 0) {
    return [];
  }

  const reverseDeps = new Map<string, string[]>();
  for (const id of enabledSet) {
    const node = registryById.get(id);
    if (!node) continue;
    for (const req of node.requires) {
      const list = reverseDeps.get(req) ?? [];
      list.push(id);
      reverseDeps.set(req, list);
    }
  }

  const affected = new Set<string>();
  const queue: string[] = [target];
  const visited = new Set<string>([target]);

  while (queue.length > 0) {
    const current = queue.shift()!;
    const dependents = reverseDeps.get(current) ?? [];
    for (const dep of dependents) {
      if (dep === target || visited.has(dep)) {
        continue;
      }
      visited.add(dep);
      affected.add(dep);
      queue.push(dep);
    }
  }

  return [...affected].sort((a, b) => a.localeCompare(b));
}

/**
 * Verifies the dependency graph across all ActionNodes is a strict DAG (0 cycles).
 */
export function validateDependencyGraphAcyclic(
  nodes: readonly ActionNode[] = FEATURE_REGISTRY,
): AcyclicCheckResult {
  const byId = new Map<string, ActionNode>(nodes.map((n) => [n.actionId, n]));
  const state = new Map<string, 'visiting' | 'visited'>();
  const cycles: string[][] = [];

  const dfs = (id: string, path: string[]) => {
    state.set(id, 'visiting');
    const node = byId.get(id);
    if (node) {
      for (const req of node.requires) {
        if (!byId.has(req)) continue;
        const reqState = state.get(req);
        if (reqState === 'visiting') {
          const cycleStart = path.indexOf(req);
          cycles.push([...path.slice(cycleStart), req]);
        } else if (!reqState) {
          dfs(req, [...path, req]);
        }
      }
    }
    state.set(id, 'visited');
  };

  for (const node of nodes) {
    if (!state.has(node.actionId)) {
      dfs(node.actionId, [node.actionId]);
    }
  }

  return {
    valid: cycles.length === 0,
    cycles,
  };
}

/**
 * Builds the nested Module -> Sub-Module -> Sub-Sub-Module -> ActionNode[] tree
 * powering both Role Studio OS-Toggles and Approval Studio Universal Matrix.
 */
export function buildHierarchicalCatalogTree(options?: {
  filterApprovalConfigurable?: boolean;
}): readonly HierarchicalModuleNode[] {
  const onlyApprovable = options?.filterApprovalConfigurable === true;
  const sortedModules = [...MODULE_METADATA].sort(
    (a, b) => a.sortOrder - b.sortOrder,
  );

  const tree: HierarchicalModuleNode[] = [];

  for (const mod of sortedModules) {
    const rawActions = getActionsByModule(mod.key);
    const actions = onlyApprovable
      ? rawActions.filter((a) => a.approval.mode !== 'DIRECT_ONLY')
      : rawActions;

    if (actions.length === 0) {
      continue;
    }

    const subMap = new Map<
      string,
      {
        labelEn: string;
        labelKh: string;
        directActions: ActionNode[];
        subSubMap: Map<
          string,
          { labelEn: string; labelKh: string; actions: ActionNode[] }
        >;
      }
    >();

    for (const action of actions) {
      let sub = subMap.get(action.subModule);
      if (!sub) {
        sub = {
          labelEn: action.subModuleLabelEn,
          labelKh: action.subModuleLabelKh,
          directActions: [],
          subSubMap: new Map(),
        };
        subMap.set(action.subModule, sub);
      }

      if (action.subSubModule) {
        let subSub = sub.subSubMap.get(action.subSubModule);
        if (!subSub) {
          subSub = {
            labelEn: action.subSubModuleLabelEn ?? action.subSubModule,
            labelKh: action.subSubModuleLabelKh ?? action.subSubModule,
            actions: [],
          };
          sub.subSubMap.set(action.subSubModule, subSub);
        }
        subSub.actions.push(action);
      } else {
        sub.directActions.push(action);
      }
    }

    const subModules: HierarchicalSubModuleNode[] = [];
    for (const [subKey, subVal] of subMap.entries()) {
      const subSubModules: HierarchicalSubSubModuleNode[] = [];
      for (const [ssKey, ssVal] of subVal.subSubMap.entries()) {
        subSubModules.push({
          key: ssKey,
          labelEn: ssVal.labelEn,
          labelKh: ssVal.labelKh,
          actions: ssVal.actions,
        });
      }
      subModules.push({
        key: subKey,
        labelEn: subVal.labelEn,
        labelKh: subVal.labelKh,
        directActions: subVal.directActions,
        subSubModules,
      });
    }

    tree.push({
      module: mod,
      subModules,
      totalActions: actions.length,
      sensitiveActions: actions.filter(isSensitiveOrElevatedPii).length,
      approvableActions: actions.filter(
        (a) => a.approval.mode !== 'DIRECT_ONLY',
      ).length,
    });
  }

  return tree;
}

const LEVEL_DEFAULT_SCOPE: Readonly<Record<QuickAccessLevel, ActionScopeTier>> =
  {
    off: 'SELF',
    view: 'BRANCH',
    staff: 'SELF',
    manager: 'BRANCH',
    full: 'TENANT',
  };

/**
 * Resolves a Role Studio Quick-Level Pill (`off | view | staff | manager | full`)
 * for a module.
 *
 * ADM-15 Security Invariant: NEVER silently includes `Sensitive` or elevated
 * PII (`IDENTITY_BANKING` / `COMPENSATION_PAYROLL`) actions unless
 * `includeSensitive === true`. Withheld actions are returned in
 * `excludedSensitiveActionIds` so the UI renders an explicit confirmation badge.
 */
export function resolveQuickLevel(
  moduleKey: ModuleKey,
  level: QuickAccessLevel,
  includeSensitive = false,
): QuickLevelResolutionResult {
  const defaultScopeTier = LEVEL_DEFAULT_SCOPE[level];
  if (level === 'off') {
    return {
      moduleKey,
      level,
      defaultScopeTier,
      actionIds: [],
      autoAdded: {},
      excludedSensitiveActionIds: [],
    };
  }

  const moduleActions = getActionsByModule(moduleKey);
  const matching: ActionNode[] = [];

  for (const action of moduleActions) {
    if (level === 'view') {
      if (action.verb === 'view') {
        matching.push(action);
      }
    } else if (level === 'staff') {
      if (
        action.allowedScopes.includes('SELF') &&
        (action.verb === 'view' ||
          action.verb === 'create' ||
          action.verb === 'print' ||
          action.verb === 'execute')
      ) {
        matching.push(action);
      }
    } else if (level === 'manager') {
      if (
        action.verb !== 'delete' &&
        action.approval.mode !== 'APPROVAL_MANDATORY'
      ) {
        matching.push(action);
      }
    } else if (level === 'full') {
      matching.push(action);
    }
  }

  const selectedIds: string[] = [];
  const excludedSensitive = new Set<string>();

  for (const action of matching) {
    if (!includeSensitive && isSensitiveOrElevatedPii(action)) {
      excludedSensitive.add(action.actionId);
      continue;
    }
    selectedIds.push(action.actionId);
  }

  const depResult = resolveActionDependencies(selectedIds);
  const safeResolved: string[] = [];
  const safeAutoAdded: Record<string, readonly string[]> = {};

  for (const id of depResult.resolved) {
    const node = FEATURE_REGISTRY_BY_ID.get(id);
    if (!node) continue;
    if (!includeSensitive && isSensitiveOrElevatedPii(node)) {
      excludedSensitive.add(id);
      continue;
    }
    safeResolved.push(id);
    if (depResult.autoAdded[id]) {
      safeAutoAdded[id] = depResult.autoAdded[id];
    }
  }

  return {
    moduleKey,
    level,
    defaultScopeTier,
    actionIds: safeResolved,
    autoAdded: safeAutoAdded,
    excludedSensitiveActionIds: [...excludedSensitive].sort((a, b) =>
      a.localeCompare(b),
    ),
  };
}
