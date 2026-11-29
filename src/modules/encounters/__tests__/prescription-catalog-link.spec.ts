import { ValidationPipe } from '@nestjs/common';
import { PrescriptionLineDto } from '../dtos/share-prescription.dto';
import { PrescriptionsService } from '../services/prescriptions.service';

describe('PrescriptionDetail drugCatalogItemId link', () => {
  it('chấp nhận drugCatalogItemId UUID hợp lệ và giữ nguyên medicationCode khi lưu', async () => {
    const pipe = new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    const catalogId = '10000000-0000-4000-8000-000000000099';
    const dto = await pipe.transform(
      {
        drugCatalogItemId: catalogId,
        medicationCode: 'VD-12345-20',
        medicationName: 'Paracetamol 500mg',
        activeIngredient: 'Paracetamol',
        strength: '500mg',
        administrationRoute: 'Uống',
        dosage: '1 viên',
        frequency: '2 lần/ngày',
        durationDays: 5,
        quantity: 10,
        unit: 'Viên',
      },
      { type: 'body', metatype: PrescriptionLineDto },
    );

    expect(dto.drugCatalogItemId).toBe(catalogId);
    expect(dto.medicationCode).toBe('VD-12345-20');

    const createdArgs: any[] = [];
    const tx: any = {
      clinicalEmr: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          chiefComplaint: 'Ho',
          clinicalFindings: 'Ổn',
          icd10Code: 'J06.9',
          icd10Diagnosis: 'Viêm họng',
          treatmentPlan: 'Uống thuốc',
          patient: {
            id: 'pat-1',
            fullName: 'Nguyễn Văn A',
            dateOfBirth: new Date('1990-01-01'),
            gender: 'MALE',
            familyId: 'fam-1',
          },
        }),
      },
      user: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'rep-1',
          fullName: 'Chủ hộ',
          role: 'FAMILY_REP',
          status: 'ACTIVE',
        }),
      },
      prescription: {
        create: jest.fn().mockImplementation(async (args: any) => {
          createdArgs.push(args);
          return { id: 'rx-1', prescriptionCode: 'RX-001' };
        }),
      },
      notification: { create: jest.fn() },
      auditLog: { create: jest.fn() },
    };
    const service = new PrescriptionsService({} as any, {} as any);
    await (service as any).createSharedPrescription(
      tx,
      'doc-user-1',
      {
        id: 'enc-1',
        doctor: {
          doctorName: 'BS. A',
          user: { phone: '0901234567' },
          facility: { facilityName: 'PK A', address: '12 Lê Lợi' },
        },
        contract: {
          familyId: 'fam-1',
          familyUnit: {
            representativeUser: {
              id: 'rep-1',
              fullName: 'Chủ hộ',
              role: 'FAMILY_REP',
              status: 'ACTIVE',
            },
          },
        },
      },
      'emr-1',
      {
        patientId: 'pat-1',
        recipientUserId: 'rep-1',
        recipientAuthorized: true,
        clinicalContext: { address: '12 Lê Lợi', phone: '0901234567' },
        details: [dto],
      },
      new Date('2026-11-29T00:00:00.000Z'),
    );

    const detailCreate = createdArgs[0]?.data?.details?.create?.[0];
    expect(detailCreate).toMatchObject({
      drugCatalogItemId: catalogId,
      medicationCode: 'VD-12345-20',
    });
  });
});
