import { Injectable } from '@nestjs/common';

export type ExtendedAssetModuleCode =
  | 'EXT-01' // Document register with expiry reminders (S15, R3)
  | 'EXT-02' // Asset assign/return/scrap lifecycle (S15, R3)
  | 'EXT-03' // Employee loan requests & installment schedules (S13, R2)
  | 'EXT-04' // Resignation/offboarding workflow (S13, R2)
  | 'EXT-05' // Disciplinary warnings (S16, R3)
  | 'EXT-06' // Insurance tracking (S16, R3)
  | 'EXT-07' // Announcements (S16, R3)
  | 'EXT-08' // Seniority rules & automatic service-based benefits (S16, R3)
  | 'ENG-02'; // Engagement badges/goals (S16, R3)

export interface ExtendedModuleCapability {
  code: ExtendedAssetModuleCode;
  name: string;
  phase: 'R1B' | 'R2' | 'R3';
}

@Injectable()
export class ExtendedEmployeeAssetsService {
  /**
   * Synchronized 1:1 with `AGILE_16_SPRINT_MASTER_PLAN.md` rows 197-204 & 217.
   */
  private readonly capabilities: readonly ExtendedModuleCapability[] = Object.freeze([
    Object.freeze({
      code: 'EXT-01',
      name: 'Document Register & Expiry Alerts',
      phase: 'R3',
    }),
    Object.freeze({
      code: 'EXT-02',
      name: 'Asset Assign/Return/Scrap Lifecycle',
      phase: 'R3',
    }),
    Object.freeze({
      code: 'EXT-03',
      name: 'Employee Loans & Installments',
      phase: 'R2',
    }),
    Object.freeze({
      code: 'EXT-04',
      name: 'Resignation & Offboarding Workflow',
      phase: 'R2',
    }),
    Object.freeze({
      code: 'EXT-05',
      name: 'Disciplinary Warnings',
      phase: 'R3',
    }),
    Object.freeze({
      code: 'EXT-06',
      name: 'Insurance Tracking',
      phase: 'R3',
    }),
    Object.freeze({
      code: 'EXT-07',
      name: 'Company Announcements',
      phase: 'R3',
    }),
    Object.freeze({
      code: 'EXT-08',
      name: 'Seniority Rules & Service-Based Benefits',
      phase: 'R3',
    }),
    Object.freeze({
      code: 'ENG-02',
      name: 'Engagement Badges & Goals',
      phase: 'R3',
    }),
  ]);

  listCapabilities(): readonly ExtendedModuleCapability[] {
    return this.capabilities;
  }
}
