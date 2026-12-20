import { ConflictException, ForbiddenException } from '@nestjs/common';
import { DoctorContinuityController } from '../controllers/doctor-continuity.controller';
import { ContractsServiceImpl } from '../services/impl/contracts.service.impl';

describe('DoctorContinuityController & Active Contract Assign Guard', () => {
  it('DoctorContinuityController ủy quyền đúng tới DoctorContinuityService kèm IP', async () => {
    const service = {
      reportIncident: jest.fn().mockResolvedValue({ createdCount: 1 }),
      updateDoctorAvailability: jest
        .fn()
        .mockResolvedValue({ acceptingNewContracts: true }),
      listIncidents: jest.fn().mockResolvedValue({ items: [], total: 0 }),
      getIncidentDetail: jest.fn().mockResolvedValue({ id: 'inc-1' }),
      listCandidateDoctors: jest.fn().mockResolvedValue({ candidates: [] }),
      proposeReplacementDoctor: jest
        .fn()
        .mockResolvedValue({ status: 'PENDING_DOCTOR_ACCEPT' }),
      decideDoctorHandover: jest
        .fn()
        .mockResolvedValue({ status: 'PENDING_FAMILY_CONSENT' }),
      decideFamilyReplacement: jest
        .fn()
        .mockResolvedValue({ status: 'RESOLVED_REPLACED' }),
      escalateNoReplacement: jest
        .fn()
        .mockResolvedValue({ status: 'ESCALATED_NO_REPLACEMENT' }),
    } as any;

    const controller = new DoctorContinuityController(service);
    const req = { user: { id: 'u1', role: 'DOCTOR' }, ip: '10.0.0.1' } as any;

    await controller.reportIncident(req, {
      reasonCategory: 'ILLNESS',
      reasonDetail: 'Ốm dài ngày cần điều trị nội trú',
    });
    expect(service.reportIncident).toHaveBeenCalledWith(
      req.user,
      expect.objectContaining({ reasonCategory: 'ILLNESS' }),
      '10.0.0.1',
    );

    await controller.listIncidents(req, {});
    expect(service.listIncidents).toHaveBeenCalledWith(req.user, {});
  });

  it('assignDoctorToPackage chặn đổi trực tiếp bác sĩ trên hợp đồng ACTIVE với 409 Conflict', async () => {
    const session = {
      findContractForUpdate: jest.fn().mockResolvedValue({
        id: 'contract-1',
        facilityId: 'fac-1',
        facility: { userId: 'fac-user-1' },
        doctorId: 'doc-old',
        contractStatus: 'ACTIVE',
      }),
    };
    const repository = {
      transaction: jest.fn((fn: any) => fn(session)),
    } as any;
    const contractsService = new ContractsServiceImpl(repository);

    await expect(
      contractsService.assignDoctorToPackage(
        { id: 'fac-user-1', role: 'HEALTHCARE_FACILITY' } as any,
        'contract-1',
        { doctorId: 'doc-new' },
        '127.0.0.1',
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('assignDoctorToPackage vẫn cho phép gán bác sĩ khi hợp đồng chưa ACTIVE (PENDING_APPROVAL)', async () => {
    const updatedContract = {
      id: 'contract-1',
      contractNumber: 'HD-001',
      familyId: 'fam-1',
      facilityId: 'fac-1',
      doctorId: 'doc-new',
      packageId: 'pkg-1',
      totalAmount: 1_000_000,
      remainingHomeVisits: 2,
      remainingTelehealth: 5,
      startDate: new Date(),
      endDate: new Date(),
      contractStatus: 'PENDING_APPROVAL',
      upgradedFromId: null,
      memberCount: 2,
      isDemo: false,
    };
    const session = {
      findContractForUpdate: jest.fn().mockResolvedValue({
        id: 'contract-1',
        facilityId: 'fac-1',
        facility: { userId: 'fac-user-1' },
        doctorId: 'doc-old',
        contractStatus: 'PENDING_APPROVAL',
      }),
      lockDoctorAndCountActiveAndHeld: jest.fn().mockResolvedValue({
        doctor: {
          id: 'doc-new',
          facilityId: 'fac-1',
          onboardingStatus: 'ACTIVE',
          acceptingNewContracts: true,
          maxPanelCapacity: 10,
        },
        activeAndHeldCount: 1,
      }),
      updateContractDoctor: jest.fn().mockResolvedValue(updatedContract),
      recordChange: jest.fn().mockResolvedValue(undefined),
    };
    const repository = {
      transaction: jest.fn((fn: any) => fn(session)),
    } as any;
    const contractsService = new ContractsServiceImpl(repository);

    const res = await contractsService.assignDoctorToPackage(
      { id: 'fac-user-1', role: 'HEALTHCARE_FACILITY' } as any,
      'contract-1',
      { doctorId: 'doc-new' },
      '127.0.0.1',
    );
    expect(res.doctorId).toBe('doc-new');
  });

  it('getCareNeedsSummary cấp quyền đọc tạm thời cho bác sĩ được đề xuất thay thế (PENDING_DOCTOR_ACCEPT) và từ chối bác sĩ không liên quan', async () => {
    const mockContract = {
      id: 'contract-1',
      contractNumber: 'HD-2026-001',
      familyId: 'fam-1',
      contractStatus: 'ACTIVE',
      doctorId: 'doc-old',
      doctor: { id: 'doc-old', userId: 'doc-old-user' },
      facility: { id: 'fac-1', userId: 'fac-user', facilityName: 'PK A' },
      familyUnit: {
        id: 'fam-1',
        representativeUserId: 'fam-user',
        homeAddress: 'Hà Nội',
      },
      servicePackage: { packageName: 'Gói Gia Đình' },
      members: [],
    };
    const findFirstIncident = jest
      .fn()
      .mockResolvedValueOnce({ id: 'inc-pending-1' })
      .mockResolvedValueOnce(null);
    const session = {
      findMedicalContractById: jest.fn().mockResolvedValue(mockContract),
      getTx: () => ({
        doctorContinuityIncident: { findFirst: findFirstIncident },
      }),
    };
    const repository = {
      transaction: jest.fn((fn: any) => fn(session)),
    } as any;
    const contractsService = new ContractsServiceImpl(repository);

    const summary = await contractsService.getCareNeedsSummary(
      { id: 'candidate-doc-user', role: 'DOCTOR' } as any,
      'contract-1',
    );
    expect(summary.contractNumber).toBe('HD-2026-001');
    expect(findFirstIncident).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          contractId: 'contract-1',
          status: { in: ['PENDING_DOCTOR_ACCEPT', 'PENDING_FAMILY_CONSENT'] },
          proposedDoctor: { userId: 'candidate-doc-user' },
        },
      }),
    );

    await expect(
      contractsService.getCareNeedsSummary(
        { id: 'unrelated-doc-user', role: 'DOCTOR' } as any,
        'contract-1',
      ),
    ).rejects.toThrow(ForbiddenException);
  });
});
