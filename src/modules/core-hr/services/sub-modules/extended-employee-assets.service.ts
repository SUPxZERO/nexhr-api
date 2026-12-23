import { Injectable } from '@nestjs/common';

export type ExtendedAssetModuleCode =
  | 'EXT-01' // Document register with expiry reminders
  | 'EXT-02' // Asset assign/return/scrap lifecycle
  | 'EXT-03' // Employee loan requests & installment schedules
  | 'EXT-04' // Resignation/offboarding workflow
  | 'EXT-05' // Disciplinary warnings
  | 'EXT-06' // Insurance tracking
  | 'EXT-07' // Announcements
  | 'ENG-02'; // Engagement badges/goals

export interface ExtendedModuleCapability {
  code: ExtendedAssetModuleCode;
  name: string;
  phase: 'R1B' | 'R2' | 'R3';
}

@Injectable()
export class ExtendedEmployeeAssetsService {
  private readonly capabilities: readonly ExtendedModuleCapability[] = [
    { code: 'EXT-01', name: 'Document Register & Expiry Alerts', phase: 'R2' },
    { code: 'EXT-02', name: 'Asset Assign/Return/Scrap Lifecycle', phase: 'R2' },
    { code: 'EXT-03', name: 'Employee Loans & Installments', phase: 'R2' },
    { code: 'EXT-04', name: 'Resignation & Offboarding Workflow', phase: 'R1B' },
    { code: 'EXT-05', name: 'Disciplinary Warnings', phase: 'R2' },
    { code: 'EXT-06', name: 'Insurance Tracking', phase: 'R3' },
    { code: 'EXT-07', name: 'Company Announcements', phase: 'R2' },
    { code: 'ENG-02', name: 'Engagement Badges & Goals', phase: 'R3' },
  ];

  listCapabilities(): readonly ExtendedModuleCapability[] {
    return this.capabilities;
  }
}
