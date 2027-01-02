import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import type { UnitOfWork } from '../../../../common/types/unit-of-work';
import {
  ApprovalRegistryService,
  type ActorPiiClearance,
  type ApprovalDecisionMeta,
  type ApprovalEntityAdapter,
  type ApprovalReviewContext,
  type ApprovalReviewMetric,
  type ApprovalWorkflowRef,
} from '../../../../core/approvals';
import {
  INTEGRATIONS_REPOSITORY,
  type BiometricDeviceReviewDetailsRecord,
  type IIntegrationsRepository,
} from '../../data-access/interfaces/integrations.repository.interface';

/**
 * Pattern A Native Workflow Adapter for `BiometricDevice` (`integrations.devices.approve`).
 *
 * Registers itself with `ApprovalRegistryService` in `OnModuleInit` so zero
 * circular imports exist between `IntegrationsModule` and `ApprovalsModule`.
 */
@Injectable()
export class DeviceApprovalAdapterService implements OnModuleInit {
  readonly adapter: ApprovalEntityAdapter<ApprovalReviewContext>;

  constructor(
    @Inject(INTEGRATIONS_REPOSITORY)
    private readonly integrationsRepo: IIntegrationsRepository,
    @Optional()
    private readonly approvalRegistry?: ApprovalRegistryService,
  ) {
    this.adapter = {
      entityType: 'BiometricDevice',
      actionIds: ['integrations.devices.approve'],
      loadReviewContext: (uow, tenantId, entityId, actorClearance) =>
        this.loadReviewContext(uow, tenantId, entityId, actorClearance),
      onFinalApproved: (uow, wf, decisionMeta) =>
        this.onFinalApproved(uow, wf, decisionMeta),
      onRejected: (uow, wf, decisionMeta) =>
        this.onRejected(uow, wf, decisionMeta),
    };
  }

  onModuleInit(): void {
    this.approvalRegistry?.registerEntityAdapter(this.adapter);
  }

  async loadReviewContext(
    uow: UnitOfWork,
    tenantId: string,
    entityId: string,
    _actorClearance: ActorPiiClearance,
  ): Promise<ApprovalReviewContext> {
    const device = await this.loadDeviceDetails(uow, tenantId, entityId);
    if (!device) {
      throw new NotFoundException(`Biometric device "${entityId}" not found.`);
    }

    const modelDisplay = device.modelName?.trim() || device.fieldMapProfile || 'Unknown';
    const branchDisplay = device.branchName?.trim() || device.branchId;
    const ipDisplay = device.lastSeenIp?.trim() || 'Not connected yet';
    const fingerprintPinned = Boolean(device.hwFingerprint?.trim());
    const cidrCount = device.allowedCidrs?.length ?? 0;

    const warnings: string[] = [];
    if (!fingerprintPinned) {
      warnings.push(
        'Hardware fingerprint is not pinned yet; verify physical terminal serial before activating.',
      );
    }
    if (cidrCount === 0) {
      warnings.push(
        'No IP/CIDR allowlist is configured on this device; gateway handshakes will rely on serial & fingerprint checks.',
      );
    }
    if (device.deviceStatus === 'QUARANTINED') {
      warnings.push(
        'This device is currently QUARANTINED; approving will restore live punch ingestion.',
      );
    }

    const metrics: ApprovalReviewMetric[] = [
      {
        labelEn: 'Serial Number',
        labelKh: 'លេខសម្គាល់ម៉ាស៊ីន',
        value: device.serialNumber,
        tone: 'info',
      },
      {
        labelEn: 'Branch',
        labelKh: 'សាខា',
        value: branchDisplay,
        tone: 'neutral',
      },
      {
        labelEn: 'Model / Profile',
        labelKh: 'ម៉ូដែលម៉ាស៊ីន',
        value: `${modelDisplay} (${device.protocol})`,
        tone: 'neutral',
      },
      {
        labelEn: 'Last Seen IP',
        labelKh: 'អាសយដ្ឋាន IP ចុងក្រោយ',
        value: ipDisplay,
        tone: device.lastSeenIp ? 'neutral' : 'warning',
      },
      {
        labelEn: 'Hardware Fingerprint',
        labelKh: 'ស្នាមម្រាមដៃផ្នែករឹង',
        value: fingerprintPinned ? 'Pinned (Verified)' : 'Unpinned',
        tone: fingerprintPinned ? 'success' : 'warning',
      },
      {
        labelEn: 'Current Status',
        labelKh: 'ស្ថានភាពបច្ចុប្បន្ន',
        value: device.deviceStatus,
        tone: device.deviceStatus === 'ACTIVE' ? 'success' : 'warning',
      },
    ];

    return {
      titleEn: `Approve Biometric Device — ${device.serialNumber} (${modelDisplay})`,
      titleKh: `អនុម័តម៉ាស៊ីនស្កេន — ${device.serialNumber} (${modelDisplay})`,
      summaryEn: `Activate biometric terminal ${device.serialNumber} (${modelDisplay}, ${device.protocol}) assigned to branch ${branchDisplay}. Four-Eyes verification ensures only authorized terminals ingest attendance punches.`,
      summaryKh: `អនុម័តដាក់ឱ្យប្រើម៉ាស៊ីនស្កេន ${device.serialNumber} (${modelDisplay}) នៅសាខា ${branchDisplay} សម្រាប់កត់ត្រាវត្តមានបុគ្គលិក។`,
      metrics,
      warnings,
      deepLinkPath: '/settings?tab=integrations',
    };
  }

