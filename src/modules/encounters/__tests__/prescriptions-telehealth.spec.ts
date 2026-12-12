import { PrescriptionsService } from '../services/prescriptions.service';

describe('PrescriptionsService — kê đơn cho ca Tư vấn Video', () => {
  const doctorActor = { id: 'doc-user-1', role: 'DOCTOR' } as any;

  it('tạo EMR tối thiểu từ ghi chú tư vấn khi ca Video chưa có bệnh án', async () => {
    const tx: any = {
      encounter: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'enc-tele',
          encounterType: 'TELEHEALTH',
          encounterStatus: 'COMPLETED',
          familyConfirmedArrivalAt: null,
          participants: [{ patient: { id: 'pat-1' } }],
          clinicalEmrs: [],
          doctor: { doctorName: 'BS. Minh', user: {}, facility: {} },
          contract: {
            id: 'ctr-1',
            familyId: 'fam-1',
            members: [{ patientId: 'pat-1' }],
            familyUnit: {
              representativeUser: {
                id: 'fam-user-1',
                fullName: 'Nguyễn Văn A',
                role: 'FAMILY_REP',
                status: 'ACTIVE',
              },
            },
          },
        }),
      },
      clinicalEmr: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'emr-tele' }),
      },
      telehealthConsultNote: {
        findFirst: jest.fn().mockResolvedValue({
          conditionSummary: 'Ho khan 3 ngày, sốt nhẹ',
        }),
      },
    };
    const prisma: any = {
      $transaction: jest.fn((cb: any) => cb(tx)),
    };
    const service = new PrescriptionsService(prisma);
    const createSpy = jest
      .spyOn(service as any, 'createSharedPrescription')
      .mockResolvedValue({ id: 'rx-1', prescriptionCode: 'FMD-1' });

    const result = await service.share(doctorActor, 'enc-tele', {
      patientId: 'pat-1',
      recipientUserId: 'fam-user-1',
      recipientAuthorized: true,
      instructions: 'Uống sau ăn',
      clinicalContext: {
        address: '12 Nguyễn Trãi, Hà Nội',
        phone: '0912345678',
      },
      details: [
        {
          medicationName: 'Paracetamol',
          activeIngredient: 'Paracetamol',
          strength: '500mg',
          administrationRoute: 'Uống',
          dosage: '1 viên',
          frequency: '3 lần/ngày',
          quantity: 15,
          unit: 'viên',
          durationDays: 5,
        },
      ],
    } as any);

    expect(tx.clinicalEmr.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          encounterId: 'enc-tele',
          patientId: 'pat-1',
          chiefComplaint: 'Ho khan 3 ngày, sốt nhẹ',
          isFinalized: true,
        }),
      }),
    );
    expect(createSpy).toHaveBeenCalledWith(
      expect.anything(),
      'doc-user-1',
      expect.objectContaining({ id: 'enc-tele' }),
      'emr-tele',
      expect.objectContaining({ patientId: 'pat-1' }),
      expect.anything(),
    );
    expect(result).toMatchObject({ id: 'rx-1' });
  });

  it('ca Video DISPUTED vẫn bị khóa, không thể kê đơn', async () => {
    const tx: any = {
      encounter: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'enc-tele',
          encounterType: 'TELEHEALTH',
          encounterStatus: 'DISPUTED',
          participants: [],
          clinicalEmrs: [],
          contract: {
            familyId: 'fam-1',
            members: [],
            familyUnit: { representativeUser: { id: 'fam-user-1' } },
          },
        }),
      },
    };
    const prisma: any = {
      $transaction: jest.fn((cb: any) => cb(tx)),
    };
    const service = new PrescriptionsService(prisma);

    await expect(
      service.share(doctorActor, 'enc-tele', {
        patientId: 'pat-1',
        recipientUserId: 'fam-user-1',
        recipientAuthorized: true,
        instructions: 'x',
        clinicalContext: { address: 'a', phone: '0912345678' },
        details: [],
      } as any),
    ).rejects.toThrow();
  });
});