  async onFinalApproved(
    uow: UnitOfWork,
    wf: ApprovalWorkflowRef,
    decisionMeta: ApprovalDecisionMeta,
  ): Promise<Record<string, unknown>> {
    const existing = await this.loadDeviceDetails(
      uow,
      wf.tenantId,
      wf.targetEntityId,
    );
    if (!existing) {
      throw new NotFoundException(
        `Biometric device "${wf.targetEntityId}" not found during final approval.`,
      );
    }

    if (existing.deviceStatus === 'ACTIVE' && existing.isActive) {
      return {
        deviceId: existing.deviceId,
        serialNumber: existing.serialNumber,
        deviceStatus: 'ACTIVE',
        isActive: true,
        alreadyActive: true,
      };
    }

    if (typeof this.integrationsRepo.activateDeviceInUow !== 'function') {
      throw new BadRequestException(
        'Integrations repository does not support transactional activateDeviceInUow.',
      );
    }

    const activated = await this.integrationsRepo.activateDeviceInUow(uow, {
      tenantId: wf.tenantId,
      deviceId: wf.targetEntityId,
      actorUserId: decisionMeta.actorUserId,
      workflowId: wf.workflowId,
      comment: decisionMeta.comment ?? null,
      soloOwnerOverride: decisionMeta.soloOwnerOverride === true,
    });

    return {
      deviceId: activated.deviceId,
      serialNumber: activated.serialNumber,
      deviceStatus: activated.deviceStatus,
      isActive: activated.isActive,
      alreadyActive: false,
    };
  }

  async onRejected(
    uow: UnitOfWork,
    wf: ApprovalWorkflowRef,
    decisionMeta: ApprovalDecisionMeta,
  ): Promise<Record<string, unknown>> {
    if (typeof this.integrationsRepo.quarantineDeviceInUow !== 'function') {
      return {
        deviceId: wf.targetEntityId,
        deviceStatus: 'QUARANTINED',
      };
    }

    const quarantined = await this.integrationsRepo.quarantineDeviceInUow(uow, {
      tenantId: wf.tenantId,
      deviceId: wf.targetEntityId,
      actorUserId: decisionMeta.actorUserId,
      workflowId: wf.workflowId,
      reason: decisionMeta.comment ?? 'Rejected in approval workflow',
    });

    return {
      deviceId: quarantined.deviceId,
      serialNumber: quarantined.serialNumber,
      deviceStatus: quarantined.deviceStatus,
      isActive: quarantined.isActive,
    };
  }

  private async loadDeviceDetails(
    uow: UnitOfWork,
    tenantId: string,
    deviceId: string,
  ): Promise<BiometricDeviceReviewDetailsRecord | null> {
    if (typeof this.integrationsRepo.findDeviceReviewDetailsInUow === 'function') {
      return this.integrationsRepo.findDeviceReviewDetailsInUow(
        uow,
        tenantId,
        deviceId,
      );
    }
    const base = await this.integrationsRepo.findDeviceById(tenantId, deviceId);
    return base ? { ...base, branchName: null } : null;
  }
}
